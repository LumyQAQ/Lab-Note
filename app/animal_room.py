"""Atomic animal-room commands. ANIM roster and specimen row IDs remain authoritative."""
from copy import deepcopy
from functools import lru_cache
import hashlib

from animal_records import _identifier, validate_animal_tables
from animal_room_inputs import cleaned, day, digits, identifiers, numeric, unique_id
from animal_room_model_view import (CAGE_FIELDS, CLOSED_STUDIES, DEFAULT_THRESHOLDS, EXIT_LABELS,
                                    INHERITED_FIELDS, STAGES, base_view, beijing_time, metric_value,
                                    normalize_exit_kind, normalized_species, roster_id, study_records, valid_day)
from lab_records import load_schema


ANIMAL_FIELDS = ('animal_id', 'sex', 'group', 'status', 'birth_date', 'arrival_date', 'arrival_age_weeks',
                 'baseline_weight_g', 'baseline_date', 'ear_code', 'tail_mark', 'coat', 'genotype', 'exit_date',
                 'exit_kind', 'species', 'strain', 'model_day0', 'treatment_day0')
DATE_FIELDS = {'arrival_date', 'birth_date', 'baseline_date', 'exit_date', 'model_day0', 'treatment_day0'}
FIELD_LABELS = {'arrival_date': '入房日期', 'birth_date': '出生日期', 'model_day0': '造模 Day 0',
                'treatment_day0': '治疗 Day 0', 'baseline_date': '测量基线体重日期', 'exit_date': '退出日期',
                'baseline_weight_g': '基线体重', 'arrival_age_weeks': '到房周龄'}


def room_view(state, today=None):
    from animal_room_operations import project_schedules
    from colony_view import project_colony

    result = base_view(state, beijing_time(today).date().isoformat())
    project_schedules(state, result)
    project_colony(state, result)
    return result


@lru_cache(maxsize=3)
def _native_columns(table):
    descriptors = load_schema()['modules']['animal']['variants']['study']['tables']
    columns = next(t['columns'] for t in descriptors if t['key'] == table)
    return tuple(column['key'] for column in columns)


def _native_row(table, values, row_id=None):
    row = {key: '' if values.get(key) is None else str(values[key]) for key in _native_columns(table)}
    row['row_id'] = row_id or values.get('row_id') or unique_id('ROW')
    return row


class RoomEdit:
    """Copy only the room, touched study tables, and touched inventory collections."""
    def __init__(self, state, now=None):
        self.state = state
        self.now = beijing_time(now)
        self.today = self.now.date().isoformat()
        self.view = room_view(state, self.today)
        self.cages = {c['id']: c for c in self.view['cages']}
        self.members = {m['key']: m for c in self.cages.values() for m in c['members']}
        self.room = deepcopy(state.get('animal_room') or {})
        for field in ('cages', 'stock', 'enrolled_keys'):
            self.room.setdefault(field, {})
        self.room.setdefault('moves', [])
        self._original = study_records(state)
        self._studies = {}
        self._record_updates = {}
        self._record_additions = {}
        self._rows = {}
        self._extra = {}
        self._touched_animals = {}
        self._last_move = {}
        self._last_assignment = {}
        for move in self.room['moves']:
            key, when = move.get('key'), move.get('date', '')
            self._last_assignment[key] = max(when, self._last_assignment.get(key, ''))
            if move.get('kind') in ('move', 'allocation', 'colony_route') and move.get('from_cage_id') != move.get('to_cage_id'):
                self._last_move[key] = max(when, self._last_move.get(key, ''))

    def extra(self, name, default_factory=list):
        if name not in self._extra:
            self._extra[name] = deepcopy(self.state[name]) if name in self.state else default_factory()
        return self._extra[name]

    def add_lab_record(self, record):
        key = record['id']
        if key in self._record_additions or any(r['id'] == key for r in self.state.get('lab_records', [])):
            raise ValueError('新实验记录的编号重复')
        self._record_additions[key] = deepcopy(record)

    def update_lab_record(self, record):
        key = record['id']
        if not any(r['id'] == key for r in self.state.get('lab_records', [])):
            raise ValueError('待更新的实验记录不存在')
        self._record_updates[key] = deepcopy(record)

    def study(self, study_id):
        if study_id not in self._original:
            raise ValueError('所选动物实验不存在或已合并')
        if study_id not in self._studies:
            original = self._original[study_id]
            study = {**original, 'tables': deepcopy(original.get('tables') or {})}
            for table in ('animals', 'observations', 'specimens'):
                study['tables'].setdefault(table, [])
            self._studies[study_id] = study
            self._rows[study_id] = {roster_id(study_id, row): row for row in study['tables']['animals']}
        return self._studies[study_id]

    def animal(self, key):
        member = self.members.get(key)
        if member is None:
            raise ValueError('所选个体不存在')
        if member['study_id']:
            study_id = member['study_id']
            self.study(study_id)
            row = self._rows[study_id].get(member['row_id'])
            if row is None:
                raise ValueError('动物个体的原始行已更改')
            if not row.get('row_id'):
                row['row_id'] = member['row_id']
        else:
            row = self.room['stock'].get(key)
            if row is None:
                raise ValueError('库存个体已入组或不在当前笼位')
        self._touched_animals[key] = row
        return row

    def _append(self, key, table, values):
        member = self.members.get(key)
        if not member:
            raise ValueError('所选个体不存在')
        row = _native_row(table, {**values, 'animal_id': member['animal_id']})
        if member['study_id']:
            self.study(member['study_id'])['tables'][table].append(row)
        else:
            self.animal(key).setdefault(table, []).append(row)
        return row

    def append_observation(self, key, row):
        return self._append(key, 'observations', row)

    def append_specimen(self, key, row):
        return self._append(key, 'specimens', row)

    def validate_cage_date(self, key, on_date):
        if self._last_move.get(key, '') > on_date:
            raise ValueError('所选日期早于该个体最近一次实际转笼')

    def _validate_exits(self):
        for key, row in self._touched_animals.items():
            prior = self.members[key]
            kind = normalize_exit_kind(row.get('exit_kind')) or normalize_exit_kind(row.get('status'))
            date = row.get('exit_date') or ''
            if (kind, date) == (prior['exit_kind'], prior['exit_date'] or ''):
                continue
            if prior['exited'] and not kind:
                raise ValueError('已经退出的个体不能恢复在笼状态，可撤销原退出登记')
            if not kind or not date:
                raise ValueError('请同时选择退出原因并填写实际退出日期')
            day(date, '退出日期', latest=self.today)
            events = [prior.get('birth_date'), prior.get('arrival_date'), prior.get('baseline_date'),
                      self._last_move.get(key)]
            events.extend(item['observed_on'] for item in prior['observations'])
            events.extend(item.get('collected_on') for item in prior['specimens'])
            if any(valid_day(item) and item > date for item in events):
                raise ValueError('退出日期不能早于已有的入房、体重、观察、转笼或取材记录')
            if self.room.get('colony'):
                from colony import record_native_exit
                record_native_exit(self, key, date)

    def validate(self):
        self._validate_exits()
        names = set()
        for row in self.room['stock'].values():
            location = (row.get('cage_id'), _identifier(row.get('animal_id')))
            if location in names:
                raise ValueError(f'同一库存笼的动物编号不能重复：{row["animal_id"]}')
            names.add(location)
        for study in self._studies.values():
            tables = study['tables']
            for table, rows in tables.items():
                if len(rows) > 2000:
                    raise ValueError('一张动物实验表最多保存 2000 行')
                row_ids = [r.get('row_id') for r in rows if r.get('row_id')]
                if len(row_ids) != len(set(row_ids)):
                    raise ValueError('动物实验表存在重复的稳定行编号')
                for row in rows:
                    # Older partial drafts can predate a column in the ordinary editor.
                    row.setdefault('animal_id', '')
                    if table == 'observations':
                        row.setdefault('weight_g', '')
                    elif table == 'specimens':
                        row.setdefault('sample_id', '')
                        row.setdefault('row_id', '')
            validate_animal_tables(tables, study.get('status', 'draft'))

    def finish(self):
        self.validate()
        updated = {}
        for study_id, study in self._studies.items():
            if study['tables'] != self._original[study_id].get('tables'):
                study['version'] = self._original[study_id].get('version', 0) + 1
                study['updated_at'] = self.now.isoformat()
                updated[study_id] = study
        patch = {'animal_room': self.room, **self._extra}
        if set(updated).intersection(self._record_updates):
            raise ValueError('同一实验记录不能同时由两种方式更新')
        if updated or self._record_additions or self._record_updates:
            replacements = {**self._record_updates, **updated}
            records = [replacements.get(record['id'], record) for record in self.state.get('lab_records', [])]
            patch['lab_records'] = records + list(self._record_additions.values())
        self.state.update(patch)
        return list(updated)


def _fields(payload, names, today):
    values = {}
    for field in names:
        if field not in payload:
            continue
        value = payload[field]
        if value is None or value == '':
            values[field] = ''
        elif field in DATE_FIELDS:
            values[field] = day(value, FIELD_LABELS[field], latest=today)
        elif field in ('arrival_age_weeks', 'baseline_weight_g'):
            values[field] = digits(numeric(value, FIELD_LABELS[field], positive=field == 'baseline_weight_g'))
        else:
            values[field] = cleaned(value, FIELD_LABELS.get(field, '登记字段'), 200)
    return values


def _meta(cage):
    return {**{k: cage.get(k) or '' for k in CAGE_FIELDS}, 'id': cage['id'], 'code': cage['raw_code'],
            'stage': '' if cage.get('stage_unspecified') else cage['stage']}


def _require_cage(edit, value):
    cage = edit.cages.get(cleaned(value, '笼位编号', 500))
    if not cage:
        raise ValueError('所选笼位不存在')
    return cage


def _require_open(cage):
    if not cage['editable']:
        raise ValueError('所选笼位或关联实验已归档、结束或取消')


def _compatible(member, cage, *, colony_route=False):
    for field, label in (('species', '物种'), ('strain', '品系')):
        before = _identifier(member.get(field))
        after = _identifier(cage.get(field))
        if before and after and before != after:
            raise ValueError(f'动物的{label}与目标笼的{label}不一致')
    if member['study_id'] and member['study_id'] != cage['study_id']:
        if not colony_route or cage['study_id']:
            raise ValueError('已入组个体请从繁育分流登记返回，不能直接转出或更换实验')


def _new_animal(edit, cage, fields):
    study_id = cage.get('study_id') or ''
    row = _native_row('animals', {**fields, 'cage': cage['raw_code']})
    if study_id:
        edit.study(study_id)['tables']['animals'].append(row)
        key = study_id + '|' + row['row_id']
    else:
        key = unique_id('STOCK')
        edit.room['stock'][key] = {**row, 'cage_id': cage['id'], 'observations': [], 'specimens': []}
    return key


def _set_exit(row, fields, prior, today):
    if prior and not any(field in fields for field in ('exit_kind', 'exit_date', 'status')):
        return
    if prior and prior['exited'] and 'exit_kind' in fields and not fields['exit_kind']:
        raise ValueError('已经退出的个体不能恢复在笼状态，可撤销原退出登记')
    if 'exit_kind' in fields and fields['exit_kind']:
        kind = normalize_exit_kind(fields['exit_kind'])
        if not kind:
            raise ValueError('请选择有效的个体退出原因')
        if fields.get('status') and normalize_exit_kind(fields['status']) != kind:
            raise ValueError('个体状态与退出原因不一致')
    elif 'status' in fields:
        kind = normalize_exit_kind(fields['status'])
    else:
        kind = normalize_exit_kind(row.get('exit_kind')) or normalize_exit_kind(row.get('status'))
    exit_date = row.get('exit_date') or ''
    if prior and prior['exited'] and not kind:
        raise ValueError('已经退出的个体不能恢复在笼状态，可撤销原退出登记')
    if kind or exit_date:
        unchanged = prior and kind == prior['exit_kind'] and exit_date == (prior['exit_date'] or '')
        if not unchanged:
            if not kind or not exit_date:
                raise ValueError('请同时选择退出原因并填写实际退出日期')
            day(exit_date, '退出日期', latest=today)
            if any(value and value > exit_date for value in (row.get('birth_date'), row.get('arrival_date'),
                                                             row.get('baseline_date'))):
                raise ValueError('退出日期不能早于已登记的出生、入房或基线日期')
        row['exit_kind'] = kind
        if kind:
            row['status'] = EXIT_LABELS[kind]


def _check_animal_fields(row, cage):
    if not _identifier(row.get('animal_id')):
        raise ValueError('请填写动物编号')
    arrival = row.get('arrival_date') or cage.get('arrival_date')
    birth = row.get('birth_date')
    if birth and arrival and birth > arrival:
        raise ValueError('出生日期不能晚于入房日期')
    if row.get('arrival_age_weeks') not in (None, '') and not arrival and not birth:
        raise ValueError('按到房周龄推算年龄时请填写入房日期')
    if row.get('baseline_date') and not row.get('baseline_weight_g'):
        raise ValueError('登记基线日期时请填写对应的基线体重')
    if row.get('baseline_date') and birth and row['baseline_date'] < birth:
        raise ValueError('基线体重日期不能早于出生日期')
    value = normalized_species(row.get('species'))
    if value:
        row['species'] = value
        if cage.get('species') and _identifier(cage['species']) != _identifier(value):
            raise ValueError('动物物种与笼位物种不一致')


def _save_animal(edit, payload):
    cage = _require_cage(edit, payload.get('cage_id'))
    _require_open(cage)
    fields = _fields(payload, ANIMAL_FIELDS, edit.today)
    key = cleaned(payload.get('key'), '动物稳定编号', 500)
    if not key:
        row = {**fields, 'group': fields.get('group', cage['group']),
               'status': fields.get('status') or '正常'}
        _set_exit(row, fields, None, edit.today)
        _check_animal_fields(row, cage)
        key = _new_animal(edit, cage, row)
    else:
        member = edit.members.get(key)
        if not member or member['cage_id'] != cage['id']:
            raise ValueError('该个体已更换笼位或不存在')
        row = edit.animal(key)
        old_id = row['animal_id']
        from colony import keep_legacy_genotype
        keep_legacy_genotype(edit, member, fields)
        row.update(fields)
        _set_exit(row, fields, member, edit.today)
        _check_animal_fields(row, cage)
        if 'group' in fields and member['active'] and fields['group'] != member['group']:
            _trace(edit, member, cage, fields['group'], edit.today, 'regroup', unique_id('GROUP'))
        if old_id != row['animal_id']:
            study_id = member['study_id']
            tables = edit.study(study_id)['tables'] if study_id else row
            for table in ('observations', 'specimens'):
                for other in tables.get(table, []):
                    if _identifier(other.get('animal_id')) == _identifier(old_id):
                        other['animal_id'] = row['animal_id']
    return {'cage_id': cage['id'], 'key': key}


def _enroll(edit, member, row, study_id):
    old = edit.room['stock'][member['key']]
    study = edit.study(study_id)
    roster_table = study['tables']['animals']
    aliases = edit.room['enrolled_keys']
    departures = edit.room.get('study_departures', {})
    prefix = study_id + '|'
    native = next((n for n, d in departures.items() if d['key'] == member['key'] and n.startswith(prefix)), '')
    if native:
        rid = native[len(prefix):]
        roster = edit._rows[study_id].get(rid)
        if roster is None:
            raise ValueError('该个体的历史实验原始行无法核对')
        old_label = _identifier(roster['animal_id'])
        # Reactivate the same animal within this study; retain its original study context.
        values = _native_row('animals', row, rid)
        for field in ('model_day0', 'treatment_day0', 'source', 'notes'):
            values[field] = roster.get(field, '') or values[field]
        roster.update(values)
        for table in ('observations', 'specimens'):
            for item in study['tables'][table]:
                if _identifier(item.get('animal_id')) == old_label:
                    item['animal_id'] = roster['animal_id']
        del departures[native]
    else:
        rid = old['row_id'] if old['row_id'] not in edit._rows[study_id] else unique_id('ROW')
        roster = _native_row('animals', row, rid)
        roster_table.append(roster)
        edit._rows[study_id][rid] = roster
        aliases[study_id + '|' + rid] = member['key']
    for table in ('observations', 'specimens'):
        rows = [_native_row(table, {**item, 'animal_id': roster['animal_id']}) for item in old.get(table, [])]
        study['tables'][table].extend(rows)
        if table == 'specimens' and any(r.get('frozen_batch_id') for r in rows):
            from animal_room_specimens import bind_stock_lots
            bind_stock_lots(edit, member['key'], study_id, roster['row_id'], rows)
    del edit.room['stock'][member['key']]


def _unenroll(edit, member, target, group, on_date, operation_id):
    original = edit._original[member['study_id']]['tables']['animals']
    row = next(r for r in original if roster_id(member['study_id'], r) == member['row_id'])
    # Keep ANIM data and snapshots at their source. The stock row starts its own observation and sample ledger.
    stock = _native_row('animals', row, member['row_id'])
    for field in ('species', 'strain', 'coat', 'genotype', 'arrival_date'):
        stock[field] = stock[field] or member.get(field) or ''
    for field in ('model_day0', 'treatment_day0', 'source', 'notes'):
        stock[field] = ''
    stock.update(exit_kind='', exit_date='')
    if normalize_exit_kind(stock['status']):
        stock['status'] = ''
    stock.update(cage=target['raw_code'], cage_id=target['id'], group=group, observations=[], specimens=[])
    key = member['key']
    edit.room['stock'][key] = stock
    departures = edit.room.setdefault('study_departures', {})
    departures[member['study_id'] + '|' + member['row_id']] = {
        'key': key, 'date': on_date, 'from_cage_id': member['cage_id'], 'to_cage_id': target['id'],
        'operation_id': operation_id}


def _trace(edit, member, destination, group, date, kind, operation_id, data=None):
    src = edit.cages[member['cage_id']]
    item = {'id': unique_id('MOVE'), 'operation_id': operation_id, 'kind': kind, 'date': date,
            'key': member['key'], 'animal_id': member['animal_id'], 'from_cage_id': src['id'],
            'from_cage_code': src['code'], 'from_group': member['group'], 'from_study_id': member['study_id'],
            'to_cage_id': destination['id'], 'to_cage_code': destination['code'], 'to_group': group,
            'to_study_id': destination.get('study_id') or '', 'recorded_at': edit.now.isoformat()}
    edit.room['moves'].append({**item, **(data or {})})


def _save_cage(edit, payload):
    cid = cleaned(payload.get('id'), '笼位编号', 500)
    prior = _require_cage(edit, cid) if cid else None
    if prior and prior['study_status'] in CLOSED_STUDIES:
        raise ValueError('已完成或取消的动物实验笼卡只读')
    fields = _fields(payload, CAGE_FIELDS, edit.today)
    meta = dict(edit.room['cages'].get(cid) or (_meta(prior) if prior else {}))
    meta.update(fields)
    meta['id'] = cid or unique_id('CAGE')
    keep_unknown_stage = bool(prior and prior.get('stage_unspecified') and not fields.get('stage'))
    meta['stage'] = meta.get('stage') or ('' if keep_unknown_stage else 'acclimation')
    meta['study_id'] = meta.get('study_id') or ''
    from colony import validate_cage_purpose
    meta['purpose'] = validate_cage_purpose(edit, prior, meta, fields)
    meta.pop('virtual', None)
    if not _identifier(meta.get('code')):
        raise ValueError('请填写笼号')
    if meta['stage'] not in STAGES and not keep_unknown_stage:
        raise ValueError('笼位实验阶段无效')
    if 'species' in fields and fields['species']:
        meta['species'] = normalized_species(fields['species'])
        if meta['species'] not in ('小鼠', '大鼠') and (not prior or meta['species'] != prior['species']):
            raise ValueError('请选择小鼠或大鼠')
    code_key = _identifier(meta['code'])
    for cage in edit.cages.values():
        if cage['id'] != meta['id'] and cage['study_id'] == meta['study_id'] and _identifier(cage['raw_code']) == code_key:
            raise ValueError('同一动物实验或库存中已有相同笼号，请编辑已有笼位')
    study = edit._original.get(meta['study_id'], {})
    changed_study = meta['study_id'] != (prior['study_id'] if prior else '')
    if meta['study_id'] and not study:
        raise ValueError('关联动物实验不存在或已合并')
    if changed_study and study.get('status') in CLOSED_STUDIES:
        raise ValueError('不能向已结束或取消的实验分配笼位')
    if changed_study and prior and prior['study_id'] and (prior['members'] or prior.get('historical_members')):
        raise ValueError('已经有个体记录的实验笼不能更换关联实验')
    study_species = normalized_species(study.get('data', {}).get('species'))
    if study_species and meta.get('species') and _identifier(meta['species']) != _identifier(study_species):
        raise ValueError('笼位物种与所选实验物种不一致')
    destination = {**meta, 'raw_code': meta['code'], 'species': meta.get('species') or study_species,
                   'strain': meta.get('strain') or study.get('data', {}).get('strain', '')}
    edit.room['cages'][meta['id']] = meta
    group_changed = 'group' in fields and (not prior or fields['group'] != prior['group'])
    operation_id = unique_id('ENROLL')
    for member in (prior or {}).get('members', []):
        enroll = bool(meta['study_id'] and not member['study_id'] and changed_study)
        recode = prior['raw_code'] != meta['code']
        regroup = member['active'] and 'group' in fields and (
            enroll or (group_changed and member['group'] in ('', prior['group'])))
        # Explicitly moving the whole cage to a new cohort or species must preserve its residents' identities.
        if enroll:
            _compatible(member, destination)
        elif any(field in fields for field in ('species', 'strain')):
            # A cage-level correction changes inherited defaults. Explicit individual data is retained.
            _compatible({**member['overrides'], 'study_id': member['study_id']}, destination)
        if enroll or recode or regroup:
            row = edit.animal(member['key'])
            row['cage'] = meta['code']
            if regroup:
                row['group'] = fields['group']
            if enroll:
                _enroll(edit, member, row, meta['study_id'])
                _trace(edit, member, destination, row.get('group', ''), edit.today, 'enrollment', operation_id)
            elif regroup and row['group'] != member['group']:
                _trace(edit, member, destination, row['group'], edit.today, 'regroup', operation_id)
    return {'cage_id': meta['id'], 'study_id': meta['study_id']}


def _save_thresholds(edit, payload):
    values = dict(edit.view['thresholds'])
    for field in DEFAULT_THRESHOLDS:
        if field in payload:
            number = numeric(payload[field], '伦理预警阈值', positive=True)
            if field.startswith('loss_') and number > 100:
                raise ValueError('减重阈值不能超过 100%')
            values[field] = float(number)
    if values['volume_yellow'] >= values['volume_red'] or values['loss_yellow'] >= values['loss_red']:
        raise ValueError('黄色预警阈值必须低于对应的红色阈值')
    edit.room['thresholds'] = values
    return {'thresholds': values}


def _selected(edit, payload, date):
    members = []
    source = cleaned(payload.get('cage_id'), '来源笼位', 500)
    for key in identifiers(payload.get('keys'), '动物个体'):
        member = edit.members.get(key)
        if not member or not member['active'] or (source and source != member['cage_id']):
            raise ValueError('所选个体已退出、转笼或不在可操作的笼位')
        if any(value and value > date for value in (member['birth_date'], member['arrival_date'])):
            raise ValueError('分配日期不能早于出生或到房日期')
        if edit._last_assignment.get(key, '') > date:
            raise ValueError('分配日期不能早于已有的转笼或分组记录')
        members.append(member)
    return members


def _assignment(edit, member, target, group, on_date, *, colony_route=False):
    _require_open(target)
    _compatible(member, target, colony_route=colony_route)
    if member['study_id'] and not target['study_id']:
        from colony_route_risks import validate_study_departure
        validate_study_departure(member, on_date, edit.today)
    if not colony_route:
        from colony_route_risks import require_breeder_clearance
        require_breeder_clearance(edit, member, target['purpose'])
    return {'key': member['key'], 'animal_id': member['animal_id'], 'from_cage_id': member['cage_id'],
            'from_cage_code': edit.cages[member['cage_id']]['code'], 'cage_id': target['id'],
            'cage_code': target['code'], 'group': group}


def _rank(seed, *values):
    return hashlib.sha256('\0'.join((seed, *values)).encode('utf-8')).digest()


def _allocation(edit, payload, members, date):
    targets = payload.get('targets')
    if not isinstance(targets, list) or not 2 <= len(targets) <= len(members):
        raise ValueError('分层分组至少需要两个目标笼，且每个目标笼至少分配一只动物')
    destinations = []
    for item in targets:
        if not isinstance(item, dict):
            raise ValueError('请填写每个目标笼及其组别')
        cage = _require_cage(edit, item.get('cage_id'))
        _require_open(cage)
        group = cleaned(item.get('group'), '目标分组', 200)
        if not group:
            raise ValueError('每个目标笼必须填写实验分组')
        destinations.append((cage, group))
    if len({c['id'] for c, _ in destinations}) != len(destinations):
        raise ValueError('目标笼不能重复')
    seed = cleaned(payload.get('seed'), '随机种子', 200)
    if not seed:
        raise ValueError('请填写可复核的随机种子')
    metric = payload.get('metric')
    if metric not in ('weight', 'volume'):
        raise ValueError('请选择体重或肿瘤体积作为分层指标')
    measured = []
    for member in members:
        value, observed = metric_value(member, metric, date)
        if value is None:
            raise ValueError(f'{member["animal_id"]} 缺少截至分配日期的所选指标，无法分层')
        measured.append((value, _rank(seed, 'animal', member['key']), member, observed))
    measured.sort(key=lambda item: (item[0], item[1], item[2]['key']))
    rows = []
    size = len(destinations)
    for pos in range(0, len(measured), size):
        # One random permutation of the target cages per adjacent metric stratum.
        order = sorted(destinations, key=lambda dest: _rank(seed, 'block', str(pos // size), dest[0]['id'], dest[1]))
        for (value, _, member, observed), (target, group) in zip(measured[pos:pos + size], order):
            row = _assignment(edit, member, target, group, date)
            rows.append({**row, 'metric_value': value, 'metric_date': observed, 'stratum': pos // size + 1})
    return {'assignments': rows, 'date': date, 'metric': metric, 'seed': seed, 'method': '按指标排序后区组随机'}


def _prepare_moves(edit, payload):
    date = day(payload.get('date'), '实际分配日期', latest=edit.today)
    members = _selected(edit, payload, date)
    from colony import validate_general_move
    validate_general_move(edit, [m['key'] for m in members])
    if payload['op'] == 'allocation':
        return _allocation(edit, payload, members, date)
    cage = _require_cage(edit, payload.get('to_cage_id'))
    if any(member['cage_id'] == cage['id'] for member in members):
        raise ValueError('转笼的来源和目标不能是同一笼')
    explicit = cleaned(payload.get('group'), '目标组别', 200) if 'group' in payload else None
    rows = [_assignment(edit, member, cage, explicit if explicit is not None else (cage['group'] or member['group']), date)
            for member in members]
    return {'assignments': rows, 'date': date}


def _apply_moves(edit, payload, plan):
    operation_id = unique_id('ALLOC' if payload['op'] == 'allocation' else 'MOVESET')
    for assign in plan['assignments']:
        member = edit.members[assign['key']]
        source = edit.cages[member['cage_id']]
        target = edit.cages[assign['cage_id']]
        if member['study_id'] and not target['study_id']:
            _unenroll(edit, member, target, assign['group'], plan['date'], operation_id)
            _trace(edit, member, target, assign['group'], plan['date'], payload['op'], operation_id)
            continue
        row = edit.animal(member['key'])
        if member['cage_id'] != target['id']:
            if source['is_virtual'] and source['id'] not in edit.room['cages']:
                edit.room['cages'][source['id']] = {**_meta(source), 'virtual': True}
            for field in INHERITED_FIELDS:
                if not row.get(field) and member.get(field):
                    row[field] = member[field]
        row['cage'] = target['raw_code']
        row['group'] = assign['group']
        if not member['study_id']:
            if target['study_id']:
                _enroll(edit, member, row, target['study_id'])
            else:
                row['cage_id'] = target['id']
        details = {k: plan[k] for k in ('metric', 'seed', 'method') if k in plan}
        details.update({k: assign[k] for k in ('metric_value', 'metric_date', 'stratum') if k in assign})
        _trace(edit, member, target, row['group'], plan['date'], payload['op'], operation_id, details)
    return operation_id


def apply_room_command(state, payload, now=None):
    if not isinstance(payload, dict) or not isinstance(payload.get('op'), str):
        raise ValueError('请指定动物房操作')
    edit = RoomEdit(state, now)
    op = payload['op']
    handlers = {'animal_save': _save_animal, 'cage_save': _save_cage, 'thresholds': _save_thresholds}
    if op in handlers:
        result = handlers[op](edit, payload)
    elif op.startswith('colony_pcr_'):
        from colony_genotyping import apply_operation
        result = apply_operation(edit, payload)
    elif op.startswith('colony_'):
        from colony import apply_operation
        result = apply_operation(edit, payload)
    elif op in ('move', 'allocation'):
        result = _prepare_moves(edit, payload)
        result['operation_id'] = _apply_moves(edit, payload, result)
    else:
        from animal_room_operations import apply_operation
        result = apply_operation(edit, payload)
    changed = edit.finish()
    return {'op': op, **result, 'study_ids': changed,
            'study_versions': {sid: edit._studies[sid]['version'] for sid in changed}}


def preview_command(state, payload, today=None):
    if not isinstance(payload, dict):
        raise ValueError('请指定待预览的操作')
    if payload.get('op') == 'colony_pcr_apply':
        from colony_genotyping import preview_writeback
        return preview_writeback(RoomEdit(state, today), payload)
    if payload.get('op') == 'colony_route':
        from colony import preview_route
        return preview_route(RoomEdit(state, today), payload)
    if payload.get('op') == 'dose':
        from animal_room_operations import preview_dose
        return preview_dose(state, payload, beijing_time(today).date().isoformat())
    if payload.get('op') not in ('allocation', 'move'):
        raise ValueError('该动物房操作不支持预览')
    edit = RoomEdit(state, today)
    plan = _prepare_moves(edit, payload)
    _apply_moves(edit, payload, plan)
    edit.validate()
    return plan
