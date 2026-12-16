"""Localhost-only /api/v1 Agent API, runtime.json discovery, and MCP config helpers."""
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
import re
import sys
import tempfile

from cell_count import count_summary
from cryo_storage import (
    SAMPLE_CATEGORY_LABELS,
    batch_placed_slots,
    batch_remaining,
    batch_unplaced,
    box_location_label,
    contamination_risk_map,
    cross_category_related_batches,
    ensure_cryo_storage,
    evaluate_minus80_viability,
    stock_group_remaining_map as _group_remaining_map,
    _norm_resistance,
    _norm_treatments,
)
from group_units import assay_contents_label, member_active
from lab_records import load_schema
from medium import medium_summary
from platform_config import TZ, default_data_dir
from store import Conflict, current_time, day_number
import batch_desk

BATCH_CONTEXT_LIMIT = 30
from update_check import read_app_version
from word_export import edition_meta, make_word
import word_templates

RUNTIME_FILENAME = 'runtime.json'
DEVICE_KIND_LABELS = {
    'ln2': '液氮罐',
    'minus80': '-80°C 冰箱',
    'minus20': '-20°C 冰箱',
    'fridge4': '4°C 冰箱',
    'custom': '自定义设备',
}


def runtime_file_path(data_dir):
    return Path(data_dir).resolve() / RUNTIME_FILENAME


def _pid_alive(pid):
    if type(pid) is not int or pid <= 0:
        return False
    if os.name == 'nt':
        try:
            import ctypes
            from ctypes import wintypes
            kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
            kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            kernel32.OpenProcess.restype = wintypes.HANDLE
            kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
            kernel32.GetExitCodeProcess.restype = wintypes.BOOL
            kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            kernel32.CloseHandle.restype = wintypes.BOOL
            handle = kernel32.OpenProcess(0x1000, False, pid)
            if not handle:
                return False
            try:
                code = wintypes.DWORD()
                ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
                return bool(ok and code.value == 259)
            finally:
                kernel32.CloseHandle(handle)
        except (OSError, AttributeError):
            return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def write_runtime_info(data_dir, *, port, token, app_version=None):
    """Atomically write runtime.json (0600) for MCP / Tauri loopback discovery."""
    target = runtime_file_path(data_dir)
    target.parent.mkdir(parents=True, exist_ok=True)
    info = {
        'schema_version': 1,
        'pid': os.getpid(),
        'port': int(port),
        'url': f'http://127.0.0.1:{int(port)}',
        'app_version': app_version or read_app_version(),
        'data_dir': str(Path(data_dir).resolve()),
        'started_at': current_time().isoformat(timespec='seconds'),
        'token': token,
    }
    fd, temp_name = tempfile.mkstemp(prefix='.runtime-', suffix='.tmp', dir=target.parent)
    tmp = Path(temp_name)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(info, stream, ensure_ascii=False, indent=2)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)
    return info


def remove_runtime_info(data_dir, *, expected_pid=None):
    """Remove runtime.json on clean shutdown if owned by this process."""
    target = runtime_file_path(data_dir)
    if not target.is_file():
        return
    try:
        raw = json.loads(target.read_text(encoding='utf-8'))
        owner = os.getpid() if expected_pid is None else expected_pid
        if not isinstance(raw, dict) or type(raw.get('pid')) is not int or raw['pid'] != owner:
            return
    except (OSError, ValueError):
        return
    try:
        target.unlink(missing_ok=True)
    except OSError:
        pass


def candidate_data_dirs(explicit_data_dir=None):
    """Return ordered candidate data directories where Lab Note may write runtime.json."""
    out = []
    seen = set()

    def add(p):
        if not p:
            return
        try:
            resolved = Path(p).expanduser().resolve()
        except OSError:
            return
        key = str(resolved)
        if key not in seen:
            seen.add(key)
            out.append(resolved)

    selected = explicit_data_dir or os.environ.get('LAB_NOTE_DATA_DIR')
    if selected:
        add(selected)
        return out
    add(default_data_dir())
    add(Path(__file__).resolve().parent / 'data')
    home = Path.home()
    if sys.platform == 'darwin':
        add(home / 'Library' / 'Application Support' / 'Culture Notes Share')
        add(home / 'Library' / 'Application Support' / 'Lab Note')
    elif os.name == 'nt':
        local_app = os.environ.get('LOCALAPPDATA')
        if local_app:
            add(Path(local_app) / 'Lab Note')
    else:
        add(home / '.local' / 'share' / 'Lab Note')
    return out


def validate_loopback_url(url):
    """Only the canonical numeric IPv4 loopback authority is accepted."""
    if not isinstance(url, str):
        raise ValueError('Lab Note URL 必须为 http://127.0.0.1:<port>')
    match = re.fullmatch(r'http://127\.0\.0\.1:([0-9]{1,5})/?', url)
    if not match or not 1 <= int(match.group(1)) <= 65535:
        raise ValueError('Lab Note URL 必须为 http://127.0.0.1:<port>')
    return f'http://127.0.0.1:{int(match.group(1))}'


def discover_runtime(data_dir=None):
    """Find a live Lab Note local server via runtime.json."""
    for d in candidate_data_dirs(data_dir):
        rf = d / RUNTIME_FILENAME
        if not rf.is_file():
            continue
        try:
            info = json.loads(rf.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            continue
        if not isinstance(info, dict):
            continue
        try:
            url = validate_loopback_url(info.get('url'))
            port = info.get('port')
            if type(port) is not int or url != f'http://127.0.0.1:{port}':
                continue
            if not isinstance(info.get('data_dir'), str) or Path(info['data_dir']).resolve() != d:
                continue
            if not isinstance(info.get('token'), str) or not info['token']:
                continue
            if _pid_alive(info.get('pid')):
                return {**info, 'url': url}
        except (ValueError, OSError):
            continue
    return None


def build_workbuddy_mcp_config(app_root, data_dir=None, *, python_executable=None):
    """Generate copy-ready MCP config JSON for WorkBuddy / Claude / Cursor / Codex."""
    root = Path(app_root).resolve()
    mcp_script = root / 'mcp' / 'lab_note_mcp.py'
    py = python_executable or sys.executable or 'python3'
    env = {}
    if data_dir:
        env['LAB_NOTE_DATA_DIR'] = str(Path(data_dir).resolve())
    entry = {
        'command': str(py),
        'args': [str(mcp_script)],
    }
    if env:
        entry['env'] = env
    config = {'mcpServers': {'lab-note': entry}}
    return {
        'config': config,
        'json': json.dumps(config, ensure_ascii=False, indent=2),
        'mcp_script': str(mcp_script),
        'skill_path': str(root / 'integrations' / 'workbuddy' / 'lab-note-skill' / 'SKILL.md'),
        'runtime_file': str(runtime_file_path(data_dir)) if data_dir else '',
    }


def _container_summary(c, today_iso):
    wells_out = []
    cells = []
    days = []
    assay_kinds = set()
    for wkey, w in (c.get('wells') or {}).items():
        if w.get('cell') and (c.get('status') != 'active' or member_active(w)):
            cells.append(w['cell'])
            d = day_number(w.get('day0', ''), today_iso) if w.get('day0') else None
            if d is not None:
                days.append(f'Day {d}')
            wells_out.append({
                'well': wkey,
                'cell': w['cell'],
                'kind': w.get('kind', ''),
                'day': d,
                'day0': w.get('day0', ''),
                'treatment': w.get('treatment', ''),
                'concentration': w.get('concentration', ''),
                'medium': medium_summary(w.get('medium')),
                'cell_count': count_summary(w.get('cell_count')),
                'notes': (w.get('notes') or '')[:160],
            })
        elif w.get('assay_contents'):
            ac = w['assay_contents']
            assay_kinds.add(ac.get('kind', ''))
            wells_out.append({
                'well': wkey,
                'assay_kind': ac.get('kind', ''),
                'summary': assay_contents_label(ac),
                'group': ac.get('group', ''),
            })
    has_active_cells = c.get('status') == 'active' and any(member_active(w) for w in (c.get('wells') or {}).values())
    return {
        'id': c['id'],
        'name': c['name'],
        'type': c['type'],
        'location': c.get('location', ''),
        'status': c.get('status', 'active'),
        'checked_today': bool(has_active_cells and c.get('checked_date') == today_iso),
        'needs_daily_check': bool(has_active_cells),
        'cells': sorted(set(cells)),
        'days': sorted(set(days)),
        'assay_kinds': sorted(k for k in assay_kinds if k),
        'occupied_units': len(wells_out),
        'total_units': len(c.get('wells') or {}),
        'wells': wells_out[:48],
    }


def _linked_experiments_factual(state, lot):
    explicit_ids = {r.get('id') for r in (lot.get('experiment_refs') or []) if isinstance(r, dict) and r.get('id')}
    lineage_wells = {(s.get('id'), s.get('well')) for s in (lot.get('sources') or []) if s.get('id') and s.get('well')}
    for w in state.get('frozen_withdrawals', []):
        if w.get('lot_id') == lot.get('id'):
            dest = w.get('destination')
            if isinstance(dest, dict) and dest.get('container_id') and dest.get('well'):
                lineage_wells.add((dest['container_id'], dest['well']))
    if not explicit_ids and not lineage_wells:
        return []
    out = []
    for rec in state.get('lab_records', []):
        rid = rec.get('id')
        if not rid or (rec.get('type') == 'drug' and rid not in explicit_ids):
            continue
        reason = ''
        if rid in explicit_ids:
            reason = '同次登记实验'
        else:
            rec_sources = {(s.get('container_id'), s.get('well')) for s in (rec.get('cell_sources') or []) if isinstance(s, dict)}
            if lineage_wells & rec_sources:
                reason = '同培养单元实验'
        if reason:
            out.append({'id': rid, 'title': rec.get('title') or rid, 'type': rec.get('type') or '',
                        'record_date': rec.get('record_date') or '', 'reason': reason})
    return out


def _lot_summary(state, lot, *, risks, m80_alerts, group_rem, storage, include_cross=False):
    rem = batch_remaining(state, lot)
    placed = batch_placed_slots(state, lot['id'])
    slots_out = [
        {
            'box_id': box['id'],
            'location': box_location_label(storage, box),
            'slot': slot_key,
            'vial_label': entry.get('vial_label', ''),
        }
        for box, slot_key, entry in placed
    ]
    cat = lot.get('sample_category') or 'cell'
    g_rem = group_rem.get(lot['id'], rem)
    risk = risks.get(lot['id'], {'level': 'none', 'hits': 0, 'events': []})
    m80 = m80_alerts.get(lot['id'])
    out = {
        'id': lot['id'],
        'name': lot.get('name', ''),
        'sample_category': cat,
        'category_label': SAMPLE_CATEGORY_LABELS.get(cat, cat),
        'specimen_type': lot.get('specimen_type', ''),
        'cell_kind': lot.get('cell_kind', ''),
        'special_treatments': list(lot.get('special_treatments') or []),
        'resistance_tags': list(lot.get('resistance_tags') or []),
        'subclone': lot.get('subclone', ''),
        'passage': lot.get('passage', ''),
        'donor': lot.get('donor', ''),
        'source_subject': lot.get('source_subject', ''),
        'disease_model': lot.get('disease_model', ''),
        'sample_meta': dict(lot.get('sample_meta') or {}),
        'at': lot.get('at', ''),
        'vials_total': lot.get('vials', 0),
        'vials_remaining': rem,
        'group_remaining': g_rem,
        'is_low_stock': 0 < g_rem <= 2,
        'storage_stage': lot.get('storage_stage', 'stored'),
        'unplaced_vials': batch_unplaced(state, lot),
        'slots': slots_out,
        'suggested_vessel': lot.get('suggested_vessel', ''),
        'notes': (lot.get('notes') or '')[:240],
        'contamination_risk': {'level': risk['level'], 'hits': risk['hits']},
        'minus80_alert': m80,
    }
    if include_cross:
        cross = cross_category_related_batches(state, lot['id'])
        out['cross_category_related'] = {
            k: [{'id': x['batch']['id'], 'name': x['batch']['name'], 'category': x['category'], 'remaining': x['remaining']}
                for x in items[:6]]
            for k, items in cross.items() if items
        }
        out['linked_experiments'] = _linked_experiments_factual(state, lot)[:6]
    return out


def v1_health(store):
    state = store.state(wait=False)
    today_iso = current_time().date().isoformat()
    storage = ensure_cryo_storage(state)
    active = [c for c in state.get('containers', []) if c.get('status') == 'active']
    need_check = [c for c in active if any(member_active(w) for w in (c.get('wells') or {}).values())]
    pending = [c for c in need_check if c.get('checked_date') != today_iso]
    m80 = evaluate_minus80_viability(state, today_iso)
    return {
        'ok': True,
        'app_version': read_app_version(),
        'pid': os.getpid(),
        'data_dir': str(Path(store.directory).resolve()),
        'backup_dir': str(store.backup_dir()),
        'install_dir': str(Path(__file__).resolve().parent.parent),
        'revision': state['revision'],
        'today': today_iso,
        'counts': {
            'active_containers': len(active),
            'pending_daily_checks': len(pending),
            'checked_today': len(need_check) - len(pending),
            'frozen_batches': len(state.get('frozen_batches', [])),
            'cryo_boxes': len(storage['boxes']),
            'lab_records': len(state.get('lab_records', [])),
            'minus80_alerts': len(m80),
        },
    }


def v1_today(store):
    state = store.state(wait=False)
    today_iso = current_time().date().isoformat()
    active = [c for c in state.get('containers', []) if c.get('status') == 'active']
    pending, checked, layout_only = [], [], []
    for c in active:
        summary = _container_summary(c, today_iso)
        if not summary['needs_daily_check']:
            layout_only.append(summary)
        elif summary['checked_today']:
            checked.append(summary)
        else:
            pending.append(summary)
    activities = store.activities(day=today_iso, max_revision=state['revision'], state=state, limit=20, wait=False)
    open_records = [
        {'id': r['id'], 'title': r.get('title', ''), 'type': r.get('type', ''), 'variant': r.get('variant', ''),
         'status': r.get('status', ''), 'record_date': r.get('record_date', '')}
        for r in state.get('lab_records', [])
        if r.get('type') != 'drug' and r.get('status') not in ('completed', 'cancelled')
    ]
    open_records.sort(key=lambda x: x['record_date'], reverse=True)
    m80 = evaluate_minus80_viability(state, today_iso)
    risks = contamination_risk_map(state)
    risk_count = sum(1 for v in risks.values() if v['level'] != 'none')
    g_rem = _group_remaining_map(state)
    low_count = sum(1 for b in state.get('frozen_batches', []) if batch_remaining(state, b) > 0 and 0 < g_rem.get(b['id'], 0) <= 2)
    return {
        'today': today_iso,
        'revision': state['revision'],
        'pending_checks': pending,
        'checked_today': checked,
        'assay_plates': layout_only,
        'today_activities': [
            {'occurred_at': a.get('occurred_at', ''), 'title': a.get('title', ''),
             'containers': [x.get('name', '') for x in (a.get('containers') or [])],
             'summary': a.get('summary', '')}
            for a in activities if not a.get('undone')
        ],
        'open_experiments': open_records[:12],
        'cryo_alerts': {
            'minus80_overdue': len(m80),
            'contamination_flagged': risk_count,
            'low_stock_batches': low_count,
        },
    }


def v1_containers(store, *, status='active', query='', limit=50):
    state = store.state(wait=False)
    today_iso = current_time().date().isoformat()
    q = (query or '').strip().casefold()
    limit = max(1, min(int(limit or 50), 200))
    items = []
    for c in state.get('containers', []):
        if status and status != 'all' and c.get('status') != status:
            continue
        summary = _container_summary(c, today_iso)
        if q:
            hay = ' '.join([
                summary['id'], summary['name'], summary['type'], summary['location'],
                *summary['cells'],
                *[w.get('treatment', '') for w in summary['wells']],
            ]).casefold()
            if q not in hay:
                continue
        items.append(summary)
        if len(items) >= limit:
            break
    return {'revision': state['revision'], 'total': len(items), 'containers': items}


def v1_cryo_summary(store):
    state = store.state(wait=False)
    today_iso = current_time().date().isoformat()
    storage = ensure_cryo_storage(state)
    risks = contamination_risk_map(state)
    m80 = evaluate_minus80_viability(state, today_iso)
    g_rem = _group_remaining_map(state)

    dev_map = {d['id']: d for d in storage['devices']}
    rack_map = {r['id']: r for r in storage['racks']}
    boxes_out = []
    for box in storage['boxes']:
        total_slots = int(box.get('rows', 0)) * int(box.get('cols', 0))
        occ = len(box.get('slots') or {})
        dev = dev_map.get(box.get('device_id'))
        rack = rack_map.get(box.get('rack_id')) if box.get('rack_id') else None
        boxes_out.append({
            'id': box['id'],
            'label': box_location_label(storage, box),
            'device_kind': (dev or {}).get('kind', ''),
            'device_name': (dev or {}).get('name', ''),
            'rack_name': (rack or {}).get('name', ''),
            'box_name': box.get('name', ''),
            'rows': box.get('rows', 0),
            'cols': box.get('cols', 0),
            'numbering': box.get('numbering', 'alpha'),
            'occupied_slots': occ,
            'total_slots': total_slots,
        })

    by_cat = {}
    gradient_batches = []
    low_stock = []
    m80_list = []
    risk_list = []
    for lot in state.get('frozen_batches', []):
        rem = batch_remaining(state, lot)
        if rem <= 0:
            continue
        cat = lot.get('sample_category') or 'cell'
        by_cat[cat] = by_cat.get(cat, 0) + rem
        if lot.get('storage_stage') == 'gradient' and batch_unplaced(state, lot) > 0:
            gradient_batches.append({'id': lot['id'], 'name': lot['name'], 'unplaced': batch_unplaced(state, lot), 'at': lot.get('at', '')})
        if 0 < g_rem.get(lot['id'], 0) <= 2:
            low_stock.append({'id': lot['id'], 'name': lot['name'], 'remaining': rem, 'group_remaining': g_rem[lot['id']], 'location': lot.get('location', '')})
        if lot['id'] in m80:
            m80_list.append({'id': lot['id'], 'name': lot['name'], 'location': lot.get('location', ''), **m80[lot['id']]})
        if risks.get(lot['id'], {}).get('level', 'none') != 'none':
            risk_list.append({'id': lot['id'], 'name': lot['name'], 'level': risks[lot['id']]['level'], 'hits': risks[lot['id']]['hits'], 'location': lot.get('location', '')})

    return {
        'revision': state['revision'],
        'devices': [{'id': d['id'], 'name': d['name'], 'kind': d['kind'], 'kind_label': DEVICE_KIND_LABELS.get(d['kind'], d['kind'])} for d in storage['devices']],
        'boxes': boxes_out,
        'remaining_vials_by_category': by_cat,
        'gradient_box': {'batches': gradient_batches, 'total_vials': sum(x['unplaced'] for x in gradient_batches)},
        'low_stock': low_stock[:30],
        'minus80_alerts': m80_list[:30],
        'contamination_alerts': risk_list[:30],
    }


def v1_cryo_search(store, *, query='', category='', cell='', treatment='', resistance='',
                   low_stock=False, m80_alert=False, risk_only=False, include_empty=False, limit=50):
    state = store.state(wait=False)
    today_iso = current_time().date().isoformat()
    storage = ensure_cryo_storage(state)
    risks = contamination_risk_map(state)
    m80 = evaluate_minus80_viability(state, today_iso)
    g_rem = _group_remaining_map(state)

    q = (query or '').strip().casefold()
    cat_f = (category or '').strip().casefold()
    cell_f = (cell or '').strip().casefold()
    tx_f = (treatment or '').strip().casefold()
    res_f = (resistance or '').strip().casefold()
    limit = max(1, min(int(limit or 50), 200))

    hits = []
    for lot in state.get('frozen_batches', []):
        rem = batch_remaining(state, lot)
        if not include_empty and rem <= 0:
            continue
        cat = (lot.get('sample_category') or 'cell').casefold()
        if cat_f and cat_f != 'all' and cat != cat_f:
            continue
        if cell_f and (lot.get('name') or '').strip().casefold() != cell_f:
            continue
        if tx_f:
            txs = _norm_treatments(lot)
            if not any(tx_f in t for t in txs):
                continue
        if res_f:
            ress = _norm_resistance(lot)
            if not any(res_f in r for r in ress):
                continue
        if low_stock and not (0 < g_rem.get(lot['id'], 0) <= 2):
            continue
        if m80_alert and lot['id'] not in m80:
            continue
        if risk_only and risks.get(lot['id'], {}).get('level', 'none') == 'none':
            continue
        if q:
            placed_text = ' '.join(
                f'{box_location_label(storage, b)} {sk} {e.get("vial_label", "")}'
                for b, sk, e in batch_placed_slots(state, lot['id'])
            )
            hay = ' '.join([
                lot.get('id', ''), lot.get('name', ''), lot.get('specimen_type', ''),
                lot.get('cell_kind', ''), lot.get('subclone', ''), lot.get('passage', ''),
                lot.get('donor', ''), lot.get('source_subject', ''), lot.get('disease_model', ''),
                lot.get('location', ''), lot.get('notes', ''), placed_text,
                *(lot.get('special_treatments') or []),
                *(lot.get('resistance_tags') or []),
                *(str(v) for v in (lot.get('sample_meta') or {}).values()),
            ]).casefold()
            if q not in hay:
                continue
        hits.append(_lot_summary(state, lot, risks=risks, m80_alerts=m80, group_rem=g_rem, storage=storage, include_cross=True))
        if len(hits) >= limit:
            break
    return {'revision': state['revision'], 'total': len(hits), 'batches': hits}


def v1_records(store, *, record_type='', status='', query='', limit=20):
    state = store.state(wait=False)
    q = (query or '').strip().casefold()
    limit = max(1, min(int(limit or 20), 100))
    items = []
    for r in state.get('lab_records', []):
        if record_type and record_type != 'all' and r.get('type') != record_type:
            continue
        if status and status != 'all' and r.get('status') != status:
            continue
        if q:
            hay = ' '.join([r.get('id', ''), r.get('title', ''), r.get('type', ''), r.get('notes', ''), r.get('experiment', '')]).casefold()
            if q not in hay:
                continue
        items.append({
            'id': r['id'],
            'title': r.get('title', ''),
            'type': r.get('type', ''),
            'variant': r.get('variant', ''),
            'status': r.get('status', ''),
            'record_date': r.get('record_date', ''),
            'version': r.get('version', 1),
            'updated_at': r.get('updated_at', ''),
            'experiment': r.get('experiment', ''),
            'source_count': len(r.get('cell_sources') or []),
            'word_editions_count': len(r.get('word_editions') or []),
        })
    items.sort(key=lambda x: (x['record_date'], x['updated_at']), reverse=True)
    return {'revision': state['revision'], 'total': len(items[:limit]), 'records': items[:limit]}


def v1_record_detail(store, record_id):
    rec = store.get_lab_record(record_id)
    return {'record': rec, 'templates': word_templates.list_templates(store.directory)}


def _batch_context_ids(payload, key):
    ids = payload.get(key, [])
    if (not isinstance(ids, list) or len(ids) > BATCH_CONTEXT_LIMIT
            or any(not isinstance(item, str) or not 1 <= len(item) <= 128 or item != item.strip() for item in ids)
            or len(set(ids)) != len(ids)):
        raise ValueError(f'{key} 须为不重复的完整编号列表')
    return ids


def v1_action_batch_context(store, payload):
    """Return the selection fields for explicitly identified containers and records."""
    if set(payload) - {'container_ids', 'record_ids'}:
        raise ValueError('批量上下文仅接受 container_ids 和 record_ids')
    container_ids = _batch_context_ids(payload, 'container_ids')
    record_ids = _batch_context_ids(payload, 'record_ids')
    if not 1 <= len(container_ids) + len(record_ids) <= BATCH_CONTEXT_LIMIT:
        raise ValueError(f'每次请查询 1–{BATCH_CONTEXT_LIMIT} 个完整编号')
    state = store.prepare_command().state
    wanted_containers = set(container_ids)
    wanted_records = set(record_ids)
    today = current_time().date().isoformat()
    containers = {}
    for container in state.get('containers', []):
        cid = container['id']
        if cid not in wanted_containers:
            continue
        wells = container.get('wells', {})
        active = container.get('status') == 'active'
        active_well_ids = [key for key, well in wells.items() if active and member_active(well)]
        containers[cid] = {
            'id': cid,
            'name': container['name'],
            'type': container['type'],
            'status': container.get('status', ''),
            'checked_today': bool(active_well_ids and container.get('checked_date') == today),
            'well_ids': list(wells),
            'active_well_ids': active_well_ids,
            'plate_contents_well_ids': [key for key, well in wells.items() if well.get('assay_contents')],
            'well_groups': [
                {'id': group['id'], 'name': group['name'], 'wells': group['wells']}
                for group in container.get('well_groups', [])
            ],
        }
    records = {
        record['id']: {
            **{key: record.get(key, '') for key in ('id', 'title', 'type', 'variant', 'status', 'record_date')},
            'version': record.get('version', 1),
        }
        for record in state.get('lab_records', []) if record['id'] in wanted_records
    }
    return {
        'revision': state['revision'],
        'today': today,
        'containers': [containers[cid] for cid in container_ids if cid in containers],
        'records': [records[rid] for rid in record_ids if rid in records],
        'missing_container_ids': [cid for cid in container_ids if cid not in containers],
        'missing_record_ids': [rid for rid in record_ids if rid not in records],
    }


def _batch_revision(payload):
    revision = payload.get('revision')
    if type(revision) is not int or revision < 0:
        raise ValueError('请提供明确的记录版本 revision')
    return revision


def v1_action_batch_preview(store, payload):
    """Validate a batch through the browser's preview logic and return a compact review."""
    revision = _batch_revision(payload)
    state = store.prepare_command().state
    if state['revision'] != revision:
        raise Conflict('记录已更新，请重新核对', {'current_revision': state['revision']})
    result = batch_desk.preview(state, payload, store._conflict_key)
    changes = []
    for item, change in zip(payload['items'], result['items']):
        description = change['description']
        changes.append({
            'action': change['action'],
            'target_id': item['payload']['id'],
            'wells': item['payload'].get('wells', []),
            'label': change['label'],
            'description': description[:240] + ('…' if len(description) > 240 else ''),
        })
    return {
        'revision': revision,
        'ticket': result['ticket'],
        'summary': result['summary'],
        'container_refs': result['container_refs'],
        'occurred_at': result['occurred_at'],
        'changes': changes,
    }


def v1_action_batch_commit(store, payload):
    """Commit a confirmed preview against exactly the reviewed revision and items."""
    if set(payload) != {'revision', 'items', 'ticket', 'confirmed', 'client_request_id'}:
        raise ValueError('批量保存需要 revision、items、ticket、confirmed 和 client_request_id')
    if payload['confirmed'] is not True:
        raise ValueError('保存前请取得用户明确确认，并传入 confirmed=true')
    revision = _batch_revision(payload)
    ticket, request_id = payload['ticket'], payload['client_request_id']
    if not isinstance(ticket, str) or re.fullmatch('[a-f0-9]{64}', ticket) is None:
        raise ValueError('请使用当前批量预览返回的 ticket')
    if not isinstance(request_id, str) or not 1 <= len(request_id.strip()) <= 128:
        raise ValueError('请提供本批次唯一且可重试的 client_request_id')
    request_id = request_id.strip()
    items = payload['items']
    after = store.mutate('batch_commit', {'items': items, 'ticket': ticket}, revision,
                         client_request_id=request_id, actor_type='agent')
    return {'ok': True, 'action': 'batch_commit', 'revision': after['revision'],
            'client_request_id': request_id, 'item_count': len(items)}


def _resolve_revision(store, payload, *, state=None):
    rev = payload.get('revision')
    if rev is None:
        return store.revision() if state is None else state['revision']
    if type(rev) is not int:
        raise ValueError('revision 须为整数')
    return rev


def v1_action_culture_check(store, payload):
    cid = payload.get('container_id') or payload.get('id')
    if not cid:
        raise ValueError('请提供 container_id')
    mode = (payload.get('mode') or 'check').strip().lower()
    prepared = store.prepare_command()
    state = prepared.state
    rev = _resolve_revision(store, payload, state=state)
    c = next((x for x in state['containers'] if x['id'] == cid), None)
    if not c or c.get('status') != 'active':
        raise ValueError('未找到在培养的目标容器')

    if mode in ('check', 'no_operation', 'experiment'):
        reason = 'experiment' if mode == 'experiment' else (payload.get('reason') or 'no_operation')
        after = store.mutate('check', {'id': cid, 'reason': reason}, rev, prepared=prepared, actor_type='agent')
        return {'ok': True, 'action': 'check', 'container_id': cid, 'revision': after['revision'], 'undo': store.undo_info(wait=False)}

    active_wells = [k for k, w in (c.get('wells') or {}).items() if member_active(w)]
    wells = payload.get('wells') or active_wells
    if not wells:
        raise ValueError('目标容器内没有在培养的细胞单元')
    occurred_at = payload.get('occurred_at') or current_time().replace(tzinfo=None).isoformat(timespec='minutes')
    confirm_checked = bool(payload.get('confirm_checked', True))
    details = payload.get('details', '')

    if mode == 'topup':
        act_payload = {
            'id': cid,
            'wells': wells,
            'kind': 'topup',
            'occurred_at': occurred_at,
            'details': details or ('' if payload.get('volume_value') else '补液'),
            'volume_value': str(payload.get('volume_value', '')),
            'volume_unit': str(payload.get('volume_unit', '')),
            'confirm_checked': confirm_checked,
        }
    elif mode in ('medium_full', 'medium_half', 'medium_change'):
        ex_kind = 'half' if mode == 'medium_half' or payload.get('exchange_kind') == 'half' else 'full'
        act_payload = {
            'id': cid,
            'wells': wells,
            'kind': 'medium_change',
            'exchange_kind': ex_kind,
            'occurred_at': occurred_at,
            'details': details,
            'confirm_checked': confirm_checked,
        }
        if 'medium_patch' in payload:
            act_payload['medium_patch'] = payload['medium_patch']
    else:
        raise ValueError('mode 须为 check、topup、medium_full 或 medium_half')

    after = store.mutate('activity', act_payload, rev, prepared=prepared, actor_type='agent')
    return {'ok': True, 'action': mode, 'container_id': cid, 'wells': wells, 'revision': after['revision'], 'undo': store.undo_info(wait=False)}


def v1_action_cryo_store(store, payload):
    rev = _resolve_revision(store, payload)
    clean = dict(payload)
    clean.pop('revision', None)
    if not clean.get('at'):
        clean['at'] = current_time().replace(tzinfo=None).isoformat(timespec='minutes')
    after = store.mutate('cryo_stock_create', clean, rev, actor_type='agent')
    lot = after['frozen_batches'][-1]
    return {
        'ok': True,
        'batch_id': lot['id'],
        'name': lot['name'],
        'sample_category': lot.get('sample_category', 'cell'),
        'special_treatments': lot.get('special_treatments', []),
        'resistance_tags': lot.get('resistance_tags', []),
        'location': lot.get('location', ''),
        'revision': after['revision'],
        'undo': store.undo_info(wait=False),
    }


def v1_action_cryo_withdraw(store, payload):
    lot_id = payload.get('lot_id')
    if not lot_id:
        raise ValueError('请提供 lot_id')
    prepared = store.prepare_command()
    state = prepared.state
    rev = _resolve_revision(store, payload, state=state)
    lot = next((b for b in state.get('frozen_batches', []) if b['id'] == lot_id), None)
    if not lot:
        raise ValueError('未找到指定的冻存批次')
    risk = contamination_risk_map(state).get(lot_id, {'level': 'none', 'hits': 0, 'events': []})
    if risk['level'] == 'red' and payload.get('ack_risk') is not True:
        raise ValueError(
            f'该批次处于污染高危红标状态（关联 {risk["hits"]} 次污染），AI 不能自动放行；'
            '请先向用户完整播报污染风险，获明确同意后再传 ack_risk=true 执行。'
        )
    clean = dict(payload)
    clean.pop('revision', None)
    clean.pop('ack_risk', None)
    if not clean.get('at'):
        clean['at'] = current_time().replace(tzinfo=None).isoformat(timespec='minutes')
    clean.setdefault('mode', 'take')
    after = store.mutate('cryo_withdraw_vials', clean, rev, prepared=prepared, actor_type='agent')
    w = after['frozen_withdrawals'][-1]
    return {
        'ok': True,
        'withdrawal_id': w['id'],
        'lot_id': lot_id,
        'mode': clean['mode'],
        'vials': w['vials'],
        'contamination_warning': risk if risk['level'] != 'none' else None,
        'revision': after['revision'],
        'undo': store.undo_info(wait=False),
    }


def v1_action_record_save(store, payload):
    rev = _resolve_revision(store, payload)
    clean = dict(payload)
    clean.pop('revision', None)
    clean.setdefault('status', 'draft')
    clean.setdefault('record_date', current_time().date().isoformat())
    after = store.mutate('lab_record_save', clean, rev, actor_type='agent')
    saved = (next((r for r in after['lab_records'] if r['id'] == clean.get('id')), None)
             if clean.get('id') else after['lab_records'][-1])
    return {
        'ok': True,
        'record_id': saved['id'],
        'title': saved.get('title', ''),
        'type': saved.get('type', ''),
        'variant': saved.get('variant', ''),
        'status': saved.get('status', ''),
        'version': saved.get('version', 1),
        'revision': after['revision'],
        'undo': store.undo_info(wait=False),
    }


def v1_action_record_export_word(store, payload):
    rec_id = payload.get('record_id')
    if not rec_id:
        raise ValueError('请提供 record_id')
    prepared = store.prepare_command()
    rec = store.get_lab_record(rec_id, state=prepared.state)
    record_edition = payload.get('record_edition', True)
    rev = _resolve_revision(store, payload, state=prepared.state) if record_edition else None
    tpl = word_templates.resolve_active_template(store.directory, payload.get('template_id'))
    blob = make_word(rec, load_schema(), payload.get('format'), template=tpl)
    ed = edition_meta(rec, blob)
    exports_dir = Path(store.directory).resolve() / 'exports'
    exports_dir.mkdir(parents=True, exist_ok=True)
    safe_title = re.sub(r'[\\/:*?"<>|\s]+', '_', (rec.get('title') or rec['id']).strip()).strip('_')[:60] or rec['id']
    stamp = current_time().strftime('%Y%m%d-%H%M%S')
    out_file = exports_dir / f'{rec["id"]}_{safe_title}_{stamp}.docx'
    with NamedTemporaryFile(dir=exports_dir, delete=False) as staging:
        staged_path = Path(staging.name)
        try:
            staging.write(blob)
            staging.close()
            if record_edition:
                store.mutate('word_issue', {'edition': ed}, rev, prepared=prepared, actor_type='agent')
            staged_path.replace(out_file)
        finally:
            staged_path.unlink(missing_ok=True)
    return {
        'ok': True,
        'record_id': rec['id'],
        'template_id': tpl['id'],
        'template_name': tpl['name'],
        'file_path': str(out_file),
        'size_bytes': len(blob),
        'edition': ed,
    }


def v1_action_undo(store, payload):
    from store import HistoryPreparing
    if not store.pulse(desktop=False)['history_ready']:
        raise HistoryPreparing()
    info = store.undo_info(wait=False)
    if not info or not info.get('event_id'):
        raise ValueError('当前没有可撤销的操作')
    rev = _resolve_revision(store, payload)
    after = store.mutate('undo', {'target_event_id': info['event_id']}, rev, actor_type='agent')
    return {
        'ok': True,
        'undone_event_id': info['event_id'],
        'undone_action': info.get('action', ''),
        'revision': after['revision'],
    }
