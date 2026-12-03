"""Collection and one-to-one links from animal specimens to the native frozen inventory."""
from copy import deepcopy

from animal_records import _identifier
from animal_room_inputs import cleaned, day, identifiers, input_rows, live_cage, live_members, unique_id
from cryo_storage import apply_cryo_stock_create, box_location_label, box_slot_keys, validate_placements


SPECIMEN_CATEGORIES = {'clinical', 'cell', 'protein', 'dna', 'rna', 'other'}


def _material_category(material):
    name = _identifier(material)
    dna = 'dna' in name or '脱氧核糖核酸' in name
    rna = 'rna' in name or '核糖核酸' in name.replace('脱氧核糖核酸', '')
    if dna and rna:
        return ''
    if dna:
        return 'dna'
    if rna:
        return 'rna'
    if '蛋白' in name or 'protein' in name:
        return 'protein'
    if any(term in name for term in ('细胞悬液', '单细胞', '细胞沉淀', 'cell suspension', 'cell pellet', 'splenocyte')):
        return 'cell'
    if name in ('细胞', 'cell', 'cells'):
        return 'cell'
    if any(term in name for term in ('组织', '血清', '血浆', '全血', '外周血', '血液', '肿瘤',
                                     'tissue', 'serum', 'plasma', 'blood', 'tumor', 'tumour')):
        return 'clinical'
    if name in ('肝','脾','肺','肾','心','脑','肝脏','脾脏','肺脏','肾脏','心脏','淋巴结'):
        return 'clinical'
    return ''


def _category(material, supplied, *, required):
    supplied = cleaned(supplied, '冻存样本大类', 40)
    inferred = _material_category(material)
    if supplied and supplied not in SPECIMEN_CATEGORIES:
        raise ValueError('请选择适用的动物样本冻存大类')
    if supplied and inferred and supplied != inferred:
        raise ValueError(f'所选冻存大类与样本类型“{material}”不符')
    value = supplied or inferred
    if required and not value:
        raise ValueError(f'请为样本类型“{material}”选择冻存大类')
    return value


def _source_key(study_id, animal_key, row_id):
    if study_id:
        return f'ANIMAL|{study_id}|{row_id}'
    return f'ROOM|{animal_key}|{row_id}'


def _lot_sources(lot):
    return {ref.get('source_key') for key in ('animal_specimen', 'bound_animal_source')
            if isinstance((ref := lot.get(key)), dict) and ref.get('source_key')}


def project(state, view):
    records = {r['id']: r for r in state.get('lab_records', []) if r.get('type') == 'animal'}
    existing = {source: lot['id'] for lot in state.get('frozen_batches', []) for source in _lot_sources(lot)}
    specimens = []
    for cage in view['cages']:
        for member in (*cage['members'], *cage.get('historical_members', [])):
            study_id = member.get('study_id') or ''
            study = records.get(study_id, {})
            if study.get('status') == 'cancelled' or study.get('merged_into'):
                continue
            for row in member.get('specimens', []):
                row_id = row.get('row_id')
                if not row_id or not _identifier(row.get('sample_id')) or not row.get('collected_on'):
                    continue
                source = _source_key(study_id, member['key'], row_id)
                specimens.append({
                    **{k: row.get(k, '') for k in ('row_id','sample_id','collected_on','material','site','storage')},
                    'cage_id': cage['id'], 'animal_key': member['key'], 'animal_id': member['animal_id'],
                    'study_id': study_id, 'study_title': study.get('title', ''), 'source_key': source,
                    'category': row.get('category') or _material_category(row.get('material','')),
                    'frozen_batch_id': row.get('frozen_batch_id') or existing.get(source, ''),
                })
    view['specimens'] = specimens
    storage = {'devices': [], 'racks': [], **(state.get('cryo_storage') or {})}
    view['freezer_boxes'] = [
        {'id': box['id'], 'name': box['name'], 'label': box_location_label(storage, box),
         'free_slots': [slot for slot in box_slot_keys(box['rows'], box['cols'], box.get('numbering','alpha'))
                        if slot not in box.get('slots',{})]}
        for box in storage.get('boxes', [])
    ]


def _store_frozen(edit, items, freeze_date):
    """Validate the entire set on the transaction copy before creating any inventory lot."""
    state = {'frozen_batches': edit.extra('frozen_batches'), 'cryo_storage': edit.extra('cryo_storage', dict),
             'frozen_withdrawals': edit.state.get('frozen_withdrawals', []),
             'lab_records': edit.state.get('lab_records', [])}
    linked = {source for lot in state['frozen_batches'] for source in _lot_sources(lot)}
    parsed, occupied = [], set()
    for member, row, destination, study_version in items:
        study_id = member.get('study_id') or ''
        source = _source_key(study_id, member['key'], row['row_id'])
        if row.get('frozen_batch_id') or source in linked:
            raise ValueError(f'样本 {row["sample_id"]} 已同步冻存库')
        linked.add(source)
        collected = day(row.get('collected_on'), '样本取材日期', latest=edit.today)
        if collected > freeze_date:
            raise ValueError('冻存日期不能早于取材日期')
        material = cleaned(row.get('material'), '样本类型', 80)
        if not material:
            raise ValueError('请先为样本填写已确认的类型')
        category = _category(material, destination.get('category') or row.get('category'), required=True)
        box_id = cleaned(destination.get('box_id'), '冻存盒编号', 120)
        slot = cleaned(destination.get('slot'), '冻存格位', 20)
        if bool(box_id) != bool(slot):
            raise ValueError('请同时选择冻存盒与格位')
        placements = [{'box_id': box_id, 'slot': slot, 'vial_label': row['sample_id']}] if slot else []
        if placements:
            validate_placements(state, placements, 1, exact=True, occupied_overlay=occupied)
        study = next((r for r in state['lab_records'] if study_id and r['id'] == study_id), {})
        origin = {'source_key': source, 'study_id': study_id, 'study_title': study.get('title',''),
                  'study_date': study.get('record_date',''),
                  'study_version': study_version, 'animal_key': member['key'], 'animal_row_id': member.get('row_id',''),
                  'animal_id': member['animal_id'], 'group': member.get('group',''), 'specimen_row_id': row['row_id'],
                  'sample_id': row['sample_id'], 'material': material, 'site': row.get('site',''),
                  'collected_on': collected}
        data = {'name': row['sample_id'], 'at': freeze_date, 'vials': 1, 'labels': row['sample_id'],
                'location': cleaned(destination.get('storage') or row.get('storage'), '保存位置', 500),
                'storage_stage': 'stored' if slot else 'unassigned', 'placements': placements,
                'sample_category': category, 'specimen_type': material, 'source_subject': member['animal_id'],
                'sample_meta': {'collection_site': row.get('site','')}, 'notes': row.get('notes',''),
                'disease_model': study.get('data',{}).get('model','')}
        parsed.append((row, data, origin))
    lot_ids = []
    for row, data, origin in parsed:
        created = apply_cryo_stock_create(state, data, edit.now.isoformat())
        lot = state['frozen_batches'][-1]
        lot['animal_specimen'] = origin
        lot['time_precision'] = 'date'
        if origin['study_id']:
            ref = {'id': origin['study_id'], 'title': origin['study_title'], 'version': origin['study_version']}
            lot['experiment_refs'] = [ref]
            lot['auto_experiment_refs'] = [{**ref, 'type': 'animal', 'reason': '动物取材记录',
                                            'record_date': origin['study_date']}]
        row.update(frozen_batch_id=created['lot_id'], category=data['sample_category'])
        lot_ids.append(created['lot_id'])
    return lot_ids


def _existing_sample_names(edit, cage):
    study_id = cage.get('study_id')
    if study_id:
        study = next(r for r in edit.state['lab_records'] if r['id'] == study_id)
        rows = study.get('tables', {}).get('specimens', [])
    else:
        rows = [row for member in edit.members.values() if not member.get('study_id')
                for row in member.get('specimens', [])]
    return {_identifier(r.get('sample_id')) for r in rows}


def collect(edit, payload):
    from animal_room import EXIT_LABELS, normalize_exit_kind

    cage = live_cage(edit, payload.get('cage_id'))
    collected = day(payload.get('date'), '实际取材 / 退出日期', latest=edit.today)
    freeze = payload.get('freeze', False)
    if type(freeze) is not bool:
        raise ValueError('是否同步冻存库须为布尔值')
    samples, exits = [], {}
    seen = _existing_sample_names(edit, cage)
    for raw in input_rows(payload):
        key = cleaned(raw.get('key'), '个体稳定编号')
        member = live_members(edit, cage, [key], collected)[0]
        exit_kind = cleaned(raw.get('exit_kind'), '退出类型', 80)
        notes = cleaned(raw.get('notes'), '取材或退出备注', 2000)
        if exit_kind:
            kind = normalize_exit_kind(exit_kind)
            if not kind:
                raise ValueError('请选择有效的退出类型')
            if key in exits and exits[key]['kind'] != kind:
                raise ValueError('同一个体同次不能登记不同的退出类型')
            if any(r.get('observed_on','') > collected for r in member.get('observations',[])) or any(
                    r.get('collected_on','') > collected for r in member.get('specimens',[])):
                raise ValueError('退出日期早于该个体已有的实际观察或取材日期')
            exit_notes = exits.setdefault(key, {'kind': kind, 'notes': []})['notes']
            if notes and notes not in exit_notes:
                exit_notes.append(notes)
        sample_id = cleaned(raw.get('sample_id'), '样本编号', 120)
        if not sample_id:
            if not exit_kind or any(raw.get(k) for k in ('material','site','storage','box_id','slot','category')):
                raise ValueError('请填写样本编号，或仅登记个体退出')
            continue
        name = _identifier(sample_id)
        if name in seen:
            raise ValueError(f'样本编号重复：{sample_id}')
        seen.add(name)
        material = cleaned(raw.get('material'), '样本类型', 80)
        if not material:
            raise ValueError('请填写取材样本的实际类型')
        category = _category(material, raw.get('category'), required=freeze)
        row = {'sample_id': sample_id, 'collected_on': collected, 'material': material, 'category': category,
               'site': cleaned(raw.get('site'), '取样部位', 200), 'storage': cleaned(raw.get('storage'), '保存位置', 500),
               'notes': notes}
        samples.append((member, row, raw))
    if freeze and not samples:
        raise ValueError('请至少登记一份待同步冻存库的样本')
    items = []
    for member, row, destination in samples:
        stored = edit.append_specimen(member['key'], row)
        study_id = member.get('study_id')
        version = edit.study(study_id)['version'] + 1 if study_id else None
        items.append((member, stored, destination, version))
    lot_ids = _store_frozen(edit, items, collected) if freeze else []
    operation_id = unique_id('ARE')
    for key, terminal in exits.items():
        kind = terminal['kind']
        edit.animal(key).update(exit_date=collected, exit_kind=kind, status=EXIT_LABELS[kind])
        edit.append_observation(key, {'observed_on': collected, 'event': EXIT_LABELS[kind],
                                      'notes': cleaned('\n'.join(terminal['notes']), '退出备注', 5000),
                                      'operation_kind': 'endpoint', 'operation_id': operation_id})
    return {'operation_id': operation_id, 'cage_id': cage['id'], 'date': collected,
            'sample_row_ids': [item[1]['row_id'] for item in items], 'lot_ids': lot_ids, 'exit_count': len(exits)}


def freeze_existing(edit, payload):
    study_id = cleaned(payload.get('study_id'), '实验编号', 200)
    cage_id = cleaned(payload.get('cage_id'), '笼位编号')
    if not study_id and not cage_id:
        raise ValueError('请选择实验或库存笼位')
    if study_id:
        study = next((r for r in edit.state.get('lab_records', []) if r['id'] == study_id and r['type'] == 'animal'
                      and r.get('variant') == 'study' and r.get('status') != 'cancelled' and not r.get('merged_into')), None)
        if not study:
            raise ValueError('该动物实验不存在、已取消或已合并')
    elif cage_id not in edit.cages:
        raise ValueError('库存笼位不存在')
    selected = identifiers(payload.get('sample_row_ids'), '样本稳定行号')
    categories = payload.get('categories', {})
    destinations = payload.get('destinations', {})
    if any(not isinstance(m, dict) or set(m) - set(selected) for m in (categories,destinations)):
        raise ValueError('样本大类或库位映射包含未选样本')
    date = day(payload.get('date') or edit.today, '实际冻存日期', latest=edit.today)
    candidates = {}
    for cage in edit.cages.values():
        if (cage.get('study_id') or '') != study_id or (cage_id and cage['id'] != cage_id):
            continue
        for member in (*cage['members'], *cage.get('historical_members', [])):
            for row in member.get('specimens', []):
                row_id = row.get('row_id')
                if row_id in selected:
                    if row_id in candidates:
                        raise ValueError('所选样本稳定行号在当前范围内不唯一')
                    candidates[row_id] = member
    if set(candidates) != set(selected):
        raise ValueError('有样本不属于所选实验、笼位或已无有效个体来源')
    items = []
    table = {r['row_id']: r for r in edit.study(study_id)['tables']['specimens']} if study_id else {}
    for row_id in selected:
        member = candidates[row_id]
        dest = destinations.get(row_id,{})
        if not isinstance(dest, dict):
            raise ValueError('冻存位置格式无效')
        dest = dict(dest, category=categories.get(row_id) or dest.get('category') or payload.get('category',''))
        row = table.get(row_id) if study_id else next(
            (r for r in edit.animal(member['key']).get('specimens',[]) if r.get('row_id') == row_id), None)
        if not row or not _identifier(row.get('sample_id')):
            raise ValueError('请先补全样本编号与个体来源')
        items.append((member, row, dest, study['version'] if study_id else None))
    lot_ids = _store_frozen(edit, items, date)
    return {'study_id': study_id, 'cage_id': cage_id, 'sample_row_ids': selected, 'date': date, 'lot_ids': lot_ids}


def bind_stock_lots(edit, stock_key, study_id, animal_row_id, specimen_rows):
    linked = [r for r in specimen_rows if r.get('frozen_batch_id')]
    if not linked:
        return
    if not hasattr(edit, '_animal_lots_by_id'):
        edit._animal_lots_by_id = {lot['id']: lot for lot in edit.extra('frozen_batches')}
    batches = edit._animal_lots_by_id
    study = edit.study(study_id)
    for row in linked:
        lot = batches.get(row['frozen_batch_id'])
        if not lot or _source_key('', stock_key, row['row_id']) not in _lot_sources(lot):
            raise ValueError('库存动物样本与原冻存批次的稳定来源不符')
        source = _source_key(study_id, stock_key, row['row_id'])
        prior = lot.get('bound_animal_source', {})
        if prior and prior.get('source_key') != source:
            raise ValueError('库存动物冻存样本已经关联其他实验来源')
        if not prior:
            ref = {'id': study_id, 'title': study.get('title',''), 'version': study['version'] + 1}
            lot['bound_animal_source'] = {'source_key': source, 'study_id': study_id, 'study_version': ref['version'],
                                          'animal_row_id': animal_row_id, 'specimen_row_id': row['row_id']}
            lot.setdefault('experiment_refs',[]).append(deepcopy(ref))
            lot.setdefault('auto_experiment_refs',[]).append({**ref, 'type': 'animal', 'reason': '库存动物入组',
                                                              'record_date': study.get('record_date','')})
