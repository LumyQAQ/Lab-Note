"""Physical gel positions, sample identities and immutable record/animal provenance."""
from copy import deepcopy
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from uuid import uuid4


ROLES = {'unused', 'marker', 'blank', 'loading_buffer', 'sample', 'positive', 'negative', 'other'}
SAMPLE_ROLES = {'sample', 'positive', 'negative', 'other'}
FIELDS = ('sample', 'group', 'loading_amount', 'unit', 'notes')
MAX_GELS = 32
MAX_COLUMNS = 96
NO_WORKBENCH = object()


def _text(value, label, size=5000):
    if not isinstance(value, str) or len(value) > size or '\0' in value:
        raise ValueError(f'{label}须为不超过 {size} 字的文本')
    return value.strip()


def _id(value, label):
    value = _text(value, label, 200)
    if not value or any(ord(char) < 32 for char in value):
        raise ValueError(f'{label}无效')
    return value


def _choice_int(value, label, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f'{label}须为 {low} 至 {high} 的整数')
    return value


def new_id(kind):
    return kind + '-' + uuid4().hex[:18].upper()


def _slot_id(gel_id, row, column):
    return 'LANE-' + sha256(f'{gel_id}\0{row}\0{column}'.encode()).hexdigest()[:24].upper()


def empty_slot(gel_id, row, column, lane_id=None):
    return {'id': lane_id or _slot_id(gel_id, row, column), 'row': row, 'column': column,
            'role': 'unused', 'row_id': '', 'result_row_ids': [], **dict.fromkeys(FIELDS, '')}


def added_gel(number, rows, columns):
    gid = new_id('GEL')
    return {'id': gid, 'name': f'胶 {number}', 'rows': rows, 'columns': columns, 'images': [],
            'lanes': [empty_slot(gid, row, column) for row in range(1, rows + 1)
                      for column in range(1, columns + 1)]}


def _animal_label(animal):
    label = ' · '.join(dict.fromkeys(v for v in (animal.get('animal_id'), animal.get('ear_code')) if v))
    return label or animal['key']


def make_genotyping_layout(animals, loci):
    """Build a planned layout. Each gel reserves a marker and both controls."""
    if not animals or not loci:
        raise ValueError('请选择待鉴定的动物和位点')
    # Leave controls present on each physical gel. The final gel can use a smaller comb.
    gels = []
    for offset in range(0, len(animals), 21):
        batch = animals[offset:offset + 21]
        columns = next(n for n in (8, 10, 12, 15, 20, 24) if n >= len(batch) + 3)
        gel = added_gel(len(gels) + 1, 1, columns)
        gel['lanes'][0].update(role='marker', sample='Marker')
        for lane, animal in zip(gel['lanes'][1:], batch):
            label = _animal_label(animal)
            lane.update(role='sample', row_id=new_id('ROW'), animal_key=animal['key'],
                        sample=label, animal_label=label, locus_calls={})
        gel['lanes'][len(batch) + 1].update(role='positive', row_id=new_id('ROW'), sample='+Ctrl')
        gel['lanes'][len(batch) + 2].update(role='negative', row_id=new_id('ROW'), sample='NTC')
        gels.append(gel)
    if len(gels) > MAX_GELS:
        raise ValueError('单份鉴定记录的胶数量超出上限')
    return {'version': 1, 'gels': gels}


def _normalize_lane(raw, physical, previous_rows):
    allowed = set(physical) | {'upstream', 'animal_source', 'animal_key', 'animal_label', 'locus_calls'}
    if set(raw) - allowed:
        raise ValueError('泳道包含未定义字段')
    role = _text(raw.get('role', physical['role']), '泳道用途', 50)
    if role not in ROLES:
        raise ValueError('泳道用途无效')
    row_id = _text(raw.get('row_id', physical['row_id'] if role in SAMPLE_ROLES else ''), '样本行编号', 200)
    baseline = previous_rows.get(row_id, {}) if row_id else {}
    # Source-only metadata omitted by an older editor follows the native sample, never the slot it left.
    if not baseline and not row_id and physical.get('role') == role:
        baseline = physical
    lane = empty_slot('', physical['row'], physical['column'], physical['id'])
    lane.update(role=role, row_id=row_id)
    for field in FIELDS:
        lane[field] = _text(raw.get(field, baseline.get(field, '')), '泳道内容')
    links = raw.get('result_row_ids', baseline.get('result_row_ids', []))
    if not isinstance(links, list) or len(links) > 2000:
        raise ValueError('泳道结果行关联无效')
    lane['result_row_ids'] = [_id(i, '结果行编号') for i in links]
    if len(set(lane['result_row_ids'])) != len(links):
        raise ValueError('同一泳道的结果行不能重复')
    for field in ('upstream', 'animal_source', 'animal_key', 'animal_label', 'locus_calls'):
        value = raw.get(field, baseline.get(field))
        if value is not None and field in ('upstream', 'animal_source', 'locus_calls') and not isinstance(value, dict):
            raise ValueError('泳道来源或判读须为对象')
        if value or (field == 'locus_calls' and value == {}):
            lane[field] = deepcopy(value)
    if role not in SAMPLE_ROLES and (row_id or links or any(lane.get(k) for k in ('upstream','animal_source','animal_key','animal_label','locus_calls'))):
        raise ValueError('空孔、缓冲液和 Marker 只保留物理位置；请先移走关联的样本或结果')
    return lane


def _parse_gels(value, previous):
    if (not isinstance(value, dict) or set(value) != {'version', 'gels'}
            or type(value['version']) is not int or value['version'] != 1):
        raise ValueError('胶图工作台版本或字段无效')
    inputs = value['gels']
    if not isinstance(inputs, list) or not 1 <= len(inputs) <= MAX_GELS:
        raise ValueError(f'每份记录可使用 1 至 {MAX_GELS} 块胶')
    old_gels = {g['id']: g for g in previous}
    old_rows = {l['row_id']: l for g in previous for l in g['lanes'] if l.get('row_id')}
    old_positions = {l['id']: (g['id'], l['row'], l['column']) for g in previous for l in g['lanes']}
    seen_gels, seen_lanes, gels = set(), set(), []
    for idx, raw in enumerate(inputs, 1):
        if not isinstance(raw, dict) or set(raw) - {'id','name','rows','columns','lanes','images'}:
            raise ValueError('胶图结构无效')
        gid = _id(raw.get('id'), '胶编号')
        if gid in seen_gels:
            raise ValueError('胶编号不能重复')
        seen_gels.add(gid)
        old = old_gels.get(gid, {})
        rows = _choice_int(raw.get('rows'), '梳排数', 1, 2)
        columns = _choice_int(raw.get('columns'), '每排孔数', 1, MAX_COLUMNS)
        slots = raw.get('lanes', [])
        if not isinstance(slots, list) or len(slots) > rows * columns:
            raise ValueError('泳道数量与胶规格不符')
        supplied = {}
        for slot in slots:
            if not isinstance(slot, dict):
                raise ValueError('泳道须为对象')
            pos = (_choice_int(slot.get('row'), '梳排', 1, rows), _choice_int(slot.get('column'), '物理孔位', 1, columns))
            if pos in supplied:
                raise ValueError('同一块胶的物理孔位不能重复')
            supplied[pos] = slot
        old_slots = {(s['row'], s['column']):s for s in old.get('lanes', [])}
        gel = {'id': gid, 'name': _text(raw.get('name', old.get('name', f'胶 {idx}')), '胶名称', 200),
               'rows': rows, 'columns': columns, 'lanes': [], 'images': deepcopy(raw.get('images', old.get('images', [])))}
        for row in range(1, rows + 1):
            for column in range(1, columns + 1):
                pos = (row, column)
                was = old_slots.get(pos)
                entry = supplied.get(pos, was or {})
                lid = _id(entry.get('id', was['id'] if was else _slot_id(gid, *pos)), '物理泳道编号')
                if (lid in seen_lanes or (was and was['id'] != lid)
                        or old_positions.get(lid, (gid, *pos)) != (gid, *pos)):
                    raise ValueError('物理泳道编号须唯一并保留原孔位；移样时请移动样本关联')
                seen_lanes.add(lid)
                gel['lanes'].append(_normalize_lane(entry, was or empty_slot(gid, *pos, lid), old_rows))
        gels.append(gel)
    for old in previous:
        if old['id'] not in seen_gels and old.get('images'):
            raise ValueError('请先处理该胶关联的原图和标注图，再移除胶')
    return gels


def room_animal_captures(state, today):
    from animal_room_model_view import base_view
    view = base_view(state, today)
    return {member['key']: {key: member.get(key, '') for key in ('key','animal_id','ear_code','cage_id','study_id','row_id')}
            for cage in view['cages'] for member in cage['members']}


def new_room_dependencies(workbench, previous):
    prior = {l['row_id']: l.get('animal_source', {}).get('key') for g in previous.get('gels', [])
             for l in g['lanes'] if l.get('row_id')}
    for gel in workbench['gels']:
        for lane in gel.get('lanes', []):
            source = lane.get('animal_source')
            if source and source.get('key') != prior.get(lane.get('row_id')):
                yield 'gel_animal', _id(source['key'], '动物来源编号'), '', ''


def extraction_animal_origins(tables, refs):
    """Freeze a verified study/specimen/roster join before trimming nested reference snapshots."""
    from collections import defaultdict
    from animal_records import _identifier
    from record_evidence import reference_rows
    requested = {r['row_id']:r['source'] for r in tables.get('samples', [])
                 if r.get('row_id') and str(r.get('source', '')).startswith('ANIMAL|')}
    if not requested:
        return {}
    joined = defaultdict(list)
    for ref in refs:
        study = ref.get('snapshot', {})
        if (study.get('type'),study.get('variant')) != ('animal','study'):
            continue
        roster = defaultdict(list)
        for animal in reference_rows(study, 'animals'):
            if animal.get('animal_id'):
                roster[_identifier(animal['animal_id'])].append(animal)
        for specimen in reference_rows(study, 'specimens'):
            if not specimen.get('row_id'):
                continue
            name = f"ANIMAL|{ref['id']}|{specimen['row_id']}"
            candidates = roster.get(_identifier(specimen.get('animal_id')), [])
            # animal_id is the study's declared roster foreign key. Keep only stable row IDs.
            if len(candidates) != 1 or not candidates[0].get('row_id'):
                joined[name].append(None)
            else:
                joined[name].append({'study_id':ref['id'], 'study_version':ref['version'],
                                     'specimen_row_id':specimen['row_id'], 'animal_row_id':candidates[0]['row_id']})
    return {rid: joined[source][0] for rid,source in requested.items()
            if len(joined[source]) == 1 and joined[source][0] is not None}


def retain_extraction_origins(ref, current):
    """Recover pre-feature captures only from the same extraction version and the same sample rows."""
    snap = ref['snapshot']
    if (snap.get('type'), snap.get('variant')) != ('pcr','extraction') or 'gel_animal_origins' in snap:
        return
    if snap.get('capture_schema') == 2:
        from record_evidence import reference_rows
        if current['version'] == ref['version']:
            origins = extraction_animal_origins({'samples':reference_rows(snap, 'samples')}, current.get('record_refs', []))
            if origins:
                snap['gel_animal_origins'] = origins
        return
    nested = snap.get('record_refs')
    if nested is None and current['version'] == ref['version'] and current.get('tables') == snap.get('tables'):
        nested = current.get('record_refs')
    if nested:
        origins = extraction_animal_origins(snap.get('tables', {}), nested)
        if origins:
            snap['gel_animal_origins'] = origins


def _source_label(lane, old, upstream, kind, room, state, today):
    """Resolve pointers against trusted captured versions. The client supplies only identities."""
    link = lane.get('upstream')
    label = ''
    animal_identity = None
    if link:
        if (not isinstance(link, dict) or set(link) != {'record_id','version','table','row_id'}
                or type(link['version']) is not int):
            raise ValueError('泳道上游关联须指定记录版本和样本行')
        rid, table, row_id = (_id(link[k], '上游样本关联') for k in ('record_id','table','row_id'))
        ref = upstream.get(rid)
        eligible = ({('western','bca','samples'),('western','protein','samples'),('animal','study','specimens')}
                    if kind == 'western' else {('pcr','extraction','samples'),('animal','study','animals'),('animal','study','specimens')})
        if not ref or ref['version'] != link['version'] or (ref['type'],ref['variant'], table) not in eligible:
            raise ValueError('泳道上游必须选择已关联的相应提取、定量或动物记录版本')
        from record_evidence import reference_rows
        entry = next((r for r in reference_rows(ref['snapshot'], table) if r.get('row_id') == row_id), None)
        key = {'animals':'animal_id','specimens':'sample_id','samples':'sample'}[table]
        if not entry or not entry.get(key):
            raise ValueError('已关联版本中找不到此泳道使用的样本行')
        label = entry[key]
        has_identity = lane.get('animal_key') or lane.get('animal_source')
        native_key = None
        if ref['type'] == 'animal' and has_identity:
            from animal_records import _identifier
            from animal_room_model_view import roster_id
            roster = reference_rows(ref['snapshot'], 'animals')
            animal = entry if table == 'animals' else next((a for a in roster
                if _identifier(a.get('animal_id')) == _identifier(entry.get('animal_id'))), None)
            if not animal:
                raise ValueError('动物样本来源缺少对应的原始个体')
            native_key = rid + '|' + roster_id(rid, animal)
        elif (ref['type'],ref['variant']) == ('pcr','extraction') and has_identity:
            source_key = entry.get('source', '')
            if source_key.startswith('ANIMAL|'):
                proof = ref['snapshot'].get('gel_animal_origins', {}).get(row_id) or {}
                if (not proof.get('animal_row_id') or not proof.get('study_version')
                        or f"ANIMAL|{proof.get('study_id')}|{proof.get('specimen_row_id')}" != source_key):
                    raise ValueError('该提取版本缺少可核对的动物样本来源，请重新选择或刷新后确认上游记录版本')
                native_key = proof['study_id'] + '|' + proof['animal_row_id']
        if native_key is not None:
            animal_identity = (state.get('animal_room') or {}).get('enrolled_keys', {}).get(native_key, native_key)
    source = lane.get('animal_source')
    if source:
        if kind != 'pcr' or not isinstance(source, dict):
            raise ValueError('只有 PCR 样本泳道可直接关联动物房个体')
        key = _id(source.get('key'), '动物来源编号')
        was = old.get('animal_source', {})
        if key == was.get('key'):
            capture = deepcopy(was)
        else:
            if not room:
                room['animals'] = room_animal_captures(state, today)
            entry = room['animals'].get(key)
            if not entry:
                raise ValueError('动物房中找不到所选个体')
            capture = {**entry, 'state_revision': state.get('revision', 0)}
        if set(source) - set(capture) or any(source[k] != capture[k] for k in source):
            raise ValueError('所选动物的来源快照已变化，请重新选择')
        lane['animal_source'] = capture
        label = label or capture['ear_code'] or capture['animal_id']
    if animal_identity and animal_identity != (lane.get('animal_key') or lane.get('animal_source', {}).get('key')):
        raise ValueError('此泳道的动物实验样本和动物房来源属于不同个体，请核对原始样本')
    return label


def _check_origin(gels, previous, origin):
    animals = {a['key']:_animal_label(a) for a in origin['animals']} if origin else {}
    loci = set(origin['locus_ids']) if origin else set()
    bound = {l['row_id']: l['animal_key'] for g in previous for l in g['lanes'] if l.get('animal_key')}
    current = {}
    for gel in gels:
        for lane in gel['lanes']:
            key, calls = lane.get('animal_key'), lane.get('locus_calls', {})
            if not isinstance(calls, dict) or len(calls) > 100 or set(calls) - loci:
                raise ValueError('泳道判读位点不属于本次动物鉴定')
            if key is None:
                if calls or lane.get('animal_label'):
                    raise ValueError('泳道判读须绑定待鉴定动物')
                continue
            if (not isinstance(key, str) or key not in animals or not lane['row_id'] or lane['role'] != 'sample'
                    or key in current.values() or lane.get('animal_source') or lane['row_id'] in current):
                raise ValueError('只有动物房鉴定入口可登记个体，每只个体只绑定一条原始样本行')
            if not all(isinstance(v, str) and len(v) <= 200 for v in calls.values()):
                raise ValueError('泳道人工判读值无效')
            if 'animal_label' in lane and lane['animal_label'] != animals[key]:
                raise ValueError('泳道动物编号和耳号须与动物房鉴定来源一致')
            lane['animal_label'] = animals[key]
            lane['locus_calls'] = {k:v.strip() for k,v in calls.items()}
            current[lane['row_id']] = key
    if set(current.values()) != set(animals) or (bound and current != bound):
        raise ValueError('请保留本次鉴定个体及其原始样本行，调换泳道可移动完整样本')


def prepare_workbench(state, payload, prior, tables, refs, kind, variant, today, colony_origin):
    for field in ('colony_pcr', 'colony_pcr_receipts'):
        if field in payload and (field not in prior or payload[field] != prior[field]):
            raise ValueError('动物鉴定来源及回填凭据须由动物房入口登记')
    value = payload.get('gel_workbench', prior.get('gel_workbench', NO_WORKBENCH))
    if value is NO_WORKBENCH:
        if colony_origin is not None:
            raise ValueError('动物鉴定记录需要胶图布局')
        return None, tables
    if (kind, variant) not in {('pcr','pcr'), ('western','blot')}:
        raise ValueError('胶图工作台仅支持 PCR/Gel 和 Western blot 记录')
    if colony_origin is not None and (prior or kind != 'pcr'):
        raise ValueError('动物房鉴定入口只能新建 PCR 记录')
    if not isinstance(tables, dict):
        raise ValueError('实验数据表须为对象')
    tables = deepcopy({**prior.get('tables', {}), **tables})
    previous = prior.get('gel_workbench', {}).get('gels', [])
    gels = _parse_gels(value, previous)
    old_rows = {s['row_id']:s for g in previous for s in g['lanes'] if s['row_id']}
    sources, room = {r['id']:r for r in refs}, {}
    def source_label(lane):
        return _source_label(lane, old_rows.get(lane['row_id'], {}), sources, kind, room, state, today)
    from gel_records_tables import synchronize_tables
    synchronize_tables(gels, tables, previous, prior.get('tables', {}), kind, source_label, sources)
    _check_origin(gels, previous, colony_origin if colony_origin is not None else prior.get('colony_pcr'))
    old_gels = {g['id']: g for g in previous}
    for gel in gels:
        for lane in gel['lanes']:
            if kind == 'pcr' and lane['loading_amount']:
                try:
                    amount = Decimal(lane['loading_amount'])
                except InvalidOperation:
                    raise ValueError('上样量须为有限非负数') from None
                if not amount.is_finite() or amount < 0 or not lane['unit']:
                    raise ValueError('请填写非负的上样量和单位')
        old = old_gels.get(gel['id'])
        if gel['images'] or (old and old.get('images')) or not isinstance(gel['images'], list):
            from gel_image_model import normalize_gel_images
            gel['images'] = normalize_gel_images(gel['images'], gel, old)
    return {'version': 1, 'gels': gels}, tables
