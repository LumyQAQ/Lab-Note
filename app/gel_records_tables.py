"""Reconcile the gel grid with the existing editable sample and quantitative tables."""
from collections import defaultdict
import re
from gel_records import FIELDS, MAX_GELS, SAMPLE_ROLES, added_gel, empty_slot, new_id


CONTROL_LABELS = {'positive': '+Ctrl', 'negative': 'NTC'}
CONTROL_ROLES = {'+ctrl':'positive','positive':'positive','阳性':'positive','阳性对照':'positive',
                 'ntc':'negative','-ctrl':'negative','negative':'negative','阴性':'negative','阴性对照':'negative'}
PHYSICAL_LABEL = re.compile(r'\s*(?:([AB])\s*[-:]?\s*)?([0-9]{1,3})\s*', re.I)


def _index_rows(rows):
    if not isinstance(rows, list) or len(rows) > 2000:
        raise ValueError('胶图关联的数据表须为列表，最多 2000 行')
    result = {}
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError('实验数据行须为对象')
        if not any(v != '' for k, v in row.items() if k != 'row_id'):
            continue
        rid = row.get('row_id', '')
        if not isinstance(rid, str) or len(rid) > 200:
            raise ValueError('样本或结果行编号无效')
        rid = rid.strip() or new_id('ROW')
        if rid in result:
            raise ValueError('同一表格的数据行编号不能重复')
        row['row_id'] = rid
        result[rid] = row
    return result


def _position(gel, lane):
    return (chr(64 + lane['row']) if gel['rows'] == 2 else '') + str(lane['column'])


def _physical(gel, label):
    if not isinstance(label, str):
        return None
    match = PHYSICAL_LABEL.fullmatch(label)
    if not match or (match[1] and gel['rows'] == 1):
        return None
    column = int(match[2])
    if 1 <= column <= gel['columns']:
        return (2 if (match[1] or '').upper() == 'B' else 1, column)
    return None


def _import_positions(gels, row, key, historical):
    """Return every physically possible interpretation of this native location."""
    label = row.get(key, '')
    coordinates = [(g['id'], *pos) for g in gels if (pos := _physical(g, label))]
    if (not coordinates and not historical and isinstance(label, str) and PHYSICAL_LABEL.fullmatch(label)):
        raise ValueError('所选胶规格没有这个物理泳道，请核对孔号或增加合适的胶')
    return coordinates


def _apply_native_moves(gels, rows, old_slots, old_rows, position_key):
    """Resolve an entire table edit in one pass so reciprocal moves retain evidence."""
    for gel in gels:
        positions = {(l['row'],l['column']):l for l in gel['lanes']}
        pending = {}
        for source in gel['lanes']:
            rid = source['row_id']
            row, old_row = rows.get(rid), old_rows.get(rid)
            if not row or not old_row or rid not in old_slots or row.get(position_key) == old_row.get(position_key):
                continue
            target_position = _physical(gel, row.get(position_key))
            if not target_position or target_position == (source['row'],source['column']):
                continue
            if old_slots[rid][1]['id'] != source['id']:
                raise ValueError('胶图与原表给同一样本指定了不同的物理泳道')
            target = positions[target_position]
            if target['id'] in pending:
                raise ValueError('多条样本行不能移动到同一个物理泳道')
            pending[target['id']] = (source,target)
        departing = {s['id'] for s,_ in pending.values()}
        assignments = []
        for source,target in pending.values():
            if target['id'] not in departing and (target['role'] != 'unused' or any(target[k] for k in FIELDS)):
                raise ValueError('目标物理泳道已占用，请先移走样本或同时交换两个孔位')
            assignments.append((target, {k:v for k,v in source.items() if k not in ('id','row','column')}))
        for source,_ in pending.values():
            _clear(gel, source)
        for target,assignment in assignments:
            target.update(assignment)


def _merge_value(key, lane, row, old_lane, old_row):
    grid = lane.get(key, '')
    native = row.get(key, '')
    if not isinstance(native, str):
        raise ValueError('样本表字段须为文本')
    native = native.strip()
    if old_lane:
        grid_changed = old_lane.get(key, '') != grid
        native_changed = old_row.get(key, '') != native
        if grid_changed and native_changed and grid != native:
            raise ValueError('胶图和样本表对同一字段的修改不一致，请核对后保存')
        return grid if grid_changed else native
    if grid and native and grid != native and native != old_row.get(key):
        raise ValueError('新关联的胶图和样本表内容不一致，请核对样本行')
    return grid or native


def _changed(left, right):
    return any(left.get(k, '') != right.get(k, '') for k in left.keys() | right.keys())


def _has_data(row, kind):
    keys = ('source','target','template','band','file') if kind == 'pcr' else ('source','loading_amount','sample_ref')
    return any(row.get(k) for k in keys)


def _clear(gel, lane):
    new = empty_slot(gel['id'], lane['row'], lane['column'], lane['id'])
    lane.clear()
    lane.update(new)


def _specimen_link(link):
    if link and link.get('table') == 'specimens':
        if not isinstance(link.get('record_id'), str) or not isinstance(link.get('row_id'), str):
            raise ValueError('动物样本泳道须指定上游记录及样本行')
        return f"ANIMAL|{link['record_id']}|{link['row_id']}"
    return ''


def _native_source(lane, row, old_lane, old_row, refs):
    previous = old_lane.get('upstream')
    selected = lane.get('upstream')
    source = row.get('source', '')
    before = old_row.get('source', '')
    if not isinstance(source, str):
        raise ValueError('样本来源须为文本')
    source_changed = source != before
    selected_changed = selected != previous
    new_key = _specimen_link(selected)
    if selected_changed and new_key and source_changed and source and source != new_key:
        raise ValueError('泳道和样本表选择了不同的动物来源')
    if (new_key and not source_changed) or (selected_changed and new_key):
        row['source'] = new_key
    elif selected_changed and previous and _specimen_link(previous) == source and not source_changed:
        row['source'] = ''
    elif source.startswith('ANIMAL|') and (not selected or (source_changed and selected == previous)):
        parts = source.split('|')
        ref = refs.get(parts[1]) if len(parts) == 3 else None
        if ref and ref['type'] == 'animal' and ref['variant'] == 'study':
            lane['upstream'] = {'record_id':ref['id'], 'version':ref['version'], 'table':'specimens', 'row_id':parts[2]}
    elif previous and _specimen_link(previous) and source_changed and not selected_changed:
        lane.pop('upstream', None)


def _protein_reference(lane, row, old_lane, old_row, refs):
    old_link = old_lane.get('upstream') or {}
    if not old_link or old_link != lane.get('upstream') or old_link.get('table') != 'samples':
        return
    if 'sample_ref' not in row:
        row['sample_ref'] = old_row.get('sample_ref', '')
        return
    name = row['sample_ref']
    if not isinstance(name, str):
        raise ValueError('提取或 BCA 样本编号须为文本')
    name = name.strip()
    if name == old_row.get('sample_ref', ''):
        return
    if not name:
        lane.pop('upstream', None)
        return
    from record_evidence import reference_rows
    matches = [{'record_id':ref['id'], 'version':ref['version'], 'table':'samples','row_id':sample['row_id']}
               for ref in refs.values() if ref['type'] == 'western' and ref['variant'] in ('protein','bca')
               for sample in reference_rows(ref['snapshot'], 'samples')
               if sample.get('sample') == name and sample.get('row_id')]
    if len(matches) != 1:
        raise ValueError('提取或 BCA 编号未唯一对应关联版本中的样本，请从泳道选择具体上游行或解除关联')
    lane['upstream'] = matches[0]


def _project(gel, lane, row, old_entry, old_row, kind, source_label, refs):
    old_gel, old_lane = old_entry if old_entry else ({}, {})
    _native_source(lane, row, old_lane, old_row, refs)
    if kind == 'western':
        _protein_reference(lane, row, old_lane, old_row, refs)
    label = source_label(lane)
    mirrored = FIELDS if kind == 'western' else ('sample','notes')
    for field in mirrored:
        value = _merge_value(field, lane, row, old_lane, old_row)
        row[field] = lane[field] = value
    if not lane['sample']:
        lane['sample'] = row['sample'] = label or CONTROL_LABELS.get(lane['role'], '')
    # Arbitrary historical labels stay verbatim until an explicit move. Named records
    # can share a displayed lane number across gels: the real link is the native row ID.
    position_key = 'lane' if kind == 'western' else 'position'
    moved = old_gel and (old_gel['id'], old_lane['row'], old_lane['column'], old_gel['rows']) != (
        gel['id'], lane['row'], lane['column'], gel['rows'])
    if position_key not in row and old_row and position_key in old_row:
        row[position_key] = old_row[position_key]
    if (not old_row and not row.get(position_key)) or (moved and row.get(position_key) == old_row.get(position_key)):
        row[position_key] = _position(gel, lane)
    if kind == 'pcr':
        control = row.get('control', '')
        if not isinstance(control, str):
            raise ValueError('PCR 对照字段须为文本')
        mapped = CONTROL_ROLES.get(control.strip().casefold())
        changed = control != old_row.get('control', '')
        if mapped and (not old_lane or changed):
            if old_lane and lane['role'] != old_lane['role'] and lane['role'] != mapped:
                raise ValueError('泳道用途和样本表对照标记不一致')
            lane['role'] = mapped
        if lane['role'] in CONTROL_LABELS and (not control or (old_lane and lane['role'] != old_lane['role'] and not changed)):
            row['control'] = CONTROL_LABELS[lane['role']]
        elif (old_lane.get('role') in CONTROL_LABELS and lane['role'] != old_lane['role']
              and control == CONTROL_LABELS[old_lane['role']]):
            row['control'] = ''
    elif label and lane.get('upstream') and (not row.get('sample_ref') or (
            lane['upstream'] != old_lane.get('upstream') and row.get('sample_ref') == old_row.get('sample_ref'))):
        row['sample_ref'] = label


def _sync_results(gels, native, previous, old_rows):
    entries = {s['row_id']: s for g in gels for s in g['lanes'] if s['row_id']}
    prior_links = {i:s for g in previous for s in g['lanes'] for i in s.get('result_row_ids', [])}
    by_name, claims = defaultdict(list), {}
    for lane in entries.values():
        by_name[lane['sample']].append(lane)
        for rid in lane['result_row_ids']:
            if rid in claims:
                raise ValueError('同一结果行不能归入多条泳道')
            if rid not in native and rid not in old_rows:
                raise ValueError('泳道关联的结果行不存在')
            claims[rid] = lane
        lane['result_row_ids'] = []
    for rid, result in native.items():
        name = result.get('sample', '')
        if not isinstance(name, str):
            raise ValueError('结果样本名称须为文本')
        name = name.strip()
        lane, was = claims.get(rid), prior_links.get(rid)
        if lane is None:
            # Do not undo an explicit unlink. Existing ambiguous names stay unbound.
            new_sample = rid not in old_rows or old_rows[rid].get('sample', '') != name
            if was is None and (not previous or new_sample) and name and len(by_name[name]) == 1:
                lane = by_name[name][0]
        elif name and name != lane['sample']:
            renamed_result = rid not in old_rows or old_rows[rid].get('sample', '') != name
            if renamed_result:
                if (not was or was['row_id'] != lane['row_id'] or was['sample'] != lane['sample']
                        or len(by_name[name]) != 1):
                    raise ValueError('结果行与泳道的样本名称不一致，请核对或重新关联该结果')
                lane = by_name[name][0]
        if lane is not None:
            result['sample'] = lane['sample']
            lane['result_row_ids'].append(rid)


def synchronize_tables(gels, tables, previous, prior_tables, kind, source_label, refs):
    key = 'lanes' if kind == 'western' else 'samples'
    rows = _index_rows(tables.get(key, []))
    old_rows = {r['row_id']:r for r in prior_tables.get(key, []) if r.get('row_id')}
    old_slots = {s['row_id']:(g,s) for g in previous for s in g['lanes'] if s.get('row_id')}
    native_results = _index_rows(tables.get('results', [])) if kind == 'western' else {}
    pos_key = 'lane' if kind == 'western' else 'position'
    _apply_native_moves(gels, rows, old_slots, old_rows, pos_key)
    claims = set()
    for gel in gels:
        for lane in gel['lanes']:
            if kind == 'pcr' and lane['result_row_ids']:
                raise ValueError('PCR 条带与文件保存在该泳道对应的样本行')
            if lane['role'] not in SAMPLE_ROLES:
                continue
            rid = lane['row_id']
            if not rid and not (any(lane.get(f) for f in (*FIELDS,'upstream','animal_source','animal_key')) or lane['role'] in CONTROL_LABELS):
                if lane['result_row_ids']:
                    raise ValueError('请先在泳道上填写样本再关联结果行')
                continue
            if not rid:
                rid = lane['id'] if lane['id'] not in rows and lane['id'] not in claims else new_id('ROW')
                lane['row_id'] = rid
            if rid in claims:
                raise ValueError('同一条原始样本行不能占用多个物理泳道')
            claims.add(rid)
            old_entry = old_slots.get(rid)
            old = old_rows.get(rid, {})
            if old and rid not in rows and old_entry:
                old_lane = old_entry[1]
                if (_has_data(old, kind) or any(old_lane.get(f) for f in ('upstream','animal_source','animal_key'))
                        or any(i in native_results for i in old_lane['result_row_ids']) or _changed(lane, old_lane)):
                    raise ValueError('该样本行有测量、来源或泳道修改，请先核对并解除关联')
                _clear(gel, lane)
                continue
            row = rows.setdefault(rid, {'row_id':rid})
            if not old_entry:
                possible = _import_positions(gels, row, pos_key, historical=bool(old))
                if possible and (gel['id'],lane['row'],lane['column']) not in possible:
                    raise ValueError('新关联样本的原表孔号与所选物理泳道不一致')
            _project(gel, lane, row, old_entry, old, kind, source_label, refs)
    for rid, (_, lane) in old_slots.items():
        if rid in claims:
            continue
        row, old = rows.get(rid), old_rows.get(rid, {})
        still_bound = any(i in native_results for i in lane['result_row_ids'])
        if (_has_data(old, kind) or still_bound or lane.get('animal_key') or
                (row is not None and _changed(row, old))):
            raise ValueError('移除泳道会丢失已有样本数据或关联结果，请先移动样本或明确修订其记录')
        rows.pop(rid, None)
    free_slots = {(g['id'],s['row'],s['column']):(g,s) for g in gels for s in g['lanes']
                  if s['role'] == 'unused' and not any(s.get(f) for f in FIELDS)}
    incoming = [(rid, row, _import_positions(gels, row, pos_key, historical=rid in old_rows))
                for rid,row in rows.items() if rid not in claims]
    # Reserve requested positions before assigning rows with no physical coordinates.
    for rid, row, matches in sorted(incoming, key=lambda entry: not entry[2]):
        if matches:
            available = [target for target in matches if target in free_slots]
            if not available:
                raise ValueError('该编号的物理泳道已被占用，请核对并重新选择空位')
            if len(available) != 1:
                raise ValueError('多块胶都有该编号的空泳道，请在排胶工作台明确选择胶和孔位')
            free_key = available[0]
        elif not free_slots:
            if len(gels) >= MAX_GELS:
                raise ValueError('现有胶已满，单份记录的胶数量超出上限')
            more = added_gel(len(gels) + 1, gels[-1]['rows'], gels[-1]['columns'])
            gels.append(more)
            free_slots = {(more['id'],s['row'],s['column']):(more,s) for s in more['lanes']}
            free_key = next(iter(free_slots))
        else:
            free_key = next(iter(free_slots))
        gel, lane = free_slots.pop(free_key)
        lane.update(role='sample', row_id=rid)
        _project(gel, lane, row, None, old_rows.get(rid, {}), kind, source_label, refs)
    tables[key] = list(rows.values())
    if kind == 'western':
        old_results = {r['row_id']:r for r in prior_tables.get('results', []) if r.get('row_id')}
        _sync_results(gels, native_results, previous, old_results)
        tables['results'] = list(native_results.values())
