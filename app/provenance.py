"""Explicit cell identity, source batches and destination links."""

from datetime import date
from uuid import uuid4

from medium import text


_IDENTITY_LABELS = {
    'unknown': '未标注',
    'wt': '明确 WT',
    'derivative': '衍生株 / 亚克隆',
    'not_applicable': '不适用',
}
_DESTINATION_LABELS = {
    'culture': '培养',
    'cryo': '冻存',
    'handover': '外部交接',
    'other': '其他去向',
}
_WELL_FIELDS = (
    'cell', 'kind', 'batch', 'day0', 'introduced_at', 'lineage_id', 'placement_id',
    'maintenance_id', 'pool_id', 'collection_id', 'lineage_correction_id',
)


def _required(value, label, limit=160):
    result = text(value, label, limit)
    if not result:
        raise ValueError(f'请填写{label}')
    return result


def _new_id(prefix):
    return prefix + '-' + uuid4().hex[:16].upper()


def _optional_date(value, label):
    result = text(value, label, 10)
    if result:
        try:
            if date.fromisoformat(result).isoformat() != result:
                raise ValueError
        except ValueError:
            raise ValueError(f'{label}须为有效日期，格式为 YYYY-MM-DD') from None
    return result


def _record(items, record_id, label):
    result = next((item for item in items if item['id'] == record_id), None)
    if result is None:
        raise ValueError(f'{label}不存在或已变化，请重新打开')
    return result


def _well_mark(well):
    return [[part.get(field) or '' for field in _WELL_FIELDS]
            for part in (well.get('components') or [well])]


def _culture_link(spec, containers):
    cid = _required(spec.get('container_id', ''), '培养容器编号')
    key = _required(spec.get('well', ''), '培养单元', 40)
    container = containers.get(cid)
    well = container.get('wells', {}).get(key) if container else None
    if not well or not well.get('cell'):
        raise ValueError(f'培养单元 {cid} / {key} 没有可关联的细胞记录')
    return {
        'container_id': cid,
        'well': key,
        'label': container.get('name') or cid,
        'sample': well['cell'],
        'well_mark': _well_mark(well),
    }


def _cryo_link(spec, lots):
    lid = _required(spec.get('lot_id', ''), '冻存批次编号')
    lot = lots.get(lid)
    if not lot:
        raise ValueError(f'冻存批次 {lid} 不存在或已变化')
    return {'lot_id': lid, 'label': lot.get('name') or lid,
            'sample_date': (lot.get('at') or '')[:10]}


def _external_link(spec):
    return {
        'label': _required(spec.get('label', ''), '接收方或去向', 240),
        'at': _optional_date(spec.get('at', ''), '去向日期'),
        'amount': text(spec.get('amount', ''), '记录数量', 80),
        'reference': text(spec.get('reference', ''), '关联凭据', 400),
    }


def _link_key(link):
    kind = link['kind']
    if kind == 'culture':
        return kind, link['container_id'], link['well'], tuple(map(tuple, link['well_mark']))
    if kind == 'cryo':
        return kind, link['lot_id']
    return kind, *(link[field].casefold() for field in ('label', 'at', 'amount', 'reference', 'notes'))


def _add_links(state, old, specs, now):
    if not isinstance(specs, list) or not specs or len(specs) > 300 or len(old) + len(specs) > 300:
        raise ValueError('每个来源批次最多关联 300 条去向，请选择至少一项')
    containers = {c['id']: c for c in state.get('containers', [])}
    lots = {lot['id']: lot for lot in state.get('frozen_batches', [])}
    seen, added = {_link_key(link) for link in old}, []
    for spec in specs:
        if not isinstance(spec, dict):
            raise ValueError('来源去向须为有效项目')
        kind = text(spec.get('kind', ''), '去向类型', 40)
        if kind == 'culture':
            fields = _culture_link(spec, containers)
        elif kind == 'cryo':
            fields = _cryo_link(spec, lots)
        elif kind in ('handover', 'other'):
            fields = _external_link(spec)
        else:
            raise ValueError('请选择有效的去向类型')
        link = {**fields, 'kind': kind, 'id': _new_id('PVL'), 'recorded_at': now,
                'notes': text(spec.get('notes', ''), '去向备注', 600)}
        key = _link_key(link)
        if key in seen:
            raise ValueError('这个来源批次已关联相同的去向，请重新核对')
        seen.add(key)
        added.append(link)
    return added


def _save_identity(identities, payload, now):
    record_id = text(payload.get('identity_id', ''), '身份编号', 80)
    old = _record(identities, record_id, '细胞身份') if record_id else None
    name = _required(payload.get('name', ''), '身份名称')
    status = text(payload.get('status', ''), '身份标注', 40)
    if status not in _IDENTITY_LABELS:
        raise ValueError('请选择身份标注')
    fields = {
        'name': name,
        'status': status,
        'cell_line': text(payload.get('cell_line', ''), '亲本 / 细胞系', 160),
        'details': text(payload.get('details', ''), '身份说明', 600),
        'reference': text(payload.get('reference', ''), '关联凭据', 400),
    }
    if any(item['id'] != record_id and item['name'].casefold() == name.casefold()
           for item in identities):
        raise ValueError('已有同名身份，请选择已有身份或补充名称区别')
    if old is None:
        old = {'id': _new_id('CID'), 'created_at': now}
        identities.append(old)
    old.update(fields, updated_at=now)
    return old


def _save_batch(state, identities, batches, payload, now):
    record_id = text(payload.get('batch_id', ''), '来源批次编号', 80)
    old = _record(batches, record_id, '来源批次') if record_id else None
    identity = _record(identities, _required(payload.get('identity_id', ''), '细胞身份'), '细胞身份')
    fields = {
        'identity_id': identity['id'],
        'name': _required(payload.get('name', ''), '来源批次名称'),
        'at': _optional_date(payload.get('at', ''), '来源日期'),
        'origin': text(payload.get('origin', ''), '来源说明', 400),
        'reference': text(payload.get('reference', ''), '关联凭据', 400),
        'notes': text(payload.get('notes', ''), '批次备注', 600),
    }
    if any(item['id'] != record_id and item['identity_id'] == identity['id']
           and item['name'].casefold() == fields['name'].casefold() for item in batches):
        raise ValueError('该身份下已有同名来源批次，请选择已有批次或补充名称区别')
    specs = payload.get('links', [])
    if not isinstance(specs, list):
        raise ValueError('来源去向须为列表')
    added = _add_links(state, old['links'] if old else [], specs, now) if specs else []
    if old is None:
        old = {'id': _new_id('SRC'), 'created_at': now, 'links': []}
        batches.append(old)
    old.update(fields, updated_at=now)
    old['links'].extend(added)
    return old


def apply(state, action, payload, now):
    """Apply a user-entered link inside the store's normal revision transaction."""
    if not isinstance(payload, dict):
        raise ValueError('来源追溯操作格式无效')
    registry = state.get('provenance') or {'identities': [], 'batches': []}
    identities, batches = registry['identities'], registry['batches']
    container_ids = []
    if action == 'provenance_identity_save':
        item = _save_identity(identities, payload, now)
        title = '保存细胞身份'
        summary = item['name'] + ' · ' + _IDENTITY_LABELS[item['status']]
    elif action == 'provenance_batch_save':
        item = _save_batch(state, identities, batches, payload, now)
        title, summary = '保存来源批次', item['name']
        container_ids = [link['container_id'] for link in item['links'] if link['kind'] == 'culture']
    elif action in ('provenance_batch_link', 'provenance_batch_unlink'):
        batch_id = _required(payload.get('batch_id', ''), '来源批次编号')
        item = _record(batches, batch_id, '来源批次')
        if action == 'provenance_batch_link':
            changed = _add_links(state, item['links'], payload.get('links'), now)
            item['links'].extend(changed)
            title = '关联来源批次去向'
        else:
            link_id = _required(payload.get('link_id', ''), '去向编号')
            changed = [_record(item['links'], link_id, '来源去向')]
            item['links'] = [link for link in item['links'] if link['id'] != link_id]
            title = '移除来源批次关联'
        item['updated_at'] = now
        summary = item['name'] + f' · {len(changed)} 条去向'
        container_ids = [link['container_id'] for link in changed if link['kind'] == 'culture']
    else:
        raise ValueError('不支持的来源追溯操作')
    state['provenance'] = registry
    return {'title': title, 'summary': summary, 'record_id': item['id'],
            'container_ids': list(dict.fromkeys(container_ids))}
