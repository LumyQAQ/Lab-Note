"""Local, transactional culture records. No network dependencies."""
import logging
import time
from itertools import islice
from dataclasses import dataclass
from typing import Optional
import hashlib
import json
import os
import re
import sqlite3
import threading
import tempfile
import uuid
from contextlib import contextmanager, closing
from copy import deepcopy
from datetime import date, datetime
from pathlib import Path
from platform_config import TZ
from state_codec import RecentFrames, loads_state_blob, pack_state_blob, unpack_state_blob
from medium import merge_medium, recipe_catalogue, recipe_key, saved_media
from cell_count import normalize_count, cells_per_well
from group_units import ASSAY_CELL_LABELS, ASSAY_VOLUME_LABELS, assay_kind, documented_assay_identities, DISH_TYPES, GROUP_TYPES, group_keys, group_quantity, member_active, normalize_quantity, resize_members
from manual_groups import apply_merge, apply_unmerge, begin_projection, commit_projection, get_display_group

RECENT_EVENTS = 10

LAYOUTS = {'6孔板': (2, 3), '12孔板': (3, 4), '24孔板': (4, 6),
           '48孔板': (6, 8), '96孔板': (8, 12),
           '白底96孔板': (8, 12), '黑底96孔板': (8, 12),
           '低吸附U底96孔板': (8, 12),
           'Transwell 6孔板': (2, 3), 'Transwell 12孔板': (3, 4), 'Transwell 24孔板': (4, 6)}
TYPES = ['T25', 'T75', 'T175', *DISH_TYPES, *LAYOUTS]
FIELDS = ['cell', 'kind', 'batch', 'day0', 'anchor', 'treatment',
          'concentration', 'treated_at', 'notes', 'experiment']
WELL_DEFAULT_FIELDS = ['kind','batch','day0','anchor']


def _list_page(rows, limit, paged):
    page = rows[:limit]
    items = [item for _, item in page]
    if not paged:
        return items
    has_more = len(rows) > len(page)
    return {'items': items, 'has_more': has_more, 'next_before_id': page[-1][0] if has_more else None}

def metadata_defaults(well):
    if not well or not well.get('cell') or well.get('components'):
        return {}
    return {key:well[key] for key in WELL_DEFAULT_FIELDS}


def current_time():
    return datetime.now(TZ)


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def day_number(start, today):
    result = (date.fromisoformat(today) - date.fromisoformat(start)).days
    if result < 0:
        raise ValueError('Day 0 不能晚于记录日期')
    return result


def coordinates(container_type, quantity=1):
    if container_type not in TYPES:
        raise ValueError('不支持的培养容器')
    quantity = normalize_quantity(container_type, quantity)
    if container_type not in LAYOUTS:
        return group_keys(container_type, quantity)
    rows, cols = LAYOUTS[container_type]
    return [f'{chr(65+r)}{c+1}' for r in range(rows) for c in range(cols)]


def empty_well():
    return {key: '' for key in FIELDS}


def new_culture_container(payload, now):
    name = str(payload.get('name', '')).strip()
    kind = payload.get('type', '')
    if not name or len(name) > 120:
        raise ValueError('容器名称须为 1–120 个字符')
    quantity = normalize_quantity(kind, payload.get('quantity', 1))
    keys = coordinates(kind, quantity)
    recipe = {}
    if 'medium' in payload:
        recipe = merge_medium(None, payload['medium'])
        if not recipe['base']:
            raise ValueError('请填写完全培养基的基础培养基名称')
    return {'id': 'C-' + uuid.uuid4().hex[:10].upper(), 'name': name, 'type': kind,
            'quantity': quantity, 'location': str(payload.get('location', ''))[:300],
            'status': 'active', 'created_at': now, 'checked_date': '',
            'default_treated_at': '', 'well_defaults': {}, 'medium_defaults': recipe,
            'wells': {key: empty_well() for key in keys}}

def layout_only_plate(container):
    wells = container['wells'].values()
    return (container['type'] in LAYOUTS and any(assay_kind(w) for w in wells)
            and not any(member_active(w) for w in wells))


def empty_review_plate(container):
    """Empty plates can be acknowledged explicitly without inventing an operation."""
    return (container['type'] in LAYOUTS and container['status'] == 'active'
            and bool(container['wells']) and all(not any(w.values()) for w in container['wells'].values()))


def assay_volume(value, label):
    if not isinstance(value, str):
        raise ValueError(f'{label}须为正数（µL）')
    value = value.strip()
    if not value:
        return ''
    if len(value) > 80 or not re.fullmatch(r'(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)', value):
        raise ValueError(f'{label}须为正数（µL），请填写普通十进制数字')
    whole, _, fraction = value.partition('.')
    whole, fraction = whole.lstrip('0') or '0', fraction.rstrip('0')
    if whole == '0' and not fraction:
        raise ValueError(f'{label}须大于 0 µL')
    return whole + ('.' + fraction if fraction else '')


def apply_plate_contents(container, payload):
    if container['status'] != 'active' or container['type'] not in LAYOUTS:
        raise ValueError('只能编辑在培养的孔板布局')
    keys, kind = payload.get('wells'), payload.get('kind')
    if (not isinstance(keys, list) or not keys or
            any(not isinstance(k, str) or k not in container['wells'] for k in keys) or len(keys) != len(set(keys))):
        raise ValueError('请选择有效且不重复的孔位')
    allowed_fields = {
        'empty': set(),
        'pbs': {'group', 'final_volume_ul'},
        'medium': {'group', 'medium', 'final_volume_ul'},
        'target_medium': {'group', 'medium', 'final_volume_ul', 'target_cell', 'target_volume_ul', 'target_cells_per_well'},
        'target_effector': {'group', 'medium', 'final_volume_ul', 'target_volume_ul', 'effector_volume_ul', 'target_cell', 'effector_cell', 'target_cells_per_well', 'effector_cells_per_well'},
        'transwell': {'group', 'transwell_mode', 'pore_size_um', 'matrigel_coating',
                      'upper_cell', 'upper_cells_per_well', 'upper_medium', 'upper_volume_ul',
                      'lower_cell', 'lower_cells_per_well', 'lower_medium', 'lower_volume_ul'},
        'organoid': {'group', 'organoid_name', 'organoid_mode', 'matrix_type', 'dome_volume_ul', 'dome_count',
                     'medium', 'final_volume_ul', 'effector_cell', 'et_ratio', 'effector_cells_per_well'},
    }
    if not isinstance(kind, str) or kind not in allowed_fields:
        raise ValueError('请选择有效的实验孔内容')
    fields = (
        'target_cell', 'effector_cell', 'medium', 'group',
        'transwell_mode', 'pore_size_um', 'matrigel_coating',
        'upper_cell', 'upper_medium', 'lower_cell', 'lower_medium',
        'organoid_name', 'organoid_mode', 'matrix_type', 'dome_count', 'et_ratio',
    )
    if set(payload) - {'id', 'wells', 'kind', 'confirm_legacy', *fields, *ASSAY_VOLUME_LABELS, *ASSAY_CELL_LABELS}:
        raise ValueError('未知的实验孔布局字段')
    if type(payload.get('confirm_legacy', False)) is not bool:
        raise ValueError('旧 PBS 占位的更正须明确确认')
    patch = {}
    for field in fields:
        if field not in payload:
            continue
        value = payload[field]
        if not isinstance(value, str) or len(value.strip()) > 300:
            raise ValueError('孔内细胞、培养基和分组名称须为 300 字以内的文本')
        patch[field] = value.strip()
    for field, label in ASSAY_VOLUME_LABELS.items():
        if field in payload:
            patch[field] = assay_volume(payload[field], label)
    for field in ASSAY_CELL_LABELS:
        if field in payload:
            patch[field] = cells_per_well(payload[field])
    has_target = kind in ('target_medium', 'target_effector')
    allowed = allowed_fields[kind]
    if any(value for field, value in patch.items() if field not in allowed):
        raise ValueError('所选孔类型与细胞、悬液体积、培养基或分组不符')

    bound = {key for group in container.get('well_groups', []) for key in group['wells']}
    changes, converted = {}, []
    for key in keys:
        well = container['wells'][key]
        previous = well.get('assay_contents') or {}
        linked = previous.get('effector_sources') or previous.get('effector_transfer_id')
        if previous.get('kind') == kind:
            contents = previous.copy()
        else:
            if linked:
                raise ValueError(f'{key} 已登记效应细胞流转，不能直接清空或改类，请核对原流转或登记实际丢弃')
            contents = {'kind':kind, **{field:value for field, value in previous.items() if field in allowed}}
        for field, value in patch.items():
            if value:
                contents[field] = value
            else:
                contents.pop(field, None)
        if contents.get('final_volume_ul') and (contents.get('target_volume_ul') or contents.get('effector_volume_ul')):
            raise ValueError(f'{key} 请选择记录每孔终体积或分别记录悬液体积')
        if linked and contents.get('effector_cell') != previous.get('effector_cell'):
            raise ValueError(f'{key} 的效应细胞已关联来源，请核对流转凭据')
        cell = well.get('cell', '')
        if kind == 'pbs' and cell.strip().upper() == 'PBS':
            if not payload.get('confirm_legacy'):
                raise ValueError(f'{key} 曾以细胞名登记为 PBS，请确认更正旧占位')
            if key in bound or any(v for k, v in well.items() if k not in ('cell','kind','day0','anchor')):
                raise ValueError(f'{key} 还包含培养记录或分组，请先核对后更正')
            converted.append(key)
        elif cell and not (kind == 'empty' and previous):
            if well.get('components'):
                identities = documented_assay_identities(well, contents.get('target_cell'), contents.get('effector_cell'))
                if kind != 'target_effector' or not identities:
                    raise ValueError(f'{key} 已有共培养记录，靶细胞和效应细胞须与其组成一致')
                contents['target_cell'], contents['effector_cell'] = identities
            elif not has_target or contents.get('target_cell', cell) != cell:
                raise ValueError(f'{key} 已登记细胞 {cell}，仅可标注与其匹配的靶细胞')
            else:
                contents['target_cell'] = cell
        elif not cell and any(v for k, v in well.items() if k != 'assay_contents'):
            raise ValueError(f'{key} 含有其他记录，请先核对该孔')
        if any(contents.get(field, '').casefold() == 'pbs' for field in ('target_cell', 'effector_cell')):
            raise ValueError('PBS 不能作为细胞名称，请选择“仅 PBS（无细胞）”')
        if kind == 'target_medium' and not contents.get('target_cell'):
            raise ValueError(f'{key} 请填写靶细胞名称')
        if previous != ({} if kind == 'empty' else contents) or key in converted:
            changes[key] = contents
    for key, contents in changes.items():
        well = container['wells'][key]
        if key in converted:
            well = container['wells'][key] = empty_well()
            container['checked_date'] = ''
        if kind == 'empty':
            well.pop('assay_contents', None)
        else:
            well['assay_contents'] = contents
    return {'id': container['id'], 'wells': list(changes), 'kind':kind, **patch, 'legacy_wells': converted}


def uses_shared_defaults(container):
    return container['type'] in LAYOUTS or group_quantity(container) > 1


def fill_new_defaults(state, previous):
    """Set templates when a command first populates a shared container."""
    originals = {container['id']: container for container in previous['containers']}
    for container in state['containers']:
        if not uses_shared_defaults(container):
            continue
        if container.get('well_defaults') and container.get('medium_defaults'):
            continue
        original = originals.get(container['id'], {})
        if all(container.get(key) == original.get(key) for key in ('type', 'quantity', 'wells')):
            continue
        wells = container['wells'].values()
        was_shared = bool(original) and uses_shared_defaults(original)
        if not container.get('well_defaults') and (not was_shared or container.get('well_defaults') == {}):
            container['well_defaults'] = next((metadata_defaults(w) for w in wells if w.get('cell') and not w.get('components')), {})
        if not container.get('medium_defaults') and (not was_shared or container.get('medium_defaults') == {}):
            container['medium_defaults'] = deepcopy(next((w['medium'] for w in wells if w.get('medium')), {}))

class HistoryPreparing(ValueError):
    def __init__(self):
        super().__init__('历史记录正在整理，请稍后重试。')

@dataclass
class _PreparedCommand:
    body: str
    revision: int
    state: Optional[dict]

class Conflict(ValueError):
    def __init__(self, message, conflict=None):
        super().__init__(message)
        self.conflict = conflict


def _scope_snapshot(state, container_ids, record_ids):
    containers = set(container_ids)
    groups = {}
    for group in state.get('display_groups', []):
        if group['id'] in container_ids or container_ids.intersection(group['container_ids']):
            groups[group['id']] = group
            containers.update(group['container_ids'])
    objects = {c['id']: c for c in state['containers'] if c['id'] in containers}
    records = {r['id']: r for r in state.get('lab_records', []) if r['id'] in record_ids}
    return {**objects, **groups}, records


def _diagnose_scoped_conflict(conn, state, action, payload, revision):
    simple = ('wells', 'clear', 'plate_contents', 'activity', 'rename', 'status', 'member_status',
              'check', 'well_group_save', 'well_group_remove')
    if action not in (*simple, 'transfer', 'finish_sampling', 'relocate'):
        return None
    if not 0 < state['revision'] - revision <= 256:
        return None
    container_ids, record_ids = set(), set()
    if action in simple:
        container_ids.add(payload.get('id'))
    elif action == 'relocate':
        container_ids.update((payload.get('source_id'), payload.get('target_id')))
    else:
        container_ids.update((payload.get('check_after'), payload.get('display_group_id')))
        for part in (payload, payload.get('finish_sampling') or {}):
            if not isinstance(part, dict):
                raise ValueError('请求中的关联记录无效')
            for key in ('sources', 'targets', 'target_updates', 'end_members'):
                for item in part.get(key, []):
                    if not isinstance(item, dict):
                        raise ValueError('请求中的容器编号无效')
                    container_ids.add(item.get('id'))
            container_ids.update(part.get('end_sources', []))
            record_ids.update(part.get('experiment_ids', []))
    container_ids.discard(None)
    distance = state['revision'] - revision
    if not (container_ids or record_ids):
        return None
    # Every mutation appends exactly one event within the current-state transaction.
    # Validate the opening revision before comparing the objects shown in the draft.
    row = conn.execute('SELECT before_state FROM events ORDER BY id DESC LIMIT 1 OFFSET ?',
                       (distance - 1,)).fetchone()
    if not row:
        return None
    baseline = loads_state_blob(row['before_state'])
    if baseline['revision'] != revision:
        return None
    previous = _scope_snapshot(baseline, container_ids, record_ids)
    current = _scope_snapshot(state, container_ids, record_ids)
    changes = []
    for old, new in zip(previous, current):
        changes.append([(new.get(key) or old[key]).get('name') or
                        (new.get(key) or old[key]).get('title') or key
                        for key in sorted(old.keys() | new.keys()) if old.get(key) != new.get(key)])
    return {'current_revision': state['revision'],
            'level': 'scope_changed' if any(changes) else 'unrelated',
            'changed_containers': changes[0], 'changed_records': changes[1]}


_CONFLICT_MAX_TRANSITIONS = 250
_CONFLICT_MAX_HISTORY_CHARS = 64 * 1024 * 1024


def _source_snapshot(conn, snapshot_id):
    row = conn.execute('SELECT * FROM snapshots WHERE id=?', (snapshot_id,)).fetchone()
    if not row:
        raise ValueError('来源快照不存在')
    result = dict(row)
    result['state'] = loads_state_blob(result['state'])
    return result


def _record_history(conn, current_body, current_state, base_revision):
    """Stream the verified opening state and all subsequent committed states in order."""
    distance = current_state['revision'] - base_revision
    if distance > _CONFLICT_MAX_TRANSITIONS:
        raise ValueError('打开时的版本超过单次历史核验范围，必须重新核对关联')
    start = conn.execute('SELECT id,before_state FROM events ORDER BY id DESC LIMIT 1 OFFSET ?',
                         (distance - 1,)).fetchone()
    if not start:
        raise ValueError('找不到打开时的版本基线')
    body = unpack_state_blob(start['before_state'])
    baseline = json.loads(body)
    if baseline['revision'] != base_revision:
        raise ValueError('找不到连续的打开时版本基线')
    yield None, baseline
    revision = base_revision
    examined = len(body)
    for row in conn.execute('SELECT at,before_state,after_state FROM events WHERE id>=? ORDER BY id', (start['id'],)):
        row_before = unpack_state_blob(row['before_state'])
        row_after = unpack_state_blob(row['after_state'])
        examined += len(row_before) + len(row_after)
        if examined > _CONFLICT_MAX_HISTORY_CHARS:
            raise ValueError('版本历史过大，不能在此事务内完整核验，请重新核对关联')
        if row_before != body:
            raise ValueError('事件历史不连续')
        body = row_after
        state = current_state if body == current_body else json.loads(body)
        revision += 1
        if state['revision'] != revision:
            raise ValueError('事件历史缺少连续版本')
        yield row['at'], state


def _request_id(value):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= 128:
        raise ValueError('请求编号无效')
    return value.strip()


class Store:
    def __init__(self, directory):
        self.directory = Path(directory).resolve()
        self.directory.mkdir(parents=True, exist_ok=True)
        from backup_import import recover_pending_import
        recover_pending_import(self.directory)
        self.db = self.directory / 'culture.sqlite3'
        self._backup_config_file = self.directory / 'backup_config.json'
        self.lock = threading.RLock()
        self._import_generation = 0
        self._import_unavailable = False
        from automation import AutomationSettings
        self.automation = AutomationSettings(self.directory)
        self._history_condition = threading.Condition(self.lock)
        self._maintenance_stop = threading.Event()
        self._compression_running = False
        self.reset_caches()
        self._initialize_database()

    def reset_caches(self):
        # A backup import may replace the entire database with one at the same cursor.
        self._cache_epoch = object()
        self._recent_frames = RecentFrames()
        self._conflict_key = os.urandom(32)
        self._document_key = os.urandom(32)
        self._recipe_events = {}
        self._recipe_generation = 0
        self._recipe_live = None
        self._recipe_result_key = None
        self._recipe_read_key = None
        self._recipe_result = None
        self._event_cache = {}
        self._history_cursor = (0, 0)
        self._history_worker = None
        self._history_error = False
        self._legacy_defaults = {}
        self._legacy_pending = {}
        self._snapshot_revisions = {}
        self._workday_key = self._workday_result = None
    def _initialize_database(self):
        with self.connect() as conn:
            from lab_attachments import restore_backup_images
            restore_backup_images(conn, self.directory)
            conn.executescript('''
                CREATE TABLE IF NOT EXISTS current_state (
                    id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS events (
                    id INTEGER PRIMARY KEY, at TEXT NOT NULL, action TEXT NOT NULL,
                    payload TEXT NOT NULL, before_state TEXT NOT NULL, after_state TEXT NOT NULL,
                    after_rev INTEGER);
                CREATE TABLE IF NOT EXISTS command_requests (
                    request_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, event_id INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS snapshots (
                    id TEXT PRIMARY KEY, date TEXT NOT NULL, at TEXT NOT NULL,
                    source TEXT NOT NULL, verified INTEGER NOT NULL, state TEXT NOT NULL);
                CREATE UNIQUE INDEX IF NOT EXISTS daily_once ON snapshots(date) WHERE source='auto';
                CREATE TABLE IF NOT EXISTS snapshot_backups (
                    snapshot_id TEXT PRIMARY KEY, filename TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS transfers (
                    id TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS reversals (
                    target_event_id INTEGER PRIMARY KEY, undo_event_id INTEGER UNIQUE NOT NULL, at TEXT NOT NULL);
            ''')
            # Serialize concurrent first starts against the same old database.
            conn.execute('BEGIN IMMEDIATE')
            columns = {row['name'] for row in conn.execute('PRAGMA table_info(events)')}
            if 'after_rev' not in columns:
                conn.execute('ALTER TABLE events ADD COLUMN after_rev INTEGER')
            conn.execute('INSERT OR IGNORE INTO current_state VALUES(1, ?)',
                         (encode({'revision': 0, 'containers': [], 'created_at': current_time().isoformat()}),))
        os.chmod(self.db, 0o600)

    def default_backup_dir(self):
        return (self.directory / 'backups').resolve()

    def backup_dir(self):
        try:
            data = json.loads(self._backup_config_file.read_text(encoding='utf-8'))
            raw = data.get('backup_dir') if isinstance(data, dict) else None
            if isinstance(raw, str) and raw.strip() and len(raw) <= 1000 and not any(ord(c) < 32 for c in raw):
                candidate = Path(raw.strip()).expanduser()
                if candidate.is_absolute():
                    return candidate
        except (OSError, ValueError, TypeError, RuntimeError):
            pass
        return self.default_backup_dir()

    def is_custom_backup_dir(self):
        return self.backup_dir() != self.default_backup_dir()

    def backup_dir_info(self):
        active = self.backup_dir()
        default = self.default_backup_dir()
        return {'backup_dir': str(active), 'default_backup_dir': str(default),
                'is_custom_backup_dir': active != default,
                'backup_dir_exists': active.is_dir(), **self.backup_status()}

    def set_backup_dir(self, path=None):
        with self.lock:
            reset = path is None or (isinstance(path, str) and not path.strip())
            if not reset and not isinstance(path, str):
                raise ValueError('备份地址须为文件夹路径文本')
            raw = '' if reset else path.strip()
            if len(raw) > 1000 or any(ord(ch) < 32 for ch in raw):
                raise ValueError('备份地址包含无效字符或长度过长')
            try:
                candidate = self.default_backup_dir() if reset else Path(raw).expanduser()
                if not candidate.is_absolute():
                    raise ValueError('备份地址必须是绝对路径')
                resolved = candidate.resolve(strict=False)
                if resolved.exists() and not resolved.is_dir():
                    raise ValueError('指定的路径是文件而非文件夹，请选择一个目录')
                resolved.mkdir(parents=True, exist_ok=True)
                fd, probe = tempfile.mkstemp(prefix='.lab-note-write-test-', dir=resolved)
                os.close(fd)
                Path(probe).unlink()
            except (OSError, RuntimeError) as exc:
                raise ValueError(f'无法创建或写入该备份目录：{exc}') from exc
            if resolved == self.default_backup_dir():
                self._backup_config_file.unlink(missing_ok=True)
            else:
                temporary = None
                try:
                    fd, filename = tempfile.mkstemp(prefix='.backup-config-', dir=self.directory)
                    temporary = Path(filename)
                    with os.fdopen(fd, 'w', encoding='utf-8') as stream:
                        json.dump({'backup_dir': str(resolved)}, stream, ensure_ascii=False, indent=2)
                        stream.write('\n')
                        stream.flush()
                        os.fsync(stream.fileno())
                    temporary.replace(self._backup_config_file)
                finally:
                    if temporary is not None:
                        temporary.unlink(missing_ok=True)
            return self.backup_dir_info()

    def resolve_backup_file(self, name):
        if not isinstance(name, str) or not name or '/' in name or '\\' in name or Path(name).name != name:
            return None
        for directory in (self.backup_dir(), self.default_backup_dir()):
            candidate = directory / name
            try:
                if candidate.is_file() and candidate.resolve().parent == directory.resolve():
                    return candidate
            except (OSError, ValueError, RuntimeError):
                continue
        return None

    def backup_status(self, marker_only=False):
        active = self.backup_dir()
        try:
            paths = sorted(active.glob('*.sqlite3')) if active.is_dir() else []
        except OSError:
            paths = []
        marker = hashlib.blake2s(digest_size=12)
        marker.update(os.fsencode(str(active)) + b'\x1f')
        latest = None
        for path in paths:
            marker.update(os.fsencode(path.name) + b'\0')
            try:
                candidate = (path.stat().st_mtime_ns, path.name)
            except OSError:
                continue
            if latest is None or candidate > latest:
                latest = candidate
        status = {'backup_marker': marker.hexdigest()}
        if not marker_only:
            status['last_backup'] = latest[1] if latest else None
        return status

    @contextmanager
    def connect(self, *, timeout=30, maintenance=False):
        # Import replaces the database only after all readers and writers close.
        with self.lock:
            if self._import_unavailable:
                raise ValueError('导入恢复尚未完成，已暂停读写；请检查磁盘后重启工作台')
            conn = sqlite3.connect(self.db, timeout=timeout)
            conn.row_factory = sqlite3.Row
            try:
                with conn:
                    yield conn
                if conn.total_changes and not maintenance:
                    self._import_generation += 1
            finally:
                conn.close()

    def state(self, *, wait=True):
        while True:
            with self.lock, self.connect() as conn:
                conn.execute('BEGIN')
                state = json.loads(conn.execute('SELECT body FROM current_state WHERE id=1').fetchone()[0])
                self._editor_state(conn, state)
                if not wait or not self.has_pending_defaults(state):
                    return state
            with self._history_condition:
                if self._legacy_pending and not self._history_error and not self._maintenance_stop.is_set():
                    self._history_condition.wait()
                if self._legacy_pending and (self._history_error or self._maintenance_stop.is_set()):
                    raise HistoryPreparing()

    def prepare_command(self):
        """Read a command's input state for validation or rendering before a write."""
        with self.connect() as conn:
            body = conn.execute('SELECT body FROM current_state WHERE id=1').fetchone()[0]
        state = json.loads(body)
        return _PreparedCommand(body, state['revision'], state)

    def revision(self):
        with self.connect() as conn:
            return self._indexed_revision(conn)

    def _editor_state(self, conn, state):
        self.add_plate_defaults(conn, state)
        self.add_well_defaults(conn, state)
        self.add_medium_defaults(conn, state)
        self.add_biobank_defaults(state)
        return state

    def word_attachment(self, attachment_id):
        from lab_attachments import read_attachment
        return read_attachment(self.directory, attachment_id)[1]

    def animal_room_view(self, preview=None, *, state=None):
        from animal_room import preview_command, room_view
        if state is None:
            with self.connect() as conn:
                state = json.loads(conn.execute('SELECT body FROM current_state WHERE id=1').fetchone()[0])
        today = current_time().date().isoformat()
        if preview is None:
            return room_view(state, today)
        if type(preview.get('revision')) is not int or preview['revision'] != state['revision']:
            raise Conflict('动物房记录已更新，请重新核对所选动物。', {'current_revision': state['revision']})
        return preview_command(state, preview, today)

    @staticmethod
    def add_biobank_defaults(state):
        for batch in state.get('frozen_batches', []):
            batch.setdefault('sample_category', 'cell')
            for key in ('specimen_type', 'source_subject', 'disease_model'):
                batch.setdefault(key, '')
            batch.setdefault('sample_meta', {})

    def add_plate_defaults(self, conn, state):
        # Older records have no editor default. Recover the most recently SAVED
        # time from the audit trail, without altering any well or historical record.
        missing = {c['id']: c for c in state['containers']
                   if c['type'] in LAYOUTS and 'default_treated_at' not in c}
        if not missing:
            return
        for row in conn.execute("""
            SELECT payload FROM events e
            WHERE action='wells' AND json_extract(payload,'$.id') IN (SELECT value FROM json_each(?))
            AND json_type(payload,'$.patch.treated_at')='text'
            AND NOT EXISTS (SELECT 1 FROM reversals WHERE target_event_id=e.id) ORDER BY e.id DESC
        """, (encode(list(missing)),)):
            payload = json.loads(row['payload'])
            patch = payload.get('patch', {})
            if payload.get('id') in missing and 'treated_at' in patch:
                missing.pop(payload['id'])['default_treated_at'] = patch['treated_at'].strip()
                if not missing:
                    break
        for container in missing.values():
            container['default_treated_at'] = ''

    @staticmethod
    def _missing_defaults(state, field):
        return [c for c in state['containers'] if c.get(field) is None and uses_shared_defaults(c)]

    def has_pending_defaults(self, state):
        return any((c.get('well_defaults') is None or c.get('medium_defaults') is None) and uses_shared_defaults(c)
                   for c in state['containers'])

    def _add_legacy_defaults(self, conn, state, field, position=None):
        missing = self._missing_defaults(state, field)
        if not missing:
            return
        position = self._history_position(conn) if position is None else position
        undone = {row[0] for row in conn.execute('SELECT target_event_id FROM reversals')}
        for container in missing:
            key = (field, container['id'], container.get('created_at'))
            cached = self._legacy_defaults.get(key)
            if cached is not None:
                covered, event_id, default = cached
                same_prefix = (covered[1] <= position[1]
                               and position[0] - covered[0] == position[1] - covered[1])
                if same_prefix and (covered == position or event_id) and event_id not in undone:
                    wells = container['wells'].values()
                    if not event_id:
                        if field == 'well_defaults':
                            default = next((metadata_defaults(w) for w in wells if w.get('cell') and not w.get('components')), {})
                        else:
                            default = next((w['medium'] for w in wells if w.get('medium')), {})
                    container[field] = deepcopy(default)
                    continue
            self._legacy_pending[key] = position
        if self._legacy_pending:
            self._schedule_history_worker()

    def add_well_defaults(self, conn, state, *, position=None):
        self._add_legacy_defaults(conn, state, 'well_defaults', position)

    def cell_names(self, state=None):
        return self.field_history('cell', state)

    def add_medium_defaults(self, conn, state, *, position=None):
        self._add_legacy_defaults(conn, state, 'medium_defaults', position)

    def treatments(self, state=None):
        return self.field_history('treatment', state)

    @staticmethod
    def _recipe_may_change(action, payload):
        if action == 'wells':
            return 'medium' in payload.get('patch', {})
        if action == 'activity':
            return 'medium_patch' in payload
        return action in {'create', 'transfer', 'relocate', 'cryo_withdraw_vials', 'flow_sort_destination',
                          'recipe_apply', 'recipe_correct'}

    @staticmethod
    def _recipes_from_containers(containers, seen=None):
        seen = {} if seen is None else seen
        recipes = {}
        for medium in saved_media(containers):
            if not medium or not medium.get('base'):
                continue
            raw_key = json.dumps(medium, sort_keys=True, ensure_ascii=False, separators=(',', ':'))
            cached = seen.get(raw_key)
            if cached is None:
                recipe = merge_medium(None, medium)
                cached = seen[raw_key] = (recipe_key(recipe), recipe)
            key, recipe = cached
            recipes.setdefault(key, recipe)
        return recipes

    def medium_recipes(self, *, state=None, wait=True):
        """Read saved whole mixtures; callers can allow live suggestions during warmup."""
        if wait:
            self._wait_for_history()
        with self.lock, self.connect() as conn:
            conn.execute('BEGIN')
            position = self._history_position(conn)
            ready = self._history_available(conn, position)
            undone = frozenset(row[0] for row in conn.execute('SELECT target_event_id FROM reversals'))
            revision = self._indexed_revision(conn) if state is None else state['revision']
            read_key = (revision, position, self._history_cursor, ready, self._recipe_generation, undone)
            if state is None:
                if self._recipe_result is not None and read_key == self._recipe_read_key:
                    return deepcopy(self._recipe_result)
                state = json.loads(conn.execute('SELECT body FROM current_state WHERE id=1').fetchone()[0])
            key = (self._recipe_generation, undone,
                   None if ready else state['revision'])
            if key != self._recipe_result_key:
                historical = {}
                for event_id in sorted(self._recipe_events):
                    if event_id not in undone:
                        for recipe_key_, recipe in self._recipe_events[event_id].items():
                            historical.setdefault(recipe_key_, recipe)
                live = self._recipe_live if ready else None
                if live is None:
                    live = self._recipes_from_containers(state['containers'])
                    if ready:
                        self._recipe_live = live
                for recipe_key_, recipe in live.items():
                    historical.setdefault(recipe_key_, recipe)
                recipes = list(reversed(historical.values()))
                self._recipe_result = recipe_catalogue(recipes)
                self._recipe_result_key = key
            self._recipe_read_key = read_key
            return deepcopy(self._recipe_result)

    def medium_history(self, state=None):
        history={'bases':[],'cytokines':[],'additives':[],'additive_entries':[]};seen={key:set() for key in history}
        def add(key,value):
            if isinstance(value,str) and value.strip() and value.strip().casefold() not in seen[key]:
                history[key].append(value.strip());seen[key].add(value.strip().casefold())
        def read(medium):
            if not isinstance(medium,dict):return
            add('bases',medium.get('base'))
            for key in ['cytokines','additives']:
                for item in medium.get(key,[]):
                    name=item.get('name') if isinstance(item,dict) else None
                    if not isinstance(name,str) or not name.strip():continue
                    name=name.strip();add(key,name)
                    if key=='additives':
                        dose=item.get('concentration','').strip()
                        unit=item.get('unit','').strip()
                        signature=(name.casefold(),dose,unit)
                        if signature not in seen['additive_entries']:
                            seen['additive_entries'].add(signature)
                            history['additive_entries'].append({'name':name,'concentration':dose,'unit':unit})
        with self.connect() as conn:
            conn.execute('BEGIN')
            for row in conn.execute("SELECT action,payload FROM events WHERE action IN ('create','wells','transfer','activity','cryo_withdraw_vials') AND id NOT IN (SELECT target_event_id FROM reversals) ORDER BY id DESC"):
                payload=json.loads(row['payload'])
                if row['action'] in ('create','cryo_withdraw_vials'):read(payload.get('medium'))
                elif row['action']=='wells':read(payload.get('patch',{}).get('medium'))
                elif row['action']=='activity':read(payload.get('medium_patch'))
                else:
                    for target in payload.get('targets',[]):
                        if target.get('occupied_action')=='link':continue
                        if target.get('cultivation_mode')=='custom':read(target.get('cultivation',{}).get('medium'))
            if state is None:
                state=json.loads(conn.execute('SELECT body FROM current_state').fetchone()[0])
            for medium in saved_media(state['containers']):read(medium)
        return history

    def count_history(self, state=None):
        history={'concentration_units':[],'total_units':[],'volume_units':[]};seen={k:set() for k in history}
        def read(value):
            if not isinstance(value,dict) or value.get('mode') not in ['concentration','total']:return
            for key,unit in [(value['mode']+'_units',value.get('unit')),('volume_units',value.get('volume_unit'))]:
                if isinstance(unit,str) and unit.strip() and unit.strip() not in seen[key]:
                    history[key].append(unit.strip());seen[key].add(unit.strip())
        with self.connect() as conn:
            for row in conn.execute("SELECT action,payload FROM events WHERE action IN ('wells','activity','transfer') AND id NOT IN (SELECT target_event_id FROM reversals) ORDER BY id DESC"):
                p=json.loads(row['payload']);read(p.get('patch',{}).get('cell_count') if row['action']=='wells' else p.get('cell_count'))
                if row['action']=='transfer':
                    for target in p.get('targets',[]):
                        if target.get('occupied_action')=='link':continue
                        if target.get('seeding'):read({**target['seeding'],'mode':'total'})
            if state is None:
                state=json.loads(conn.execute('SELECT body FROM current_state').fetchone()[0])
            for c in state['containers']:
                for w in c['wells'].values():
                    read(w.get('cell_count'))
                    if w.get('seeding'):read({**w['seeding'],'mode':'total'})
        return history

    def field_history(self, field, state=None):
        names, seen = [], set()
        def add(name):
            if isinstance(name,str) and name.strip() and name.strip().casefold() not in seen:
                names.append(name.strip())
                seen.add(name.strip().casefold())
        with self.connect() as conn:
            # Saved edits form the persistent catalogue, even if a well was later
            # cleared or renamed. Most recently saved spelling wins.
            for row in conn.execute("SELECT action,payload FROM events WHERE action IN ('wells','transfer','activity') AND id NOT IN (SELECT target_event_id FROM reversals) ORDER BY id DESC"):
                payload=json.loads(row['payload'])
                if row['action']=='wells':
                    add(payload.get('patch',{}).get(field))
                elif row['action']=='activity' and field=='treatment' and payload.get('kind')=='treatment':
                    add(payload.get('treatment'))
                elif row['action']=='transfer' and field=='treatment':
                    for target in payload.get('targets',[]):
                        if target.get('occupied_action')=='link':continue
                        if target.get('cultivation_mode')=='custom':add(target.get('cultivation',{}).get('treatment'))
                        elif 'cultivation_mode' not in target:add(target.get('treatment'))
            if state is None:
                state = json.loads(conn.execute('SELECT body FROM current_state WHERE id=1').fetchone()[0])
            for container in state['containers']:
                for well in container['wells'].values():
                    if field=='treatment':add(well.get('treatment'))
                    for part in well.get('components') or [well]:
                        add(part.get(field))
        return names

    def validate_well(self, well):
        if not well['cell']:
            if any(well.values()):
                raise ValueError('请先填写细胞名称；清空孔位请使用“清空所选”')
            return
        if well.get('components'):
            if well['kind'] != '混合培养' or well['anchor'] != '共培养开始':
                raise ValueError('混合孔须保留各来源细胞的身份')
            for component in well['components']:
                self.validate_well(component)
        elif well['kind'] not in ['细胞系', '原代细胞']:
            raise ValueError('请选择细胞系或原代细胞')
        allowed = ['分选回铺', '激活扩增'] if well['kind'] == '原代细胞' else ['传代', '复苏', '分选回铺']
        if not well.get('components') and well['anchor'] not in allowed:
            raise ValueError('原代细胞以激活扩增计时；细胞系以传代或复苏计时')
        day_number(well['day0'], current_time().date().isoformat())
        if well['treated_at']:
            parsed = datetime.fromisoformat(well['treated_at'])
            if parsed.replace(tzinfo=TZ) > current_time():
                raise ValueError('处理时间不能填写为未来时间；计划请写入备注')

    def command_status(self, request_id):
        request_id = _request_id(request_id)
        with self.connect() as conn:
            conn.execute('BEGIN')
            revision = self._indexed_revision(conn)
            row = conn.execute('''SELECT e.id, e.at, e.action, r.target_event_id AS undone
                                  FROM command_requests q JOIN events e ON e.id=q.event_id
                                  LEFT JOIN reversals r ON r.target_event_id=e.id
                                  WHERE q.request_id=?''', (request_id,)).fetchone()
            if not row:
                return {'committed': False, 'revision': revision}
            return {'committed': row['undone'] is None, 'undone': row['undone'] is not None,
                    'event_id': row['id'], 'at': row['at'], 'action': row['action'], 'revision': revision}

    def preview_cryo_import(self, payload):
        from cryo_import import preview_cryo_import
        state = self.prepare_command().state
        return preview_cryo_import(payload, state, current_time().isoformat(), self._conflict_key)

    def mutate(self, action, payload, revision, client_request_id=None, *, prepared=None,
               actor_type='unknown', serialized_state=None):
        if actor_type not in ('manual','agent','codex','antigravity','import','system','unknown'):
            raise ValueError('未知录入来源')
        if action == 'cryo_stock_import':
            actor_type = 'import'
        if action == 'batch_commit' and not client_request_id:
            raise ValueError('批量保存需要唯一请求编号')
        if not isinstance(payload, dict) or type(revision) is not int:
            raise ValueError('请求缺少记录版本')
        if not isinstance(action, str):
            raise ValueError('请求缺少操作类型')
        if client_request_id is not None:
            client_request_id = _request_id(client_request_id)
            canonical = json.dumps([action, payload], ensure_ascii=False, sort_keys=True, separators=(',', ':'))
            payload_hash = hashlib.sha256(canonical.encode()).hexdigest()
        with self.lock, self.connect() as conn:
            conn.execute('BEGIN IMMEDIATE')
            if prepared is None:
                before = conn.execute('SELECT body FROM current_state WHERE id=1').fetchone()[0]
                state = json.loads(before)
            else:
                if prepared.state is None or self._indexed_revision(conn) != prepared.revision:
                    raise Conflict('另一窗口已更新记录。请刷新后重新操作。')
                before, state = prepared.body, prepared.state
                prepared.state = None
            if client_request_id:
                prior = conn.execute('''SELECT q.payload_hash, r.target_event_id AS undone
                                        FROM command_requests q LEFT JOIN reversals r ON r.target_event_id=q.event_id
                                        WHERE q.request_id=?''', (client_request_id,)).fetchone()
                if prior:
                    if prior['payload_hash'] != payload_hash:
                        raise ValueError('请求编号已被不同内容使用，请重新核对操作')
                    if prior['undone'] is not None:
                        raise Conflict('本次提交已被撤销。请刷新后核对当前记录。')
                    self.add_plate_defaults(conn, state)
                    self.add_well_defaults(conn, state)
                    self.add_medium_defaults(conn, state)
                    return state
            stale = state['revision'] != revision
            conflict = None
            if action == 'lab_record_save' and (stale or 'base_revision' in payload or
                    'base_version' in payload or 'base_updated_at' in payload):
                from lab_records import diagnose_record_conflict
                base = payload.get('base_revision', revision)
                conflict = diagnose_record_conflict(state, payload, base, revision,
                    _record_history(conn, before, state, base),
                    lambda sid: _source_snapshot(conn, sid))
            elif stale:
                conflict = _diagnose_scoped_conflict(conn, state, action, payload, revision)
            if stale or (conflict and conflict['level'] != 'unrelated'):
                raise Conflict('另一窗口已更新记录。请刷新后重新操作；本次修改未写入。', conflict)
            # The event projection needs old names. Group reconciliation additionally
            # consults pre-write wells, including physical members of display groups.
            previous = {'containers': [c.copy() for c in state['containers']],
                        'display_groups': [g.copy() for g in state.get('display_groups', [])]}
            split_groups = action in ('wells', 'activity', 'transfer', 'relocate', 'recipe_apply', 'recipe_correct')
            compare_recipes = self._recipe_may_change(action, payload) and action != 'create'
            for c in previous['containers']:
                groups = c.get('well_groups', []) if split_groups else []
                if groups or compare_recipes:
                    c['wells'] = c['wells'].copy()
                if groups:
                    c['well_groups'] = deepcopy(groups)
                    # Group reconciliation compares observations before in-place edits.
                    for key in {key for group in groups for key in group['wells']}:
                        if key in c['wells']:
                            c['wells'][key] = deepcopy(c['wells'][key])
                if action == 'activity' and compare_recipes and c['id'] == payload.get('id'):
                    keys = payload.get('wells')
                    for key in keys if isinstance(keys, list) else ():
                        if isinstance(key, str) and key in c['wells']:
                            c['wells'][key] = c['wells'][key].copy()
            if action not in ['undo', 'animal_room', 'merge_groups', 'unmerge_groups', 'well_group_save', 'well_group_remove', 'plate_contents', 'plate_experiment_today', 'word_issue', 'word_archive'] and not get_display_group(state, payload.get('id')):
                self.add_plate_defaults(conn, state)
                self.add_well_defaults(conn, state)
                self.add_medium_defaults(conn, state)
            now = current_time().isoformat()
            review_id=payload.get('check_after')
            review_roots=[]
            if 'check_after' in payload:
                if action not in ['transfer','finish_sampling'] or not isinstance(review_id,str) or not review_id:
                    raise ValueError('操作后核对的容器无效')
                group=get_display_group(state,review_id)
                roots=group['container_ids'] if group else [review_id]
                sources=payload.get('sources',[])
                if not isinstance(sources,list) or not any(isinstance(s,dict) and s.get('id') in roots for s in sources):
                    raise ValueError('只能核对本次来源所属的培养容器')
                review_roots=[c['id'] for c in state['containers'] if c['id'] in roots and c['status']=='active' and any(member_active(w) for w in c['wells'].values())]
                if not review_roots:raise ValueError('没有可核对的在培养来源')
                payload={k:v for k,v in payload.items() if k!='check_after'}
            projection = begin_projection(state, action, payload)
            undo_target=None
            if action == 'batch_commit':
                from batch_desk import commit
                payload = commit(state, payload, now, self._conflict_key)
            elif action.startswith('document_'):
                from document_review import apply
                payload = apply(state, action, payload, now, self._document_key)
            elif action.startswith(('recipe_', 'provenance_')):
                if action.startswith('recipe_'):
                    from recipe_versions import apply
                else:
                    from provenance import apply
                payload = apply(state, action, payload, now)
            elif action == 'merge_groups':
                payload = apply_merge(state, payload, now)
            elif action == 'unmerge_groups':
                payload = apply_unmerge(state, payload)
            elif action == 'well_group_save':
                from well_groups import apply_well_group_save
                payload = apply_well_group_save(state, payload, now)
            elif action == 'well_group_remove':
                from well_groups import apply_well_group_remove
                payload = apply_well_group_remove(state, payload)
            elif action == 'cryo_stock_import':
                from cryo_import import apply_cryo_stock_import
                payload = apply_cryo_stock_import(state, payload, now, self._conflict_key)
            elif action.startswith('cryo_'):
                from cryo_storage import apply_cryo_command
                payload = apply_cryo_command(state, action, payload, now)
            elif action == 'plate_experiment_today':
                from plate_experiments import apply_plate_experiment
                payload = apply_plate_experiment(state, payload, now, LAYOUTS)
                if payload is None:
                    return state
            elif action == 'create':
                state['containers'].append(new_culture_container(payload, now))
            elif action == 'flow_sort_destination':
                from flow_sort_destinations import apply_sorting_destination
                payload = apply_sorting_destination(state, payload, now, self.validate_well)
            elif action == 'undo':
                candidate=self._undo_candidate(conn, with_state=True)
                if not candidate or type(payload.get('target_event_id')) is not int or payload['target_event_id']!=candidate['id']:
                    raise ValueError('只能撤销最近一条尚未撤销的变更；请重新打开撤销预览')
                actual=state.copy();expected=loads_state_blob(candidate['after_state'])
                actual.pop('revision',None);expected.pop('revision',None)
                if actual!=expected:raise Conflict('当前状态与撤销目标不一致，未执行回退')
                state=loads_state_blob(candidate['before_state']);state['revision']=revision
                undo_target=candidate['id'];payload={'target_event_id':undo_target,'original_action':candidate['action']}
            elif action == 'activity':
                from workday import apply_activity
                payload=apply_activity(state,payload)
            elif action == 'finish_sampling':
                from finish_sampling import apply_finish_sampling
                payload=apply_finish_sampling(state,payload,now=datetime.fromisoformat(now))
            elif action in ('word_issue','word_archive'):
                ed=payload.get('edition')
                if not isinstance(ed,dict) or not isinstance(ed.get('id'),str) or not re.fullmatch(r'[0-9a-f]{64}',ed['id']):
                    raise ValueError('请先生成该版本的文档')
                rec=next((r for r in state.get('lab_records',[]) if r['id']==ed.get('record_id')),None)
                if not rec or rec['version']!=ed.get('version') or rec['updated_at']!=ed.get('record_updated_at'):raise Conflict('实验版本已改变，请重新打开当前记录')
                editions=state.setdefault('word_editions',[])
                saved=next((a for a in editions if a['id']==ed.get('id') and a['record_id']==rec['id'] and a['record_updated_at']==rec['updated_at']),None)
                if action=='word_issue':
                    if not saved:
                        editions.append({**{key:deepcopy(ed[key]) for key in ('id','record_id','version','record_updated_at','filename') if key in ed},'generated_at':now})
                else:
                    if not saved or saved.get('archived_at'):raise ValueError('该稿未生成或已经确认归档')
                    saved['archived_at']=now
                payload={'record_id':rec['id'],'title':rec['title'],'version':rec['version'],'edition_id':ed['id']}
            elif action == 'animal_room':
                from animal_room import apply_room_command
                payload = apply_room_command(state, payload, now)
                if payload.get('op') in ('colony_pcr_apply', 'colony_pcr_start'):
                    from lab_attachments import validate_record_attachments
                    record = next(r for r in state['lab_records'] if r['id'] == payload['record_id'])
                    validate_record_attachments(self.directory, record, conn=conn)
            elif action == 'lab_record_save':
                from lab_records import apply_lab_record
                def source_snapshot(snapshot_id):
                    row=conn.execute('SELECT * FROM snapshots WHERE id=?',(snapshot_id,)).fetchone()
                    if not row:raise ValueError('来源快照不存在')
                    result=dict(row);result['state']=loads_state_blob(result['state']);return result
                payload=apply_lab_record(state,payload,source_snapshot)
                saved_record = next(r for r in state['lab_records'] if r['id'] == payload['record_id'])
                if saved_record.get('gel_workbench') or saved_record.get('record_refs'):
                    from lab_attachments import validate_record_attachments
                    validate_record_attachments(self.directory, saved_record, conn=conn)
            elif action == 'check':
                reason=payload.get('reason')
                if 'reason' in payload and reason not in ['no_operation','experiment','empty_plate']:
                    raise ValueError('请选择有效的今日核对原因')
                container=next((c for c in state['containers'] if c['id']==payload.get('id')),None)
                if reason == 'empty_plate':
                    if not container or not empty_review_plate(container):
                        raise ValueError('仅可核对在用且尚未填写任何内容的空孔板')
                elif not container or container['status']!='active' or not any(member_active(w) for w in container['wells'].values()):
                    raise ValueError('只能核对已填写细胞的在培养容器')
                container['checked_date']=current_time().date().isoformat()
                payload={'id':container['id'],'name':container['name'],'checked_date':container['checked_date']}
                if reason is not None:payload['reason']=reason
            elif action == 'transfer':
                from transfer import apply_transfer
                if 'finish_sampling' in payload and (payload.get('end_sources') or payload.get('end_members')):
                    raise ValueError('统一操作预览只能使用一份结束培养列表')
                record = apply_transfer(state, payload, self.validate_well)
                if 'finish_sampling' in payload:
                    from finish_sampling import apply_finish_sampling
                    if record['mode']=='replate':
                        from replate import finish_replate_sampling
                        endings=finish_replate_sampling(state,payload['finish_sampling'],record,now=datetime.fromisoformat(now))
                    else:
                        endings=apply_finish_sampling(state,payload['finish_sampling'],now=datetime.fromisoformat(now))
                    if datetime.fromisoformat(endings['at']) < datetime.fromisoformat(record['at']):
                        raise ValueError('结束培养时间不能早于本次转移操作时间')
                    members={item['id']:set(item['wells']) for item in endings['ended_members']}
                    if any(target['id'] in endings['end_sources'] and
                           (target['id'] not in members or target['well'] in members[target['id']])
                           for target in record['targets']):
                        raise ValueError('本次目标培养单元不能同时结束培养')
                    record['post_operation_endings']=endings
                    payload={**payload,'finish_sampling':endings}
                from well_groups import reconcile_transfer_groups
                reconcile_transfer_groups(state, previous, record, now)
                conn.execute('INSERT INTO transfers VALUES(?,?,?)', (record['id'],record['at'],encode(record)))
                payload = {**payload, 'mode':record['mode'], 'transfer_id':record['id']}
            elif action == 'relocate':
                from relocation import apply_relocation
                record = apply_relocation(state, payload)
                from well_groups import reconcile_transfer_groups
                reconcile_transfer_groups(state, previous, record, now)
                conn.execute('INSERT INTO transfers VALUES(?,?,?)', (record['id'],record['at'],encode(record)))
                payload = {**payload, 'transfer_id':record['id']}
            elif action == 'confirm':
                active = [c for c in state['containers'] if c['status'] == 'active']
                reviewable = [c for c in active if not layout_only_plate(c)]
                if not active or any(not any(member_active(w) for w in c['wells'].values()) for c in reviewable):
                    raise ValueError('请先为每个在培养容器填写细胞，或将空容器结束培养')
                for container in reviewable:
                    container['checked_date'] = current_time().date().isoformat()
            else:
                container = next((c for c in state['containers'] if c['id'] == payload.get('id')), None)
                if not container:
                    raise ValueError('找不到该培养容器')
                if action == 'plate_contents':
                    payload = apply_plate_contents(container, payload)
                elif action in ['wells', 'clear']:
                    if container['status'] != 'active' and not (action == 'clear' and container['type'] in GROUP_TYPES):
                        raise ValueError('结束培养的容器为只读；恢复培养后可编辑')
                    keys = payload.get('wells')
                    if not isinstance(keys, list) or not keys or any(not isinstance(k, str) or k not in container['wells'] for k in keys):
                        raise ValueError('请选择有效孔位')
                    patch = payload.get('patch', {})
                    if not isinstance(patch, dict) or set(patch) - (set(FIELDS)|{'medium','cell_count'}):
                        raise ValueError('未知的孔位字段')
                    if action == 'wells' and not patch:
                        raise ValueError('请至少选择一个要修改的字段')
                    if any(not isinstance(v, str) or len(v) > 5000 for k,v in patch.items() if k not in ['medium','cell_count']):
                        raise ValueError('字段需为文本且不超过 5000 字符')
                    for key in set(keys):
                        if action == 'wells' and container['wells'][key].get('member_status') == 'archived':
                            raise ValueError('所选瓶/皿已结束培养；恢复后可编辑，或使用“清空所选”保留历史并清空当前记录')
                        if action == 'wells' and container['wells'][key].get('components') and set(patch) & {'cell','kind','batch','day0','anchor'}:
                            raise ValueError('混合培养孔的细胞身份与Day0分别保存在组成中；请使用传代 / 开展实验继续记录，不能整体覆盖')
                        well = empty_well() if action == 'clear' else {**container['wells'][key], **{k:v.strip() for k,v in patch.items() if k not in ['medium','cell_count']}}
                        if action=='wells' and 'medium' in patch:
                            well['medium']=merge_medium(well.get('medium'),patch['medium'])
                            if well['medium'] != container['wells'][key].get('medium'):
                                well.pop('medium_recipe', None)
                        if action=='wells' and 'cell_count' in patch:
                            count=normalize_count(patch['cell_count'],well)
                            if count is None:well.pop('cell_count',None)
                            else:well['cell_count']=count
                        elif action=='wells' and 'day0' in patch and well.get('cell_count'):
                            try:normalize_count(well['cell_count'],well)
                            except ValueError:
                                raise ValueError('原计数不适用于新的培养起始日期。请在计数区“清除当前计数”或录入本次计数后保存；历史记录会保留。') from None
                        self.validate_well(well)
                        container['wells'][key] = well
                    if action == 'wells' and container['type'] in LAYOUTS and 'treated_at' in patch:
                        container['default_treated_at'] = patch['treated_at'].strip()
                    if action == 'wells' and not projection and uses_shared_defaults(container) and container.get('well_defaults') == {}:
                        container['well_defaults']=next((metadata_defaults(container['wells'][k]) for k in keys if metadata_defaults(container['wells'][k])),{})
                    if action=='wells' and not projection and uses_shared_defaults(container) and container.get('medium_defaults') == {}:
                        recipe=next((container['wells'][k]['medium'] for k in keys if container['wells'][k].get('medium')),None)
                        if recipe:container['medium_defaults']=deepcopy(recipe)
                elif action == 'member_status':
                    if container['type'] not in GROUP_TYPES:
                        raise ValueError('只有培养瓶/培养皿组可单独结束或恢复成员')
                    status = payload.get('status')
                    if status not in ['active', 'archived']:
                        raise ValueError('无效的培养状态')
                    keys = payload.get('wells')
                    if not isinstance(keys, list) or not keys or any(not isinstance(k, str) or k not in container['wells'] or not container['wells'][k]['cell'] for k in keys) or len(keys) != len(set(keys)):
                        raise ValueError('请选择有效且已填写细胞的瓶/皿')
                    if status == 'active' and container['status'] == 'archived':
                        # Root-level archive predates member flags. Keep every
                        # unselected occupied member ended when restoring a subset.
                        for well in container['wells'].values():
                            if well['cell']:
                                well['member_status'] = 'archived'
                    for key in keys:
                        container['wells'][key]['member_status'] = status
                    if status == 'active':
                        container['status'] = 'active'
                    elif not any(member_active(w) for w in container['wells'].values()):
                        container['status'] = 'archived'
                elif action == 'status':
                    if payload.get('status') not in ['active', 'archived']:
                        raise ValueError('无效的培养状态')
                    container['status'] = payload['status']
                    occupied = [w for w in container['wells'].values() if w['cell']]
                    if payload['status'] == 'active' and container['type'] in GROUP_TYPES and occupied and not any(member_active(w) for w in occupied):
                        for well in occupied:
                            well['member_status'] = 'active'
                elif action == 'rename':
                    name = str(payload.get('name', '')).strip()
                    if not name or len(name) > 120:
                        raise ValueError('请填写容器名称（最多120字）')
                    kind = payload.get('type',container['type'])
                    quantity = normalize_quantity(kind, payload.get('quantity', group_quantity(container) if kind in GROUP_TYPES else 1))
                    keys = coordinates(kind, quantity)
                    container['wells'] = resize_members(container, kind, quantity, keys, empty_well)
                    container['type'] = kind
                    container['quantity'] = quantity
                    container['name'] = name
                    container['location'] = str(payload.get('location', ''))[:300]
                else:
                    raise ValueError('未知操作')
                if action != 'plate_contents':
                    container['checked_date'] = ''
            if review_roots:
                checked=[]
                for c in state['containers']:
                    if c['id'] in review_roots and c['status']=='active' and any(member_active(w) for w in c['wells'].values()):
                        c['checked_date']=datetime.fromisoformat(now).date().isoformat();checked.append(c['id'])
                payload={**payload,'check_after':review_id,'checked_after':{'container_ids':checked,'date':datetime.fromisoformat(now).date().isoformat()}}
            payload = commit_projection(state, projection, action, payload)
            if action not in ('undo', 'plate_contents', 'plate_experiment_today', 'word_issue', 'word_archive'):
                from well_groups import reconcile_well_groups
                reconcile_well_groups(state, now)
            if action in {'wells', 'activity', 'transfer', 'relocate', 'recipe_apply', 'recipe_correct'}:
                from well_groups import split_changed_well_groups
                splits = split_changed_well_groups(state, previous, now)
                if splits:
                    payload = {**payload, 'well_group_splits': splits}
            if action in ['transfer','relocate','rename']:
                fill_new_defaults(state, previous)
            state['revision'] += 1
            body = encode(state)
            left, right = self._recent_frames.start(before, body)
            if actor_type != 'unknown' or '_actor_type' in payload:
                payload = {**payload, '_actor_type': actor_type}
            conn.execute('UPDATE current_state SET body=? WHERE id=1', (body,))
            inserted=conn.execute('INSERT INTO events(at,action,payload,before_state,after_state,after_rev) VALUES(?,?,?,?,?,?)',
                         (now, action, encode(payload), self._recent_frames.ready(left, before),
                          self._recent_frames.ready(right, body), state['revision']))
            if client_request_id:
                conn.execute('INSERT INTO command_requests VALUES(?,?,?)',
                             (client_request_id, payload_hash, inserted.lastrowid))
            if undo_target is not None:
                conn.execute('INSERT INTO reversals VALUES(?,?,?)',(undo_target,inserted.lastrowid,now))
            conn.commit()
            # Only a new commit produces a usage event. A diagnostic failure cannot undo it.
            observer = getattr(self, 'on_usage_commit', None)
            if observer is not None:
                try:
                    observer(True, undone_action=payload.get('original_action', '') if action == 'undo' else '')
                except Exception:
                    pass
            self._remember_committed_event(conn, inserted.lastrowid, now, action, payload, previous, state, undo_target)
            if inserted.lastrowid > RECENT_EVENTS:
                self._schedule_history_compression()
        if serialized_state is not None:
            serialized_state(body)
        return state

    def _schedule_history_compression(self):
        if self._maintenance_stop.is_set():
            return
        self._compression_after = time.monotonic() + 0.8
        if self._compression_running:
            return
        self._compression_running = True
        timer = threading.Timer(0.8, self._compress_pending_history)
        timer.daemon = True
        try:
            timer.start()
        except RuntimeError:
            self._compression_running = False
            logging.getLogger(__name__).exception('Could not schedule event compression')

    def _compress_pending_history(self):
        retries = 0
        while not self._maintenance_stop.is_set():
            deadline = self._compression_after
            remaining = max(0.0, deadline - time.monotonic())
            if self._maintenance_stop.wait(remaining):
                break
            if deadline != self._compression_after:
                continue
            try:
                if self.db.is_file() and self._compress_aging_event():
                    retries = 0
                    self._maintenance_stop.wait(0.04)
                    continue
            except sqlite3.OperationalError as error:
                code = getattr(error, 'sqlite_errorcode', 0) & 0xff
                busy = (code in (getattr(sqlite3, 'SQLITE_BUSY', 5), getattr(sqlite3, 'SQLITE_LOCKED', 6))
                        or 'locked' in str(error).lower())
                if busy and retries < 5:
                    retries += 1
                    self._maintenance_stop.wait(0.1 * retries)
                    continue
                if self.db.is_file():
                    logging.getLogger(__name__).exception('Could not compress an aging event')
            except Exception:
                if self.db.is_file():
                    logging.getLogger(__name__).exception('Could not compress an aging event')
            with self.lock:
                # A new commit may have arrived while the final lookup or retry was running.
                if deadline != self._compression_after:
                    retries = 0
                    continue
                self._compression_running = False
                return
        with self.lock:
            self._compression_running = False

    def _compress_aging_event(self, keep_recent=10):
        with self.connect(timeout=0.2, maintenance=True) as conn:
            epoch = self._cache_epoch
            row = conn.execute("""
                SELECT id, before_state, after_state, after_rev FROM events
                WHERE id <= (SELECT id FROM events ORDER BY id DESC LIMIT 1 OFFSET ?)
                AND (typeof(before_state)='text' OR typeof(after_state)='text')
                ORDER BY id DESC LIMIT 1
            """, (keep_recent,)).fetchone()
        if not row:
            return False
        rev = row['after_rev']
        if rev is None:
            rev = loads_state_blob(row['after_state']).get('revision')
        before, after = pack_state_blob(row['before_state']), pack_state_blob(row['after_state'])
        if self._maintenance_stop.is_set():
            return False
        with self.connect(timeout=0.2, maintenance=True) as conn:
            if epoch is not self._cache_epoch:
                return True
            conn.execute("""
                UPDATE events SET before_state=?, after_state=?, after_rev=? WHERE id=?
                AND (typeof(before_state)='text' OR typeof(after_state)='text')
            """, (before, after, rev, row['id']))
        return True

    @staticmethod
    def _compress_event(conn, event_id):
        row = conn.execute("""SELECT before_state, after_state, after_rev FROM events WHERE id=?
                           AND (typeof(before_state)='text' OR typeof(after_state)='text')""", (event_id,)).fetchone()
        if row is None:
            return
        revision = row['after_rev']
        if revision is None:
            revision = loads_state_blob(row['after_state'])['revision']
        conn.execute('UPDATE events SET before_state=?, after_state=?, after_rev=? WHERE id=?',
                     (pack_state_blob(row['before_state']), pack_state_blob(row['after_state']),
                      revision, event_id))

    def snapshot(self, now=None, source='manual', expected_revision=None):
        with self.lock:
            return self._snapshot_locked(now, source, expected_revision)

    def _snapshot_locked(self, now=None, source='manual', expected_revision=None):
        now = (now or current_time()).astimezone(TZ)
        day = now.date().isoformat()
        with self.lock, self.connect() as conn:
            conn.execute('BEGIN IMMEDIATE')
            existing = conn.execute("SELECT id FROM snapshots WHERE date=? AND source='auto'", (day,)).fetchone() if source == 'auto' else None
            snapshot = None
            if existing:
                snapshot_id = existing['id']
            else:
                state = json.loads(conn.execute('SELECT body FROM current_state WHERE id=1').fetchone()[0])
                if source=='auto' and state['revision']==0:
                    return None  # A never-used notebook has no day to archive.
                if expected_revision is not None and state['revision'] != expected_revision:
                    raise Conflict('记录已变化，请刷新后再保存快照')
                active = [c for c in state['containers'] if c['status'] == 'active']
                reviewable = [c for c in active if not layout_only_plate(c)]
                verified = bool(active) and all(c['checked_date'] == day and
                    (any(member_active(w) for w in c['wells'].values()) or empty_review_plate(c))
                    for c in reviewable)
                for container in state['containers']:
                    for well in container['wells'].values():
                        well['day'] = day_number(well['day0'], day) if well['cell'] else None
                        for component in well.get('components',[]):
                            component['day'] = day_number(component['day0'],day)
                snapshot_id = uuid.uuid4().hex
                snapshot = {'id': snapshot_id, 'date': day, 'at': now.isoformat(),
                            'source': source, 'verified': verified, 'state': state}
                conn.execute('INSERT INTO snapshots VALUES(?,?,?,?,?,?)',
                             (snapshot_id, day, snapshot['at'], source, int(verified), encode(state)))
        self.ensure_snapshot_backup(snapshot_id)
        return snapshot

    def ensure_snapshot_backup(self, snapshot_id):
        with self.connect() as conn:
            receipt = conn.execute('SELECT filename FROM snapshot_backups WHERE snapshot_id=?', (snapshot_id,)).fetchone()
        if receipt and self.resolve_backup_file(receipt['filename']) is not None:
            return
        backup = self.backup()
        with self.connect() as conn:
            conn.execute('INSERT OR REPLACE INTO snapshot_backups VALUES(?,?)', (snapshot_id, backup.name))

    def daily(self, now=None):
        now = (now or current_time()).astimezone(TZ)
        from automation import due
        with self.lock:
            if self._import_unavailable:
                raise ValueError('导入恢复尚未完成，已暂停自动归档')
            settings = self.automation.load()
            if not settings['archive_enabled'] or not due(now, settings):
                return None
            return self.snapshot(now, 'auto')

    def snapshots(self, *, day=None, limit=None, before_id=None, paged=False):
        clauses, args = [], []
        if day is not None:
            clauses.append('date=?')
            args.append(day)
        if before_id is not None:
            clauses.append('(at,rowid) < (SELECT at,rowid FROM snapshots WHERE rowid=?)')
            args.append(before_id)
        where = ' WHERE ' + ' AND '.join(clauses) if clauses else ''
        with self.connect() as conn:
            rows = []
            for row in conn.execute('SELECT rowid,id,date,at,source,verified FROM snapshots' + where +
                                    ' ORDER BY at DESC,rowid DESC LIMIT ?', (*args, -1 if limit is None else limit + 1)):
                item = dict(row)
                cursor = item.pop('rowid')
                item['verified'] = bool(item['verified'])
                rows.append((cursor, item))
            return _list_page(rows, limit, paged)

    def get_snapshot(self, snapshot_id):
        with self.connect() as conn:
            row = conn.execute('SELECT * FROM snapshots WHERE id=?', (snapshot_id,)).fetchone()
            if row is None:
                raise ValueError('快照不存在')
            result = dict(row)
            result['state'] = loads_state_blob(result['state'])
            result['verified'] = bool(result['verified'])
            return result

    def events(self, container_id=None, *, wait=True, limit=200, before_id=None, paged=False):
        if wait:
            self._wait_for_history()
        with self.lock, self.connect() as conn:
            conn.execute('BEGIN')
            entries = self._scoped_event_entries(conn, container_id)
            selected = list(islice((entry for entry in entries if before_id is None or entry['event_id'] < before_id), limit + 1))
            return _list_page([(item['id'], item) for item in self._event_payloads(conn, selected)], limit, paged)

    def _scoped_event_entries(self, conn, container_id):
        # Resolve current display-group membership without changing historical names.
        entries = self._event_entries(conn, None)[0]
        if not container_id:
            return iter(entries)
        groups = json.loads(conn.execute("SELECT COALESCE(json_extract(body,'$.display_groups'),'[]') FROM current_state").fetchone()[0])
        group = get_display_group({'display_groups': groups}, container_id)
        related_ids = {container_id, *(group['container_ids'] if group else [])}
        return (entry for entry in entries if entry['action'] == 'confirm'
                or related_ids.intersection(entry['container_ids']))

    def _event_payloads(self, conn, entries, *, with_domain=False):
        if not entries:
            return []
        ids = [entry['event_id'] for entry in entries]
        marks = ','.join('?' for _ in ids)
        payloads = {row['id']: json.loads(row['payload']) for row in conn.execute(
            f'SELECT id, payload FROM events WHERE id IN ({marks})', ids)}
        events = []
        for entry in entries:
            event_id = entry['event_id']
            event = {'id': event_id, 'at': entry['recorded_at'], 'action': entry['action'],
                     'payload': payloads[event_id], 'undone': entry['undone'],
                     'undone_at': entry['undone_at'], 'entry': deepcopy(entry)}
            if with_domain:
                event['domain'] = self._event_cache[event_id][3]
            events.append(event)
        return events

    def event_feed(self, container_id=None, *, q='', domain='', actor='', ops_only=False, undone_only=False,
                   date_from='', date_to='', before_id=None, limit=100, wait=True):
        from workday import EVENT_DOMAINS
        domain = '' if domain == 'all' else domain
        if domain and domain not in EVENT_DOMAINS:
            raise ValueError('无效的日志领域')
        if date_from:
            date_from = date.fromisoformat(date_from).isoformat()
        if date_to:
            date_to = date.fromisoformat(date_to).isoformat()
        if date_from and date_to and date_from > date_to:
            raise ValueError('日志起始日期不能晚于结束日期')
        if before_id is not None:
            before_id = int(before_id)
        limit = min(200, max(1, int(limit)))
        tokens = q.casefold().split()
        domain_counts = dict.fromkeys(EVENT_DOMAINS, 0)
        day_counts = {}
        total = filtered_total = undone_count = 0
        selected = []
        has_more = False
        if wait:
            self._wait_for_history()
        with self.lock, self.connect() as conn:
            conn.execute('BEGIN')
            for entry in self._scoped_event_entries(conn, container_id):
                total += 1
                event_id = entry['event_id']
                _, _, search_text, category, settings = self._event_cache[event_id]
                if actor and entry.get('actor_type','unknown') != actor:
                    continue
                day = entry['occurred_at'][:10]
                if ((date_from and day < date_from) or (date_to and day > date_to)
                        or (ops_only and settings) or any(token not in search_text for token in tokens)):
                    continue
                in_domain = not domain or category == domain
                undone = entry['undone']
                if in_domain and undone:
                    undone_count += 1
                if undone_only and not undone:
                    continue
                domain_counts[category] += 1
                if not in_domain:
                    continue
                filtered_total += 1
                counts = day_counts.setdefault(day, {'total': 0, 'domain_counts': {}})
                counts['total'] += 1
                counts['domain_counts'][category] = counts['domain_counts'].get(category, 0) + 1
                if before_id is None or event_id < before_id:
                    if len(selected) < limit:
                        selected.append(entry)
                    else:
                        has_more = True
            items = self._event_payloads(conn, selected, with_domain=True)
        return {'items': items, 'total': total, 'filtered_total': filtered_total, 'has_more': has_more,
                'next_before_id': selected[-1]['event_id'] if has_more else None,
                'domain_counts': domain_counts, 'undone_count': undone_count, 'day_counts': day_counts}

    def get_transfer(self, transfer_id):
        with self.connect() as conn:
            row = conn.execute('SELECT body FROM transfers WHERE id=?',(transfer_id,)).fetchone()
            if not row:
                raise ValueError('转移凭据不存在')
            record=json.loads(row['body'])
            reversed_row=conn.execute("SELECT r.at FROM events e JOIN reversals r ON r.target_event_id=e.id WHERE json_extract(e.payload,'$.transfer_id')=?",(transfer_id,)).fetchone()
            record['undone']=bool(reversed_row);record['undone_at']=reversed_row['at'] if reversed_row else None
            return record

    def get_lab_record(self,record_id,snapshot_id=None,*,state=None):
        if snapshot_id:
            state=self.get_snapshot(snapshot_id)['state']
        elif state is None:
            state=self.prepare_command().state
        record=next((r for r in state.get('lab_records',[]) if r['id']==record_id),None)
        if not record:raise ValueError('实验记录不存在于所选版本')
        return deepcopy(record)

    def captured_lab_record(self, record_id, revision, version):
        """Cold, explicit drill-down. Load one exact frozen revision, never the current lookalike."""
        revision, version = int(revision), int(version)
        if revision < 0 or version < 1:
            raise ValueError('无效关联版本')
        with self.connect() as conn:
            conn.execute('BEGIN')
            head = self._indexed_revision(conn)
            if revision == head:
                row = conn.execute('SELECT body FROM current_state WHERE id=1').fetchone()
            else:
                row = conn.execute('SELECT after_state FROM events WHERE after_rev=? ORDER BY id DESC LIMIT 1',
                                   (revision,)).fetchone()
                if row is None and revision < head:
                    row = conn.execute('SELECT before_state FROM events WHERE after_rev=? ORDER BY id LIMIT 1',
                                       (revision+1,)).fetchone()
            frozen = loads_state_blob(row[0]) if row else {}
        if frozen.get('revision') == revision:
            for record in frozen.get('lab_records', ()):
                if record['id'] == record_id and record['version'] == version:
                    return record
        raise ValueError('找不到所选引用时的实验记录版本')

    def transfers(self, container_id, *, state=None, limit=None, before_id=None, paged=False):
        with self.connect() as conn:
            conn.execute('BEGIN')
            if state is None:
                groups = conn.execute("SELECT COALESCE(json_extract(body,'$.display_groups'),'[]') FROM current_state").fetchone()[0]
                state = {'display_groups': json.loads(groups)}
            group=get_display_group(state,container_id)
            related_ids={container_id,*(group['container_ids'] if group else [])}
            reversed_transfers = {}
            for transfer_id, at in conn.execute("""
                SELECT json_extract(e.payload,'$.transfer_id'), r.at
                FROM reversals r CROSS JOIN events e ON e.id=r.target_event_id
                WHERE json_type(e.payload,'$.transfer_id')='text' ORDER BY r.target_event_id
            """):
                reversed_transfers.setdefault(transfer_id, at)
            records = []
            where, args = (' WHERE rowid < ?', (before_id,)) if before_id is not None else ('', ())
            for row in conn.execute('SELECT rowid,body FROM transfers' + where + ' ORDER BY rowid DESC', args):
                record = json.loads(row['body'])
                if any(x['id'] in related_ids for x in record['sources']+record['targets']):
                    undone_at = reversed_transfers.get(record['id'])
                    records.append((row['rowid'], {**{key:record[key] for key in ['id','mode','at','sources','targets']},

                        **({'cell_line_passage':True} if record.get('cell_line_passage') else {}),'undone':undone_at is not None,'undone_at':undone_at}))
                    if limit is not None and len(records) > limit:
                        break
            return _list_page(records, limit, paged)

    @staticmethod
    def _history_position(conn):
        return tuple(conn.execute(
            'SELECT (SELECT COUNT(*) FROM events), (SELECT COALESCE(MAX(id), 0) FROM events)'
        ).fetchone())

    def _history_available(self, conn, position=None):
        ready = self._history_cursor == (self._history_position(conn) if position is None else position)
        if not ready or self._legacy_pending:
            self._schedule_history_worker()
        return ready

    def _history_entry(self, conn, event_id, *, wait=False):
        if wait:
            self._wait_for_history()
        self._history_available(conn)
        item = self._event_cache.get(event_id)
        if item is None:
            raise HistoryPreparing()
        return item[1]

    @staticmethod
    def _event_reversals(conn):
        return [tuple(row) for row in conn.execute('''
            SELECT r.target_event_id, r.undo_event_id, r.at, e.after_rev
            FROM reversals r LEFT JOIN events e ON e.id = r.undo_event_id
            ORDER BY r.target_event_id
        ''')]

    def _advance_legacy_defaults(self, position, at, action, payload, state):
        previous = position[0] - 1, position[1] - 1
        containers = {c['id']: c for c in state['containers']}
        encoded = encode(payload)
        for key, (covered, event_id, _) in self._legacy_defaults.items():
            if event_id or covered != previous:
                continue
            field, cid, created_at = key
            wells = containers.get(cid, {}).get('wells', {})
            if field == 'well_defaults':
                if action == 'wells' and payload.get('id') == cid:
                    for selected in payload.get('wells', ()):
                        default = metadata_defaults(wells.get(selected))
                        if default:
                            self._legacy_defaults[key] = (position, position[1], default)
                            break
                    else:
                        self._legacy_defaults[key] = (position, 0, None)
                else:
                    self._legacy_defaults[key] = (position, 0, None)
            else:
                default = next((w['medium'] for w in wells.values() if w.get('medium')), None)
                if action == 'undo' or default is None:
                    self._legacy_defaults[key] = (position, 0, None)
                elif encode(cid) in encoded or (action == 'create' and at == created_at):
                    self._legacy_defaults[key] = (position, position[1], deepcopy(default))
                elif not payload.get('transfer_id'):
                    self._legacy_defaults[key] = (position, 0, None)

    def _remember_committed_event(self, conn, event_id, at, action, payload, before, after, undo_target):
        from workday import event_entry, event_metadata

        def projected_entry(event_id):
            item = self._event_cache.get(event_id)
            return item[1] if item is not None else None

        try:
            if undo_target is not None and projected_entry(undo_target) is None:
                self._history_available(conn)
                return
            terms = []
            row = {'id': event_id, 'at': at, 'action': action, 'payload': None}
            entry = event_entry(conn, row, projected_entry, payload, record_terms=terms,
                                snapshots={'before_state': before, 'after_state': after})
            self._event_cache[event_id] = (after['revision'], entry, *event_metadata(entry, payload, terms))
            if self._recipe_may_change(action, payload):
                previous = {item['id']: item for item in before['containers']}
                changed = [item for item in after['containers'] if any(
                    item.get(field) != previous.get(item['id'], {}).get(field)
                    for field in ('wells', 'medium_defaults'))]
                self._recipe_live = None
                self._recipe_generation += 1
                recipes = self._recipes_from_containers(changed)
                if action == 'cryo_withdraw_vials' and payload.get('medium'):
                    recipe = merge_medium(None, payload['medium'])
                    recipes.setdefault(recipe_key(recipe), recipe)
                if recipes:
                    self._recipe_events[event_id] = recipes
            if undo_target is not None:
                self._recipe_live = None
                self._recipe_generation += 1

            position = self._history_position(conn)
            if self._legacy_defaults and position[1] == event_id:
                self._advance_legacy_defaults(position, at, action, payload, after)
            count, cursor = self._history_cursor
            if position == (count + 1, event_id) and event_id == cursor + 1:
                self._history_cursor = position
            else:
                self._history_available(conn)
        except Exception:
            logging.getLogger(__name__).exception('Could not project committed Lab Note event')
            self._history_available(conn)

    @staticmethod
    def _indexed_revision(conn):
        if hasattr(conn, 'blobopen'):
            with closing(conn.blobopen('current_state', 'body', 1, readonly=True)) as blob:
                prefix = blob.read(128)
        else:
            prefix = conn.execute('SELECT substr(CAST(body AS BLOB),1,128) FROM current_state WHERE id=1').fetchone()[0]
        match = re.match(rb'\s*\{\s*"revision"\s*:\s*(\d+)\s*[,}]', prefix)
        if match:
            return int(match[1])
        # Older imports can store top-level fields in a different order.
        return conn.execute("SELECT json_extract(body,'$.revision') FROM current_state WHERE id=1").fetchone()[0]

    def pulse(self, *, desktop=True, revision=None):
        with self.connect() as conn:
            conn.execute('BEGIN')
            if revision is None:
                revision = self._indexed_revision(conn)
            count, newest = conn.execute("SELECT count(*), (SELECT id FROM snapshots ORDER BY rowid DESC LIMIT 1) FROM snapshots").fetchone()
            ready = self._history_available(conn) and not self._legacy_pending
        status = self.backup_status(marker_only=True) if desktop else {}
        return {'revision': revision, 'today': current_time().date().isoformat(), 'snapshot_marker': f'{count}:{newest or ""}',
                'history_ready': ready, **status}

    def start_history_warmup(self):
        with self.connect() as conn:
            self._history_available(conn)

    def stop_history_warmup(self):
        with self._history_condition:
            self._maintenance_stop.set()
            worker = self._history_worker
            self._history_condition.notify_all()
        if worker and worker is not threading.current_thread():
            worker.join()

    def _schedule_history_worker(self):
        if self._history_worker is None and not self._maintenance_stop.is_set():
            self._history_error = False
            self._history_worker = threading.Thread(target=self._warm_history, args=(self._cache_epoch,),
                                                    name='lab-note-history', daemon=True)
            self._history_worker.start()

    def _wait_for_history(self):
        with self._history_condition:
            while True:
                with self.connect() as conn:
                    if self._history_available(conn):
                        return
                if self._maintenance_stop.is_set():
                    raise HistoryPreparing()
                self._history_condition.wait()
                if self._history_error or self._maintenance_stop.is_set():
                    raise HistoryPreparing()

    def _warm_history(self, epoch):
        from workday import event_entry, event_metadata
        try:
            while True:
                # Use short connections so imports can replace files on Windows.
                with self.connect() as conn:
                    if epoch is not self._cache_epoch or self._maintenance_stop.is_set():
                        return
                    count, cursor = self._history_cursor
                    position = self._history_position(conn)
                    if position == (count, cursor):
                        break
                    if position[1] < cursor or (position[1] - cursor != position[0] - count and position[0] - count != conn.execute(
                            'SELECT count(*) FROM events WHERE id>?', (cursor,)).fetchone()[0]):
                        self._event_cache.clear()
                        self._recipe_events.clear()
                        self._recipe_generation += 1
                        count = cursor = 0
                    row = conn.execute('SELECT id,at,action,payload,after_rev FROM events WHERE id>? ORDER BY id LIMIT 1', (cursor,)).fetchone()
                    if row is None:
                        self._history_cursor = position
                        break
                    eid, _, action, raw, revision = row
                    if eid not in self._event_cache:
                        payload, snapshots, terms = json.loads(raw), {}, []
                        if revision is None or self._recipe_may_change(action, payload):
                            after = loads_state_blob(conn.execute('SELECT after_state FROM events WHERE id=?', (eid,)).fetchone()[0])
                            snapshots['after_state'] = after
                            revision = after['revision']
                            if self._recipe_may_change(action, payload):
                                recipes = self._recipes_from_containers(after['containers'])
                                if action == 'cryo_withdraw_vials' and payload.get('medium'):
                                    recipe = merge_medium(None, payload['medium'])
                                    recipes.setdefault(recipe_key(recipe), recipe)
                                if recipes:
                                    self._recipe_events[eid] = recipes
                                    self._recipe_generation += 1
                        def lookup(event_id):
                            entry = self._event_cache.get(event_id)
                            return entry[1] if entry else None
                        entry = event_entry(conn, row, lookup, payload, record_terms=terms, snapshots=snapshots)
                        self._event_cache[eid] = (revision, entry, *event_metadata(entry, payload, terms))
                    self._history_cursor = count + 1, eid
                    self._recipe_live = None
                time.sleep(0)
            self._warm_legacy_defaults(epoch)
        except Exception:
            with self.lock:
                if epoch is self._cache_epoch and not self._maintenance_stop.is_set():
                    self._history_error = True
                    logging.getLogger(__name__).exception('Could not prepare Lab Note history')
        finally:
            with self._history_condition:
                if epoch is self._cache_epoch:
                    self._history_worker = None
                    if self._legacy_pending and not self._history_error:
                        self._schedule_history_worker()
                self._history_condition.notify_all()

    def _warm_legacy_defaults(self, epoch):
        with self.lock:
            pending = self._legacy_pending.copy()
            previous = {key: self._legacy_defaults.get(key) for key in pending}
        if not pending or self._maintenance_stop.is_set() or epoch is not self._cache_epoch:
            return

        with self.connect() as conn:
            conn.execute('BEGIN')
            position = self._history_position(conn)
            requests = {'well_defaults': {}, 'medium_defaults': {}}
            for key, cached in previous.items():
                field, cid, at = key
                cursor = 0
                if cached is not None:
                    covered, event_id, _ = cached
                    if not event_id and position[0] - covered[0] == position[1] - covered[1] and covered[1] <= position[1]:
                        cursor = covered[1]
                requests[field][cid] = (key, {'id': cid, 'at': at, 'after_id': cursor})

            well_requests = requests['well_defaults']
            well_rows = {}
            if well_requests:
                well_rows = {row['id']: json.loads(row['payload']) for row in conn.execute('''
                    SELECT e.id,e.payload FROM events e JOIN json_each(?) j
                        ON json_extract(e.payload,'$.id')=json_extract(j.value,'$.id')
                    WHERE e.action='wells' AND e.id>json_extract(j.value,'$.after_id')
                        AND NOT EXISTS (SELECT 1 FROM reversals WHERE target_event_id=e.id)
                    ''', (encode([item[1] for item in well_requests.values()]),))}

            medium_requests = requests['medium_defaults']
            medium_rows = {}
            if medium_requests:
                medium_rows = {row['id']: json.loads(row['containers']) for row in conn.execute('''
                    WITH requested AS (
                        SELECT json_extract(value,'$.id') AS cid, json_extract(value,'$.at') AS created_at,
                               json_extract(value,'$.after_id') AS after_id
                        FROM json_each(?)
                    )
                    SELECT e.id,json_group_array(requested.cid) AS containers
                    FROM events e LEFT JOIN transfers t ON t.id=json_extract(e.payload,'$.transfer_id')
                    JOIN requested ON e.id>requested.after_id AND (
                        instr(e.payload,json_quote(requested.cid))>0
                        OR (t.id IS NOT NULL AND instr(t.body,json_quote(requested.cid))>0)
                        OR (e.action='create' AND e.at=requested.created_at))
                    WHERE e.action!='undo' AND NOT EXISTS (SELECT 1 FROM reversals WHERE target_event_id=e.id)
                    GROUP BY e.id
                    ''', (encode([item[1] for item in medium_requests.values()]),))}
            conn.commit()

        found = {}
        for event_id in sorted(well_rows.keys() | medium_rows.keys()):
            if self._maintenance_stop.is_set() or epoch is not self._cache_epoch:
                return
            well_payload = well_rows.get(event_id)
            well_id = well_payload['id'] if well_payload is not None else None
            well_key = well_requests[well_id][0] if well_id is not None else None
            medium_keys = {cid: medium_requests[cid][0] for cid in medium_rows.get(event_id, ())
                           if medium_requests[cid][0] not in found}
            if (well_key is None or well_key in found) and not medium_keys:
                continue
            with self.connect() as conn:
                if epoch is not self._cache_epoch:
                    return
                body = conn.execute('SELECT after_state FROM events WHERE id=?', (event_id,)).fetchone()
            if body is None:
                continue
            for c in loads_state_blob(body[0])['containers']:
                cid = c['id']
                if cid == well_id and well_key not in found:
                    for well in well_payload.get('wells', ()):
                        default = metadata_defaults(c['wells'].get(well))
                        if default:
                            found[well_key] = (position, event_id, default)
                            break
                if cid in medium_keys:
                    default = next((w['medium'] for w in c['wells'].values() if w.get('medium')), None)
                    if default:
                        found[medium_keys[cid]] = (position, event_id, default)

        with self._history_condition:
            if epoch is not self._cache_epoch:
                return
            for key, requested_at in pending.items():
                current = self._legacy_defaults.get(key)
                if current is None or current[0][1] <= position[1]:
                    self._legacy_defaults[key] = found.get(key, (position, 0, None))
                if self._legacy_pending.get(key) == requested_at:
                    self._legacy_pending.pop(key)
            self._history_condition.notify_all()

    def _undo_candidate(self, conn, *, with_state=False):
        columns = 'e.id, e.at, e.action'
        if with_state:
            columns += ', e.before_state, e.after_state'
        return conn.execute(f"""
            SELECT {columns} FROM events e LEFT JOIN reversals r ON r.target_event_id=e.id
            WHERE e.action!='undo' AND r.target_event_id IS NULL ORDER BY e.id DESC LIMIT 1
        """).fetchone()

    def undo_info(self, *, wait=True):
        if wait:
            self._wait_for_history()
        with self.lock, self.connect() as conn:
            row = self._undo_candidate(conn)
            if row is None:
                return None
            try:
                entry = self._history_entry(conn, row['id'])
            except HistoryPreparing:
                return None
            return {'event_id':row['id'],'action':row['action'],'title':entry['title'],'at':row['at'],
                    'containers':deepcopy(entry['containers']),'summary':entry['summary']}

    def _event_entries(self, conn, max_revision, *, require_complete=True, position=None, reversals=None):
        """Read cached event projections with reversal metadata from this transaction."""
        position = self._history_position(conn) if position is None else position
        ready = self._history_available(conn, position)
        if require_complete and not ready:
            raise HistoryPreparing()
        undone = {}
        reversals = self._event_reversals(conn) if reversals is None else reversals
        for target_id, undo_id, at, undo_revision in reversals:
            if undo_revision is None and undo_id in self._event_cache:
                undo_revision = self._event_cache[undo_id][0]
            if max_revision is None or undo_revision is None or undo_revision <= max_revision:
                undone[target_id] = at
        entries = []
        for event_id in sorted(self._event_cache, reverse=True):
            revision, entry, *_ = self._event_cache[event_id]
            if event_id <= position[1] and (max_revision is None or revision is None or revision <= max_revision):
                undone_at = undone.get(event_id)
                entries.append({**entry, 'undone': bool(undone_at), 'undone_at': undone_at})
        return entries, entries[0]['event_id'] if entries else None

    def workday(self, now=None, *, state=None, wait=True):
        from workday import build_workday, snapshot_headers
        if wait:
            self._wait_for_history()
        now = now or current_time()
        day = now.astimezone(TZ).date().isoformat()
        with self.lock, self.connect() as conn:
            conn.execute('BEGIN')
            revision = self._indexed_revision(conn) if state is None else state['revision']
            position = self._history_position(conn)
            ready = self._history_available(conn, position)
            if wait and not ready:
                raise HistoryPreparing()
            headers = snapshot_headers(conn, day)
            reversals = self._event_reversals(conn)
            key = (day, revision, position, self._history_cursor, ready,
                   tuple(tuple(row) if row is not None else None for row in headers), tuple(reversals))
            if key == self._workday_key:
                return deepcopy(self._workday_result)
            if state is None:
                state = json.loads(conn.execute('SELECT body FROM current_state WHERE id=1').fetchone()[0])
            entries, _ = self._event_entries(conn, revision, require_complete=wait,
                                             position=position, reversals=reversals)
            result = build_workday(conn, state, now, preloaded_entries=entries,
                                   snapshot_revisions=self._snapshot_revisions, headers=headers)
            result['history_ready'] = ready
            self._workday_key, self._workday_result = key, result
            return deepcopy(result)

    def activities(self,container_id=None,day=None,max_revision=None,*,state=None,wait=True,
                   limit=None,before_id=None,paged=False):
        if wait:
            self._wait_for_history()
        with self.lock, self.connect() as conn:
            conn.execute('BEGIN')
            entries, latest_id = self._event_entries(conn, max_revision)
            group = None
            if container_id is not None:
                if state is None and max_revision is not None and latest_id is not None:
                    state = loads_state_blob(conn.execute('SELECT after_state FROM events WHERE id=?', (latest_id,)).fetchone()[0])
                elif state is None:
                    groups = json.loads(conn.execute("SELECT COALESCE(json_extract(body,'$.display_groups'),'[]') FROM current_state").fetchone()[0])
                    state = {'display_groups': groups}
                group = get_display_group(state, container_id)
            related_ids = {container_id, *(group['container_ids'] if group else [])}
        if before_id is not None:
            anchor = next((e for e in entries if e['event_id'] == before_id), None)
            entries = [e for e in entries if anchor and (e['occurred_at'], e['event_id']) < (anchor['occurred_at'], before_id)]
        entries=[e for e in entries if (e['is_operation'] or e['action'] in ['check','batch_commit','confirm','word_issue','word_archive'])
                 and (not container_id or related_ids.intersection(e['container_ids'])) and (not day or e['occurred_at'][:10]==day)]
        entries.sort(key=lambda e:(e['occurred_at'],e['event_id']),reverse=True)
        if limit is None and day is None:
            limit = 200
        selected = entries[:limit + 1] if limit is not None else entries
        return _list_page([(e['event_id'], deepcopy(e)) for e in selected], limit, paged)

    def backup(self):
        from word_templates import snapshot_templates
        with self.lock:
            directory = self.backup_dir()
            try:
                directory.mkdir(parents=True, exist_ok=True)
            except OSError as exc:
                raise ValueError(f'无法访问当前备份目录（{directory}）：{exc}') from exc
            target = directory / f'culture-{current_time():%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:8]}.sqlite3'
            temporary = target.with_suffix('.tmp')
            templates = target.with_suffix('.templates.zip')
            template_tmp = target.with_suffix('.templates.tmp')
            checksum_path = target.with_suffix('.sha256')
            try:
                from lab_attachments import embed_backup_images
                with self.connect() as source, closing(sqlite3.connect(temporary)) as destination:
                    source.backup(destination)
                    with destination:
                        embed_backup_images(destination, self.directory)
                    if destination.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                        raise RuntimeError('备份完整性校验失败')
                os.chmod(temporary, 0o600)
                snapshot_templates(self.directory, template_tmp)
                os.chmod(template_tmp, 0o600)
                checksum = hashlib.sha256()
                with temporary.open('rb') as saved:
                    for block in iter(lambda: saved.read(1024 * 1024), b''):
                        checksum.update(block)
                checksum_path.write_text(f'{checksum.hexdigest()}  {target.name}\n')
                template_tmp.replace(templates)
                temporary.replace(target)
                return target
            except Exception:
                for leftover in (temporary, template_tmp, checksum_path, templates):
                    leftover.unlink(missing_ok=True)
                raise

    def storage_stats(self):
        """Inspect the database on request, without loading historical states."""
        with self.lock, self.connect() as conn:
            conn.execute('BEGIN')
            total_events, compressed_events = conn.execute("""
                SELECT COUNT(*), COUNT(CASE WHEN typeof(before_state)='blob'
                    AND typeof(after_state)='blob' THEN 1 END) FROM events
            """).fetchone()
            total_snapshots, compressed_snapshots = conn.execute("""
                SELECT COUNT(*), COUNT(CASE WHEN typeof(state)='blob' THEN 1 END) FROM snapshots
            """).fetchone()
            free_pages = conn.execute('PRAGMA freelist_count').fetchone()[0]
            page_size = conn.execute('PRAGMA page_size').fetchone()[0]
            return {
                'db_bytes': self.db.stat().st_size,
                'total_events': total_events,
                'compressed_events': compressed_events,
                'total_snapshots': total_snapshots,
                'compressed_snapshots': compressed_snapshots,
                'reclaimable_bytes': free_pages * page_size,
                'keep_recent_window': RECENT_EVENTS,
            }

    def compact_storage(self, keep_recent=RECENT_EVENTS, vacuum=True):
        """Compress cold events and snapshots atomically, preserving their JSON."""
        if type(keep_recent) is not int or not 0 <= keep_recent <= 2**63 - 1:
            raise ValueError('保留的近期事件数须为非负整数')
        if type(vacuum) is not bool:
            raise ValueError('回收空间选项须为布尔值')
        with self.lock:
            with self.connect() as conn:
                conn.execute('BEGIN IMMEDIATE')
                before_bytes = self.db.stat().st_size
                # Materialize only identifiers, then load and pack one state pair at a time.
                events = conn.execute("""
                    SELECT id FROM events WHERE id <= (
                        SELECT id FROM events ORDER BY id DESC LIMIT 1 OFFSET ?)
                    AND (typeof(before_state)='text' OR typeof(after_state)='text')
                """, (keep_recent,)).fetchall()
                for event in events:
                    self._compress_event(conn, event['id'])
                snapshots = conn.execute("SELECT id FROM snapshots WHERE typeof(state)='text'").fetchall()
                for snapshot in snapshots:
                    sid = snapshot['id']
                    raw = conn.execute('SELECT state FROM snapshots WHERE id=?', (sid,)).fetchone()[0]
                    conn.execute('UPDATE snapshots SET state=? WHERE id=?', (pack_state_blob(raw), sid))
            if vacuum:
                with self.connect() as conn:
                    conn.execute('VACUUM')
                    if conn.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                        raise RuntimeError('数据库整理后完整性校验失败')
            stats = self.storage_stats()
            return {
                'before_bytes': before_bytes,
                'after_bytes': stats['db_bytes'],
                'saved_bytes': max(0, before_bytes - stats['db_bytes']),
                'compressed_events': len(events),
                'compressed_snapshots': len(snapshots),
                'stats': stats,
            }
