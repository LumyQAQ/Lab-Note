"""Transactional receipts linking recovered sorting samples to culture wells."""

from datetime import date
import uuid

from lab_records import _text
from store import Conflict, empty_well, new_culture_container


def _destination_day(payload, record, now):
    value = _text(payload.get('date', record['record_date']), '回铺日期', 10)
    try:
        day = date.fromisoformat(value)
    except ValueError:
        raise ValueError('请选择实际回铺日期') from None
    if day.isoformat() != value or not record['record_date'] <= value <= now[:10]:
        raise ValueError('回铺日期须在分选记录日与今天之间')
    return value


def apply_sorting_destination(state, payload, now, validate_well):
    """Validate and stage all destinations before attaching the receipt and changing wells."""
    record_id = _text(payload.get('record_id', ''), '分选记录编号', 200)
    record = next((r for r in state.get('lab_records', []) if r['id'] == record_id), None)
    if not record or (record['type'], record['variant']) != ('flow', 'sorting'):
        raise ValueError('请选择已保存的流式分选记录')
    version = payload.get('version')
    if type(version) is not int or version != record['version']:
        raise Conflict('分选记录已更新，请重新核对回收样本及去向')
    if record.get('merged_into') or record['status'] == 'cancelled':
        raise ValueError('已取消或已并入其他记录的分选记录不能新增去向')
    row_id = _text(payload.get('row_id', ''), '回收样本编号', 200)
    row = next((r for r in record['tables'].get('samples', []) if r.get('row_id') == row_id), None)
    if not row or not (row.get('sample') or row.get('collection')):
        raise ValueError('请先保存有样品标签或收集管号的分选样本')

    mode = payload.get('mode')
    if mode not in ('link', 'plant'):
        raise ValueError('请选择关联已有回铺或铺入空孔')
    new = 'new_container' in payload
    if new:
        if mode != 'plant' or 'container_id' in payload:
            raise ValueError('新建培养容器只能用于铺入空孔')
        spec = payload['new_container']
        if (not isinstance(spec, dict) or set(spec) - {'name', 'type', 'location', 'quantity'}
                or any(not isinstance(spec.get(field, ''), str) for field in ('name', 'type', 'location'))):
            raise ValueError('新建培养容器字段无效')
        container = new_culture_container(spec, now)
    else:
        cid = _text(payload.get('container_id', ''), '目标培养容器编号', 200)
        container = next((c for c in state['containers'] if c['id'] == cid), None)
        if container is None:
            raise ValueError('找不到目标培养容器')
    if mode == 'plant' and container['status'] != 'active':
        raise ValueError('只能向在培养的容器铺入回收样本')

    day = _destination_day(payload, record, now)
    keys = payload.get('wells')
    wells = container['wells']
    if (not isinstance(keys, list) or not 1 <= len(keys) <= len(wells)
            or any(not isinstance(key, str) or key not in wells for key in keys)
            or len(keys) != len(set(keys))):
        raise ValueError('请选择有效且不重复的目标孔位')
    history = record.get('sorting_destinations', [])
    prior_keys = {d['well'] for d in history if d['row_id'] == row_id and d['container_id'] == container['id']}
    if prior_keys.intersection(keys):
        raise ValueError('这份回收样本已有同一孔位的回铺记录，请核对原登记')

    planting = None
    if mode == 'plant':
        cell = _text(payload.get('cell', ''), '回铺细胞名称', 200)
        if not cell:
            raise ValueError('请填写回铺细胞名称')
        kind = _text(payload.get('kind', ''), '回铺细胞类型', 100)
        batch = _text(payload.get('batch', ''), '回铺细胞批次', 200)
        planting = {**empty_well(), 'cell': cell, 'kind': kind, 'batch': batch,
                    'anchor': '分选回铺', 'day0': day, 'experiment': record.get('experiment', '')}
        validate_well(planting)

    labels = {key: row.get(key, '') for key in ('sample', 'collection', 'population')}
    changes, entries = {}, []
    for key in keys:
        well = wells[key]
        if well.get('sorting_origin'):
            raise ValueError(f'{key} 已关联分选回收样本，请核对原登记')
        if planting is not None and any(well.values()):
            raise ValueError(f'{key} 已有培养内容，请选择空孔')
        if planting is None and not well.get('cell'):
            raise ValueError(f'{key} 无已登记细胞，请选择确有回铺记录的孔位')
        change = dict(planting if planting is not None else well)
        destination_id = 'FSD-' + uuid.uuid4().hex[:16].upper()
        change['sorting_origin'] = {'record_id': record_id, 'row_id': row_id,
                                    'destination_id': destination_id}
        changes[key] = change
        entries.append({**labels, 'id': destination_id, 'row_id': row_id, 'mode': mode,
                        'container_id': container['id'], 'container_name': container['name'],
                        'container_type': container['type'], 'well': key, 'cell': change['cell'],
                        'date': day, 'linked_at': now})

    wells.update(changes)
    if planting is not None:
        container['checked_date'] = ''
    if new:
        state['containers'].append(container)
    record['sorting_destinations'] = [*history, *entries]
    record['version'] += 1
    record['updated_at'] = now
    return {**labels, 'mode': mode, 'record_id': record_id, 'record_type': 'flow', 'variant': 'sorting',
            'title': record['title'], 'version': record['version'], 'record_date': record['record_date'],
            'date': day, 'row_id': row_id, 'container_id': container['id'],
            'container_name': container['name'], 'container_ids': [container['id']], 'wells': keys,
            **({'cell': planting['cell']} if planting is not None else {})}
