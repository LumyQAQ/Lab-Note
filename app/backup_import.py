"""Bounded, local-only complete backup import with durable rollback.

No archive-controlled path is ever extracted. A fixed rollback journal is replayed
before Store opens SQLite. The server's process lock excludes another backend.
"""
from contextlib import closing
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import stat
import tempfile
import time
import zipfile
import zlib

MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
MAX_EXPANDED_BYTES = 256 * 1024 * 1024
MAX_STATE_BYTES = 32 * 1024 * 1024
MAX_MEMBERS = 132
TTL = 900
JOURNAL = '.backup-import-recovery'


class ImportUnavailableError(Exception):
    """Raised when an interrupted import recovery pauses normal backup/import work."""


def _sync(path):
    with Path(path).open('r+b') as stream:
        os.fsync(stream.fileno())


def _sync_dir(path):
    if os.name != 'nt':
        fd = os.open(path, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def _copy_file(source, target):
    temporary = Path(str(target) + '.import-tmp')
    shutil.copyfile(source, temporary)
    os.chmod(temporary, 0o600)
    _sync(temporary)
    os.replace(temporary, target)
    _sync_dir(Path(target).parent)


def _replace_templates(source, directory):
    target = directory / 'word_templates'
    temporary = directory / '.word-templates-import'
    if temporary.exists():
        shutil.rmtree(temporary)
    shutil.copytree(source, temporary)
    for file in temporary.iterdir():
        _sync(file)
    _sync_dir(temporary)
    if target.exists():
        shutil.rmtree(target)
    os.replace(temporary, target)
    _sync_dir(directory)


def recover_pending_import(directory):
    """Use fixed paths only; retain journal on failure and refuse Store startup."""
    directory = Path(directory)
    journal = directory / JOURNAL
    marker = journal / 'ready'
    if not marker.exists():
        return
    if journal.is_symlink() or marker.is_symlink():
        raise ValueError('导入恢复目录异常，请保留文件并联系维护者')
    try:
        for file in journal.rglob('*'):
            if file.is_symlink():
                raise ValueError('恢复副本不能包含符号链接')
        _copy_file(journal / 'culture.sqlite3', directory / 'culture.sqlite3')
        for suffix in ('-wal', '-shm', '-journal'):
            Path(str(directory / 'culture.sqlite3') + suffix).unlink(missing_ok=True)
        with closing(sqlite3.connect(directory / 'culture.sqlite3')) as conn:
            from lab_attachments import restore_backup_images
            restore_backup_images(conn, directory)
        _replace_templates(journal / 'word_templates', directory)
        marker.unlink()
        _sync_dir(journal)
    except Exception as exc:
        raise ValueError('上次导入尚未完成，自动恢复失败；已保留恢复副本，请检查磁盘后重启') from exc


def _template_fingerprint(directory):
    folder = directory / 'word_templates'
    digest = hashlib.sha256()
    if folder.is_symlink():
        raise ValueError('个人模板目录不能是符号链接')
    if folder.exists():
        for file in sorted(folder.rglob('*')):
            if file.is_symlink() or not file.is_file():
                raise ValueError('个人模板目录包含非普通文件，请先整理后再导入')
            digest.update(str(file.relative_to(folder)).encode())
            digest.update(b'\0')
            with file.open('rb') as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(block)
    return digest.hexdigest()


def _json(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('备份 JSON 包含重复字段')
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=unique, parse_constant=lambda v: (_ for _ in ()).throw(ValueError('无效数值')))


def _state(raw, *, schema=None, types=None, fields=None):
    if isinstance(raw, bytes) and raw.startswith(b'ZLIB1:'):
        decoder = zlib.decompressobj()
        raw = decoder.decompress(raw[6:], MAX_STATE_BYTES + 1)
        if len(raw) > MAX_STATE_BYTES or not decoder.eof or decoder.unused_data:
            raise ValueError('历史记录解压内容过大或无效')
    if not isinstance(raw, (str, bytes)) or len(raw) > MAX_STATE_BYTES:
        raise ValueError('记录内容过大或格式无效')
    value = _json(raw)
    if (not isinstance(value, dict) or type(value.get('revision')) is not int
            or not 0 <= value['revision'] < 2**52 or not isinstance(value.get('containers'), list)):
        raise ValueError('备份缺少有效的记录版本或容器列表')
    for field in ('containers', 'lab_records', 'frozen_batches', 'display_groups', 'word_editions'):
        items = value.get(field, [])
        if not isinstance(items, list) or any(not isinstance(item, dict) for item in items):
            raise ValueError('备份记录列表格式无效')
        identifiers = [item.get('id') for item in items]
        if (any(not isinstance(key, str) or not key for key in identifiers)
                or (field != 'word_editions' and len(set(identifiers)) != len(identifiers))):
            raise ValueError('备份记录编号缺失或重复')
    lab_records = value.get('lab_records', [])
    if lab_records:
        if schema is None:
            from lab_records import load_schema
            schema = load_schema()
        from datetime import date, datetime
        for record in lab_records:
            if (any(not isinstance(record.get(key), str) for key in
                    ('id', 'type', 'variant', 'title', 'record_date', 'status', 'created_at', 'updated_at'))
                    or type(record.get('version')) is not int or record['version'] < 1
                    or record['type'] not in schema['modules']
                    or record['variant'] not in schema['modules'][record['type']]['variants']
                    or not isinstance(record.get('data'), dict) or not isinstance(record.get('tables'), dict)
                    or any(not isinstance(record.get(key), list) for key in ('files', 'cell_sources', 'record_refs'))):
                raise ValueError('备份实验记录字段不完整或类型无效')
            date.fromisoformat(record['record_date'])
            datetime.fromisoformat(record['created_at'])
            datetime.fromisoformat(record['updated_at'])
            for rows in record['tables'].values():
                if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
                    raise ValueError('备份实验记录表格格式无效')
    for lot in value.get('frozen_batches', []):
        if (any(not isinstance(lot.get(key), str) for key in ('id', 'name', 'at'))
                or type(lot.get('vials')) is not int or lot['vials'] < 0
                or not isinstance(lot.get('sources'), list)):
            raise ValueError('备份冻存批次字段不完整或类型无效')
    for edition in value.get('word_editions', []):
        if (any(not isinstance(edition.get(key), str) for key in
                ('id', 'record_id', 'record_updated_at', 'filename', 'generated_at'))
                or type(edition.get('version')) is not int or edition['version'] < 1):
            raise ValueError('备份 Word 稿件字段不完整或类型无效')
    for group in value.get('display_groups', []):
        if not isinstance(group.get('container_ids'), list) or any(not isinstance(key, str) for key in group['container_ids']):
            raise ValueError('备份显示分组字段不完整')
    if value['containers']:
        if types is None or fields is None:
            from store import FIELDS, TYPES
            types = TYPES if types is None else types
            fields = FIELDS if fields is None else fields
        ids = set()
        for container in value['containers']:
            if (not isinstance(container.get('id'), str) or container['id'] in ids
                    or container.get('type') not in types or not isinstance(container.get('name'), str)
                    or container.get('status') not in ('active', 'archived')
                    or not isinstance(container.get('wells'), dict)):
                raise ValueError('备份容器记录不完整')
            ids.add(container['id'])
            if any(not isinstance(well, dict) or any(not isinstance(well.get(key), str) for key in fields)
                   for well in container['wells'].values()):
                raise ValueError('备份孔位记录格式无效')
    return value


def _schema(conn):
    return {(row[0], row[1]): re.sub(r'\s+', '', row[2] or '').lower().replace('ifnotexists', '')
            for row in conn.execute("SELECT type,name,sql FROM sqlite_master")}


def _validate_database(directory):
    from lab_records import load_schema
    from store import FIELDS, TYPES, Store
    schema = load_schema()
    state_opts = {'schema': schema, 'types': TYPES, 'fields': FIELDS}
    db = directory / 'culture.sqlite3'
    # Reject user-authored SQL objects before running any application queries.
    with tempfile.TemporaryDirectory() as reference:
        expected = Store(reference)
        with expected.connect() as conn:
            expected_schema = _schema(conn)
    legacy = dict(expected_schema)
    legacy[('table', 'events')] = legacy[('table', 'events')].replace(',after_revinteger)', ')')
    earliest = {key: value for key, value in legacy.items()
                if key not in {('table', 'command_requests'), ('index', 'sqlite_autoindex_command_requests_1')}}
    attachment_refs_schema = {
        ('table', 'lab_attachment_refs'): 'createtablelab_attachment_refs(sha256textprimarykeynotnull)',
        ('index', 'sqlite_autoindex_lab_attachment_refs_1'): '',
    }
    backup_images_schema = {
        ('table', 'lab_backup_images'): 'createtablelab_backup_images(sha256textprimarykeynotnull,contentblobnotnull)',
        ('index', 'sqlite_autoindex_lab_backup_images_1'): '',
    }
    def _strip_optional_attachment_tables(found, allow_backup_images):
        cleaned = dict(found)
        if ('table', 'lab_attachment_refs') in cleaned:
            for k, v in attachment_refs_schema.items():
                if cleaned.get(k) != v:
                    return None
                cleaned.pop(k, None)
        if allow_backup_images and ('table', 'lab_backup_images') in cleaned:
            for k, v in backup_images_schema.items():
                if cleaned.get(k) != v:
                    return None
                cleaned.pop(k, None)
        return cleaned
    with closing(sqlite3.connect(db.as_uri() + '?mode=ro&immutable=1', uri=True)) as conn:
        conn.execute('PRAGMA trusted_schema=OFF')
        if _strip_optional_attachment_tables(_schema(conn), True) not in (expected_schema, legacy, earliest):
            raise ValueError('备份数据库结构不兼容或包含未知 SQL 对象，请使用对应版本导出完整备份')
        if conn.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
            raise ValueError('备份数据库完整性校验失败')
        # Store initializes an empty database, so require a real current record
        # before migration; never turn a missing record into a valid blank import.
        rows = conn.execute('SELECT id, body FROM current_state').fetchall()
        if len(rows) != 1 or rows[0][0] != 1:
            raise ValueError('备份缺少唯一的当前记录')
        _state(rows[0][1], **state_opts)
    staged = Store(directory)  # Only exact known SQL has passed preflight.
    with staged.connect() as conn:
        if _strip_optional_attachment_tables(_schema(conn), False) != expected_schema:
            raise ValueError('备份数据库升级后结构不兼容')
        rows = conn.execute('SELECT id, body FROM current_state').fetchall()
        if len(rows) != 1 or rows[0][0] != 1:
            raise ValueError('备份缺少唯一的当前记录')
        state = _state(rows[0][1], **state_opts)
        maximum = state['revision']
        for before, after, rev, payload in conn.execute('SELECT before_state,after_state,after_rev,payload FROM events'):
            first, last = _state(before, **state_opts), _state(after, **state_opts)
            if not isinstance(_json(payload), dict) or (rev is not None and rev != last['revision']):
                raise ValueError('备份操作历史格式无效')
            maximum = max(maximum, first['revision'], last['revision'])
        for (raw,) in conn.execute('SELECT state FROM snapshots'):
            maximum = max(maximum, _state(raw, **state_opts)['revision'])
        for (raw,) in conn.execute('SELECT body FROM transfers'):
            if not isinstance(_json(raw), dict):
                raise ValueError('备份流转记录格式无效')
        counts = {table: conn.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0]
                  for table in ('events', 'snapshots', 'transfers')}
    # Exercise existing read/default/projection APIs against staging only.
    staged.state()
    staged.events()
    staged.snapshots()
    staged.workday()
    staged.medium_recipes()
    staged.transfers('')
    from cryo_storage import contamination_risk_map, evaluate_minus80_viability, stock_group_remaining_map
    contamination_risk_map(state)
    evaluate_minus80_viability(state)
    stock_group_remaining_map(state)
    for record in state.get('lab_records', []):
        staged.get_lab_record(record['id'])
    return {**counts, **{key: len(state.get(key, [])) for key in ('containers', 'lab_records', 'frozen_batches')},
            'source_revision': state['revision']}, maximum


def _validate_templates(directory):
    import word_templates as wt
    folder = directory / 'word_templates'
    registry = folder / 'registry.json'
    if not registry.exists():
        if folder.exists() and list(folder.iterdir()):
            raise ValueError('备份缺少 Word 模板注册表')
        folder.mkdir(exist_ok=True)
        registry.write_text(json.dumps({'templates': [], 'default_template_id':'builtin-standard-v1'}))
    data = _json(registry.read_bytes())
    if not isinstance(data, dict) or set(data) != {'templates', 'default_template_id'} or not isinstance(data['templates'], list):
        raise ValueError('备份 Word 模板注册表格式无效')
    seen = set()
    for entry in data['templates']:
        if not isinstance(entry, dict) or not re.fullmatch(r'TPL-[A-F0-9]{12}', str(entry.get('id', ''))) or entry['id'] in seen:
            raise ValueError('备份 Word 模板编号无效或重复')
        seen.add(entry['id'])
        for field in ('name', 'filename', 'description', 'scope', 'created_at'):
            if not isinstance(entry.get(field), str) or len(entry[field]) > 1000:
                raise ValueError('备份 Word 模板信息不完整')
        parsed = wt.parse_docx_template((folder / (entry['id'] + '.docx')).read_bytes())
        # Renderer configuration is derived from the real DOCX, never trusted JSON.
        for key in ('mode', 'sections', 'style', 'placeholders'):
            if entry.get(key) != parsed[key]:
                raise ValueError('备份 Word 模板注册信息与文档不一致')
    if {p.name for p in folder.iterdir()} != {'registry.json', *(key + '.docx' for key in seen)}:
        raise ValueError('备份包含未登记的 Word 模板')
    if data['default_template_id'] not in seen | {item['id'] for item in wt.BUILTIN_CATALOG}:
        raise ValueError('备份默认 Word 模板不存在')
    wt.list_templates(directory)
    return len(seen)


class BackupImporter:
    def __init__(self, store):
        self.store = store
        self.pending = {}

    def _clear(self):
        for item in self.pending.values():
            item['temporary'].cleanup()
        self.pending.clear()

    def preview(self, blob):
        import word_templates as wt
        with self.store.lock:
            if self.store._import_unavailable:
                raise ImportUnavailableError('导入恢复尚未完成，已暂停读写')
            self._clear()  # One bounded staging slot, invalidated on every new selection.
        if not isinstance(blob, bytes) or not 0 < len(blob) <= MAX_ARCHIVE_BYTES:
            raise ValueError('完整备份 ZIP 不能为空或超过 64 MiB')
        temporary = tempfile.TemporaryDirectory(prefix='lab-note-import-')
        directory = Path(temporary.name)
        try:
            # Extract and validate entirely in the isolated staging directory without holding store.lock.
            with zipfile.ZipFile(io.BytesIO(blob)) as archive:
                members = archive.infolist()
                names = [item.filename for item in members]
                if (len(members) > MAX_MEMBERS or len(names) != len(set(names))
                        or sum(item.file_size for item in members) > MAX_EXPANDED_BYTES):
                    raise ValueError('备份包含重复文件、文件过多或解压后超过 256 MiB')
                if not {'culture.sqlite3', 'original-file.sha256'} <= set(names):
                    raise ValueError('请选择包含数据库与 SHA-256 校验文件的完整备份 ZIP')
                for item in members:
                    name = item.filename
                    mode = item.external_attr >> 16
                    if (name not in ('culture.sqlite3', 'original-file.sha256', 'history.json', '恢复说明.txt', 'word_templates/registry.json')
                            and not re.fullmatch(r'word_templates/TPL-[A-F0-9]{12}\.docx', name)):
                        raise ValueError('备份包含不允许的文件或路径')
                    if (item.flag_bits & 1 or stat.S_IFMT(mode) not in (0, stat.S_IFREG)
                            or item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                        raise ValueError('备份不能包含链接、加密文件或特殊压缩格式')
                    if name in ('original-file.sha256', 'word_templates/registry.json') and item.file_size > 1024 * 1024:
                        raise ValueError('备份元数据过大')
                    target = directory / name
                    target.parent.mkdir(exist_ok=True)
                    with archive.open(item) as source, target.open('wb') as output:
                        total = 0
                        while True:
                            block = source.read(min(1024 * 1024, item.file_size - total + 1))
                            if not block: break
                            total += len(block)
                            if total > item.file_size: raise ValueError('备份文件大小无效')
                            output.write(block)
            checksum = (directory / 'original-file.sha256').read_text().strip()
            if not re.fullmatch(r'[a-fA-F0-9]{64}\s+\*?culture\.sqlite3', checksum):
                raise ValueError('备份 SHA-256 校验文件格式无效')
            digest = hashlib.sha256((directory / 'culture.sqlite3').read_bytes()).hexdigest()
            if digest != checksum.split()[0].lower():
                raise ValueError('备份数据库 SHA-256 校验不一致，文件可能已损坏')
            summary, maximum = _validate_database(directory)
            summary['templates'] = _validate_templates(directory)
            with self.store.lock, wt._registry_lock:
                if self.store._import_unavailable:
                    raise ImportUnavailableError('导入恢复尚未完成，已暂停读写')
                self._clear()
                revision = self.store.revision()
                token = secrets.token_urlsafe(32)
                self.pending[token] = {'temporary': temporary, 'directory': directory, 'revision': revision,
                                       'maximum': maximum, 'expires': time.monotonic() + TTL,
                                       'generation': self.store._import_generation,
                                       'templates': _template_fingerprint(self.store.directory)}
                return {'import_id': token, 'current_revision': revision, 'summary': summary, 'expires_in': TTL}
        except ImportUnavailableError:
            temporary.cleanup()
            raise
        except Exception as exc:
            temporary.cleanup()
            if isinstance(exc, ValueError): raise
            raise ValueError('完整备份校验失败：文件损坏、格式不兼容或记录不完整') from exc

    def commit(self, import_id, revision, confirm_replace):
        import word_templates as wt
        from store import Conflict, encode
        with self.store.lock, wt._registry_lock:
            if confirm_replace is not True:
                raise ValueError('请先明确确认替换当前全部记录和个人 Word 模板')
            if not isinstance(import_id, str) or import_id not in self.pending:
                raise ValueError('导入预览已失效，请重新选择备份；若已提交，请先刷新核对当前记录')
            item = self.pending[import_id]
            if time.monotonic() > item['expires']:
                self._clear()
                raise ValueError('导入预览已过期，请重新选择备份')
            current = self.store.revision()
            if (type(revision) is not int or revision != item['revision'] or revision != current
                    or item['generation'] != self.store._import_generation
                    or item['templates'] != _template_fingerprint(self.store.directory)):
                self._clear()
                raise Conflict('当前记录已变化，请重新预览备份后确认导入')
            journal = self.store.directory / JOURNAL
            try:
                backup = self.store.backup()  # Custom backup failures abort before replacement.
                for file in (backup, backup.with_suffix('.sha256'), backup.with_suffix('.templates.zip')):
                    _sync(file)
                _sync_dir(backup.parent)
                if journal.exists():
                    if (journal / 'ready').exists():
                        raise ValueError('尚有未完成的恢复，请重启工作台')
                    shutil.rmtree(journal)
                journal.mkdir(mode=0o700)
                _copy_file(backup, journal / 'culture.sqlite3')
                templates = journal / 'word_templates'
                templates.mkdir()
                # Copy live directory, not the permissively loaded backup registry.
                live = self.store.directory / 'word_templates'
                if live.exists():
                    shutil.rmtree(templates)
                    shutil.copytree(live, templates, symlinks=False)
                for file in templates.rglob('*'):
                    if file.is_file(): _sync(file)
                _sync_dir(templates)
                marker = journal / 'ready'
                marker.write_text('rollback-v1\n')
                _sync(marker)
                _sync_dir(journal)
                _sync_dir(self.store.directory)
                staged_db = item['directory'] / 'culture.sqlite3'
                with closing(sqlite3.connect(staged_db)) as conn:
                    state = _state(conn.execute('SELECT body FROM current_state WHERE id=1').fetchone()[0])
                    state['revision'] = max(current, item['maximum']) + 1
                    conn.execute('UPDATE current_state SET body=? WHERE id=1', (encode(state),))
                    conn.commit()
                staged_attachments = item['directory'] / 'lab-attachments'
                if staged_attachments.is_dir():
                    from lab_attachments import _folder, _key, _store_bytes
                    with _folder(self.store.directory, create=True) as dst_fd:
                        for img_file in sorted(staged_attachments.iterdir()):
                            if img_file.is_file() and not img_file.is_symlink():
                                digest = _key(img_file.name)
                                _store_bytes(dst_fd, digest, img_file.read_bytes())
                _copy_file(staged_db, self.store.db)
                _replace_templates(item['directory'] / 'word_templates', self.store.directory)
                self.store._import_generation += 1
                self.store.reset_caches()
                # Hold the import lock until the rollback journal has been cleared.
                state = self.store.state(wait=False)
                marker.unlink()
                _sync_dir(journal)
                result = {'imported': True, 'state': state, 'recovery_backup': backup.name, 'last_backup': backup.name}
            except Exception as exc:
                try:
                    recover_pending_import(self.store.directory)
                except Exception:
                    self.store._import_unavailable = True
                    raise
                self.store.reset_caches()
                raise ValueError('导入未完成，当前记录已保留或恢复；请检查备份目录和磁盘空间后重新预览') from exc
            finally:
                self._clear()
            return result
