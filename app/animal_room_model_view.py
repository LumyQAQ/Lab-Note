"""Read-only projection of physical cages and the notebook's authoritative ANIM rows."""
from collections import defaultdict
from copy import deepcopy
from datetime import date, datetime
from decimal import Decimal, DecimalException
from hashlib import sha256
from math import isfinite
from zoneinfo import ZoneInfo

from animal_records import _identifier

TZ = ZoneInfo('Asia/Shanghai')
DEFAULT_THRESHOLDS = {'volume_yellow': 1500, 'volume_red': 2000, 'diameter_red': 20,
                      'loss_yellow': 15, 'loss_red': 20}
STAGES = ('acclimation', 'model', 'treatment', 'followup', 'archived')
CLOSED_STUDIES = {'completed', 'cancelled'}
CAGE_FIELDS = ('code', 'rack', 'species', 'strain', 'study_id', 'group', 'stage', 'arrival_date',
               'model_day0', 'treatment_day0', 'coat', 'genotype', 'purpose')
INHERITED_FIELDS = ('species', 'strain', 'coat', 'genotype', 'arrival_date', 'model_day0', 'treatment_day0')
EXIT_LABELS = {'death': '死亡', 'euthanasia': '已安乐死', 'endpoint': '实验终点', 'withdrawal': '脱组',
               'transfer': '转出', 'censored': '删失'}
EXIT_ALIASES = {
    'death': ('死亡', '已死亡', '自然死亡', '意外死亡', 'dead', 'died'),
    'euthanasia': ('安乐死', '已安乐死', '处死', '已处死', 'euthanized', 'euthanised'),
    'endpoint': ('终点', '已达终点', '到达终点', '达到终点', '实验终点', '人道终点', '已终点'),
    'withdrawal': ('退出', '已退出', '脱组', '已脱组', '移出', '已移出', '淘汰', '已淘汰', 'withdrawn', 'removed'),
    'transfer': ('转出', '已转出', '转移出组', 'transferred'),
    'censored': ('删失', '删失/失访', '失访', '失踪', 'lost'),
}
_EXIT_KINDS = {label: kind for kind, aliases in EXIT_ALIASES.items() for label in (kind, *aliases)}


def normalize_exit_kind(value):
    """Return a canonical disposition or '' for a nonterminal free-text roster status."""
    return _EXIT_KINDS.get(_identifier(value), '')


def normalized_species(value):
    name = value.strip() if isinstance(value, str) else ''
    return {'mouse': '小鼠', 'mice': '小鼠', 'mus musculus': '小鼠', 'rat': '大鼠',
            'rats': '大鼠', 'rattus norvegicus': '大鼠'}.get(_identifier(name), name)


def valid_day(value):
    if not isinstance(value, str) or len(value) != 10:
        return None
    try:
        parsed = date.fromisoformat(value)
        return value if parsed.isoformat() == value else None
    except ValueError:
        return None


def beijing_time(value):
    if value is None:
        return datetime.now(TZ)
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            raise ValueError('请使用有效的本地日期或带时区的时间') from None
    if isinstance(value, datetime):
        return value.astimezone(TZ) if value.tzinfo else value.replace(tzinfo=TZ)
    if isinstance(value, date):
        return datetime.combine(value, datetime.min.time(), tzinfo=TZ)
    raise ValueError('日期格式无效')


def finite_number(value, *, positive=False):
    if isinstance(value, bool) or value is None or value == '' or len(str(value)) > 100:
        return None
    try:
        number = Decimal(str(value).strip())
        result = float(number)
        if not number.is_finite() or not isfinite(result) or number < 0 or (positive and number <= 0):
            return None
        if number and result == 0:
            return None
        return result
    except (DecimalException, ValueError, OverflowError):
        return None


def _short_hash(*parts):
    return sha256('\0'.join(parts).encode('utf-8')).hexdigest()[:24]


def virtual_id(study_id, code):
    return 'LEGACY-' + _short_hash(study_id, _identifier(code))


def roster_id(study_id, row):
    return row.get('row_id') or 'ROW-LEGACY-' + _short_hash(study_id, _identifier(row.get('animal_id')))


def study_records(state):
    return {record['id']: record for record in state.get('lab_records', [])
            if record.get('type') == 'animal' and record.get('variant') == 'study'
            and record.get('id') and not record.get('merged_into')}


def _cage(meta, studies, is_virtual=False):
    study = studies.get(meta.get('study_id'), {})
    data = study.get('data', {})
    result = {field: meta.get(field, '') for field in CAGE_FIELDS}
    stage = meta.get('stage') or ('archived' if study.get('status') in CLOSED_STUDIES else 'acclimation')
    result.update(id=meta['id'], is_virtual=is_virtual, code=meta.get('code') or '未分笼',
                  raw_code=meta.get('code', ''), stage=stage,
                  purpose=meta.get('purpose') or ('study' if meta.get('study_id') else 'stock'),
                  stage_unspecified=not meta.get('stage') and study.get('status') not in CLOSED_STUDIES,
                  study_title=study.get('title', ''),
                  study_status=study.get('status', ''), species=normalized_species(meta.get('species') or data.get('species')),
                  strain=meta.get('strain') or data.get('strain', ''), members=[], historical_members=[], cycle=None,
                  editable=stage != 'archived' and study.get('status') not in CLOSED_STUDIES,
                  groups=[], alert={'level': 'none', 'reasons': []})
    for field in ('arrival_date', 'model_day0', 'treatment_day0'):
        result[field] = valid_day(result[field])
    return result


def _as_of_rows(rows, today):
    return sorted((dict(row) for row in rows if valid_day(row.get('observed_on')) and row['observed_on'] <= today),
                  key=lambda row: row['observed_on'])


def latest_values(rows, day, fields):
    latest = {}
    for row in reversed(rows):
        if row['observed_on'] > day:
            continue
        for field in fields:
            if field not in latest:
                value = finite_number(row.get(field), positive=field == 'weight_g')
                if value is not None:
                    latest[field] = value, row['observed_on']
        if len(latest) == len(fields):
            break
    return latest


def metric_value(member, metric, day):
    field = 'weight_g' if metric == 'weight' else 'tumor_volume_mm3'
    latest = latest_values(member['observations'], day, (field,)).get(field, (None, None))
    baseline_day = member.get('baseline_date')
    if field == 'weight_g' and member['baseline_weight_g'] is not None and baseline_day and baseline_day <= day:
        if latest[1] is None or latest[1] < baseline_day:
            return member['baseline_weight_g'], baseline_day
    return latest


def _elapsed(day, origin):
    if not day or not origin or origin > day:
        return None
    return (date.fromisoformat(day) - date.fromisoformat(origin)).days


def _alert(member, thresholds):
    reasons = []
    level = 'none'
    if member['active']:
        pairs = [('latest_volume_mm3', 'volume_yellow', 'volume_red', '肿瘤体积', 'mm³'),
                 ('weight_loss_percent', 'loss_yellow', 'loss_red', '较基线减重', '%')]
        for field, yellow, red, label, unit in pairs:
            value = member[field]
            if value is not None and value >= thresholds[yellow]:
                if value >= thresholds[red]:
                    level = 'red'
                elif level == 'none':
                    level = 'yellow'
                reasons.append(f'{label} {value:g} {unit}')
        lengths = [v for v in (member['latest_length_mm'], member['latest_width_mm']) if v is not None]
        if lengths and max(lengths) >= thresholds['diameter_red']:
            level = 'red'
            reasons.append(f'肿瘤径线 {max(lengths):g} mm')
    return {'level': level, 'reasons': reasons}


def _member(row, key, cage, study_id, row_id, observations, specimens, today, thresholds):
    raw = {field: row.get(field) or '' for field in INHERITED_FIELDS}
    effective = {field: raw[field] or cage.get(field) or '' for field in INHERITED_FIELDS}
    effective['species'] = normalized_species(effective['species'])
    for field in ('arrival_date', 'model_day0', 'treatment_day0'):
        effective[field] = valid_day(effective[field])
    birth = valid_day(row.get('birth_date'))
    arrival_age = finite_number(row.get('arrival_age_weeks'))
    baseline = finite_number(row.get('baseline_weight_g'), positive=True)
    baseline_date = valid_day(row.get('baseline_date'))
    status = row.get('status') or ''
    exit_date = valid_day(row.get('exit_date'))
    exit_kind = normalize_exit_kind(row.get('exit_kind')) or normalize_exit_kind(status)
    future_exit = bool(exit_date and exit_date > today)
    if future_exit:
        exit_kind, exit_date = '', None
    exited = bool(exit_kind or exit_date)
    visible_obs = _as_of_rows(observations, today)
    reference_day = exit_date if exited else today
    if not exited and not cage['editable']:
        followed = [row['observed_on'] for row in visible_obs]
        followed.extend(s['collected_on'] for s in specimens if valid_day(s.get('collected_on')) and s['collected_on'] <= today)
        if baseline_date and baseline_date <= today:
            followed.append(baseline_date)
        reference_day = max(followed, default=None)
    room_age = _elapsed(reference_day, effective['arrival_date'])
    birth_age = _elapsed(reference_day, birth)
    age_weeks = None
    if birth_age is not None:
        age_weeks = round(birth_age / 7, 1)
    elif not birth and room_age is not None and arrival_age is not None:
        age_weeks = round(arrival_age + room_age / 7, 1)
    member = {**effective, 'key': key, 'cage_id': cage['id'], 'study_id': study_id, 'row_id': row_id,
              'animal_id': row['animal_id'], 'group': row.get('group') or '', 'sex': row.get('sex') or '',
              'status': status, 'active': not exited and cage['editable'], 'exited': exited,
              'exit_kind': exit_kind, 'exit_label': EXIT_LABELS.get(exit_kind, ''), 'exit_date': exit_date,
              'birth_date': birth, 'arrival_age_weeks': arrival_age, 'age_weeks': age_weeks,
              'age_as_of': reference_day,
              'room_day': room_age + 1 if room_age is not None else None,
              'model_day': _elapsed(reference_day, effective['model_day0']),
              'treatment_day': _elapsed(reference_day, effective['treatment_day0']),
              'ear_code': row.get('ear_code') or '', 'tail_mark': row.get('tail_mark') or '',
              'baseline_weight_g': baseline, 'baseline_date': baseline_date, 'baseline_weight_date': baseline_date,
              'observations': visible_obs, 'specimens': [dict(s) for s in specimens],
              'overrides': raw, 'recorded_today': (baseline is not None and baseline_date == today) or
              any(r['observed_on'] == today for r in visible_obs)}
    latest = latest_values(visible_obs, exit_date or today, ('weight_g', 'tumor_volume_mm3', 'length_mm', 'width_mm'))
    member['latest_weight_g'], member['weight_date'] = latest.get('weight_g', (None, None))
    if baseline is not None and baseline_date and baseline_date <= (exit_date or today):
        if not member['weight_date'] or baseline_date > member['weight_date']:
            member['latest_weight_g'], member['weight_date'] = baseline, baseline_date
    member['latest_volume_mm3'], member['volume_date'] = latest.get('tumor_volume_mm3', (None, None))
    member['latest_length_mm'], member['length_date'] = latest.get('length_mm', (None, None))
    member['latest_width_mm'], member['width_date'] = latest.get('width_mm', (None, None))
    member['weight_loss_percent'] = None
    if baseline and member['latest_weight_g'] is not None and (not baseline_date or
            member['weight_date'] and member['weight_date'] >= baseline_date):
        weight = Decimal(str(member['latest_weight_g']))
        # Clip gains at zero for the loss threshold to avoid overflow on pathological legacy inputs.
        if weight >= Decimal(str(baseline)):
            member['weight_loss_percent'] = 0.
        else:
            member['weight_loss_percent'] = float((Decimal(str(baseline)) - weight) * 100 / Decimal(str(baseline)))
    member['alert'] = _alert(member, thresholds)
    return member


def base_view(state, today):
    room = state.get('animal_room') or {}
    studies = study_records(state)
    thresholds = {**DEFAULT_THRESHOLDS, **room.get('thresholds', {})}
    physical = room.get('cages', {})
    cages = {cid: _cage({**meta, 'id': cid}, studies, bool(meta.get('virtual')))
             for cid, meta in physical.items()}
    locations = {(meta.get('study_id', ''), _identifier(meta.get('code'))): cid for cid, meta in physical.items()}
    aliases = room.get('enrolled_keys', {})
    departures = room.get('study_departures', {})
    for study_id, study in studies.items():
        tables = study.get('tables') or {}
        observations, specimens = defaultdict(list), defaultdict(list)
        for row in tables.get('observations', []):
            observations[_identifier(row.get('animal_id'))].append(row)
        for row in tables.get('specimens', []):
            specimens[_identifier(row.get('animal_id'))].append(row)
        for row in tables.get('animals', []):
            label = _identifier(row.get('animal_id'))
            if not label:
                continue
            row_id = roster_id(study_id, row)
            native = study_id + '|' + row_id
            departure = departures.get(native)
            code = str(row.get('cage') or '').strip()
            cid = (departure or {}).get('from_cage_id') or locations.get((study_id, _identifier(code))) or virtual_id(study_id, code)
            if cid not in cages:
                cages[cid] = _cage({'id': cid, 'code': code, 'study_id': study_id}, studies, True)
            cage = cages[cid]
            member = _member(row, aliases.get(native, native), cage, study_id, row_id, observations[label],
                             specimens[label], today, thresholds)
            if departure:
                member.update(active=False, membership_ended_on=departure['date'], departure=deepcopy(departure))
                member['alert'] = {'level': 'none', 'reasons': []}
                cage['historical_members'].append(member)
            else:
                cage['members'].append(member)
    for key, row in room.get('stock', {}).items():
        cid = row.get('cage_id')
        if cid in cages and _identifier(row.get('animal_id')):
            cages[cid]['members'].append(_member(row, key, cages[cid], '', row['row_id'],
                                                 row.get('observations', []), row.get('specimens', []), today, thresholds))
    totals = {'active_cages': 0, 'active_animals': 0, 'treatment_cages': 0, 'alert_animals': 0, 'due_tasks': 0}
    for cage in cages.values():
        for counter, field in (('room_day', 'arrival_date'), ('model_day', 'model_day0'),
                               ('treatment_day', 'treatment_day0')):
            elapsed = _elapsed(today, cage[field]) if cage['editable'] else None
            cage[counter] = elapsed + 1 if counter == 'room_day' and elapsed is not None else elapsed
        residents = cage['members']
        active = [member for member in residents if member['active']]
        groups = list(dict.fromkeys(m['group'] for m in active or residents if m['group']))
        cage['groups'] = groups
        if not cage['group'] and len(groups) == 1:
            cage['group'] = groups[0]
        alerts = [m for m in active if m['alert']['level'] != 'none']
        if alerts:
            cage['alert'] = {'level': 'red' if any(m['alert']['level'] == 'red' for m in alerts) else 'yellow',
                             'reasons': [m['animal_id'] + ' · ' + '、'.join(m['alert']['reasons']) for m in alerts]}
        cage['active_count'] = len(active)
        totals['active_cages'] += bool(active)
        totals['active_animals'] += len(active)
        totals['treatment_cages'] += bool(active and cage['stage'] == 'treatment')
        totals['alert_animals'] += len(alerts)
    return {'revision': state.get('revision', 0), 'today': today, 'thresholds': thresholds, 'summary': totals,
            'cages': sorted(cages.values(), key=lambda c: (c['rack'], c['code'], c['study_id'], c['id'])),
            'tasks': [], 'moves': deepcopy(room.get('moves', [])),
            'studies': [{'id': key, 'title': s.get('title', ''), 'status': s.get('status', ''),
                         'version': s.get('version', 0), **{name: s.get('data', {}).get(name, '')
                         for name in ('species', 'strain', 'model', 'approval_id', 'operator')}}
                        for key, s in studies.items()]}
