"""Colony catalog, dated calls and disposition, all inside the native room transaction."""
from collections import defaultdict
from copy import deepcopy
import re

from animal_records import _identifier
from animal_room_inputs import cleaned, day, identifiers, numeric, unique_id
from colony_view import PURPOSES, SETTINGS, end_of_cohousing, genotype_label


DEFAULT_ALLELES = ['WT', '+', '-', 'fl']


def colony_context(edit):
    data = edit.room.setdefault('colony', {})
    for key in ('strains', 'animals', 'pairings', 'litters'):
        data.setdefault(key, {})
    return data


def validate_cage_purpose(edit, prior, meta, fields):
    purpose = meta.get('purpose') or ('study' if meta['study_id'] else 'stock')
    if 'purpose' not in fields and prior and prior['study_id'] != meta['study_id']:
        purpose = 'study' if meta['study_id'] else 'stock'
    if purpose not in PURPOSES or bool(meta['study_id']) != (purpose == 'study'):
        raise ValueError('实验用途须关联 ANIM 实验，繁殖、断奶、种鼠及库存笼使用独立笼位')
    if prior and (purpose != prior['purpose'] or meta.get('stage') == 'archived'):
        data = edit.room.get('colony', {})
        if any(p['cage_id'] == prior['id'] and not end_of_cohousing(p) for p in data.get('pairings', {}).values()):
            raise ValueError('该笼有同居配对，请先登记公鼠分离')
        if any(l['cage_id'] == prior['id'] and l['weaned_count'] is None and l['born_alive']
               for l in data.get('litters', {}).values()):
            raise ValueError('该笼仍有未登记断奶的幼仔窝')
        if purpose != prior['purpose']:
            from colony_route_risks import require_breeder_clearance
            for member in prior['members']:
                if member['active']:
                    require_breeder_clearance(edit, member, purpose)
    return purpose


def record_native_exit(edit, key, on_date):
    """End confirmed co-housing on a native terminal event without inventing a cage transfer."""
    data = edit.room.get('colony', {})
    profile = data.get('animals', {}).get(key, {})
    litter = data.get('litters', {}).get(profile.get('litter_id'), {})
    if litter.get('weaned_on', '') > on_date:
        raise ValueError('退出日期早于该个体的实际断奶日期')
    if any(l['dam_key'] == key and l['birth_date'] > on_date for l in data.get('litters', {}).values()):
        raise ValueError('退出日期早于该母鼠已有的产仔日期')
    for pair in data.get('pairings', {}).values():
        if key not in [pair['sire_key'], *pair['dam_keys']]:
            continue
        is_sire = key == pair['sire_key']
        relevant = [e['date'] for e in pair['plug_history'] if is_sire or e['dam_key'] == key]
        if max([pair['date'], *relevant]) > on_date:
            raise ValueError('退出日期早于该亲本的实际合笼或查栓记录')
        if pair['separated_on']:
            continue
        removed = pair.setdefault('dam_ended_on', {})
        if not is_sire:
            removed[key] = on_date
        sire = edit._touched_animals.get(pair['sire_key'], edit.members.get(pair['sire_key'], {}))
        endings = [sire['exit_date']] if sire.get('exit_date') else []
        if set(pair['dam_keys']).issubset(removed):
            endings.append(max(removed.values()))
        if endings:
            pair.update(ended_on=min(endings), end_reason='亲本退出', ended_at=edit.now.isoformat())


def validate_general_move(edit, keys):
    data = edit.room.get('colony', {})
    moving = set(keys)
    for p in data.get('pairings', {}).values():
        if not end_of_cohousing(p) and moving.intersection([p['sire_key'], *p['dam_keys']]):
            raise ValueError('正在同居的亲本请先登记公鼠分离')


def validate_offspring_genotype(edit, member, on_date):
    profile = edit.room.get('colony', {}).get('animals', {}).get(member['key'], {})
    if profile.get('litter_id') or edit.cages[member['cage_id']]['purpose'] == 'weaning':
        if not any(h['status'] == 'confirmed' and h['date'] <= on_date for h in profile.get('history', [])):
            raise ValueError('分型后分流需要先登记至少一个有来源的确认结果')


def required(value, label, limit=200):
    result = cleaned(value, label, limit)
    if not result:
        raise ValueError(f'请填写{label}')
    return result


def get_entry(data, key, label):
    entry = data.get(cleaned(key, label, 500))
    if not entry:
        raise ValueError(f'所选{label}不存在')
    return entry


def normalize_sex(value):
    return {'m':'M', 'male':'M', '♂':'M', '公':'M', '雄':'M', '雄性':'M', '公鼠':'M',
            'f':'F', 'female':'F', '♀':'F', '母':'F', '雌':'F', '雌性':'F', '母鼠':'F'}.get(_identifier(value), '')


def animal_member(edit, key, *, active=True, on_date=None):
    member = get_entry(edit.members, key, '动物个体')
    if active and not member['active']:
        raise ValueError('该个体已经退出或所属笼位已归档')
    if on_date and any(d and d > on_date for d in (member.get('birth_date'), member.get('arrival_date'))):
        raise ValueError('记录日期不能早于个体出生或入房日期')
    return member


def stored_profile(edit, key):
    return colony_context(edit)['animals'].setdefault(key, {})


def generation(value):
    val = cleaned(value, '世代', 10).upper()
    if val and not re.fullmatch(r'P0|[FN](?:0|[1-9][0-9]{0,3})', val):
        raise ValueError('世代请写 F0、F1、N1 等，创始亲本也可登记 P0')
    return val


def _referenced_loci(edit, strain_id):
    referenced = defaultdict(set)
    for p in colony_context(edit)['animals'].values():
        if p.get('strain_id') == strain_id:
            for entry in p.get('history', []):
                referenced[entry['locus_id']].update(entry['alleles'])
    for record in edit.state.get('lab_records', []):
        origin = record.get('colony_pcr', {})
        if origin.get('strain_id') == strain_id:
            for locus in origin.get('loci', []):
                referenced[locus['id']].update(locus['alleles'])
    return referenced


def _save_strain(edit, payload):
    entries = colony_context(edit)['strains']
    prior = get_entry(entries, payload['id'], '品系') if payload.get('id') else {}
    name = required(payload.get('name', prior.get('name')), '品系名称')
    if any(s['id'] != prior.get('id') and _identifier(s['name']) == _identifier(name) for s in entries.values()):
        raise ValueError('已有同名品系')
    raw_loci = payload.get('loci', prior.get('loci', []))
    if not isinstance(raw_loci, list) or len(raw_loci) > 64:
        raise ValueError('每个品系最多登记 64 个位点')
    old = {l['id']: l for l in prior.get('loci', [])}
    used = _referenced_loci(edit, prior['id']) if prior else {}
    loci, names, seen = [], set(), set()
    for raw in raw_loci:
        if not isinstance(raw, dict):
            raise ValueError('位点资料格式不正确')
        lname = required(raw.get('name'), '位点名称', 100)
        matching = next((l for l in old.values() if _identifier(l['name']) == _identifier(lname)), {})
        if raw.get('id'):
            matching = get_entry(old, raw['id'], '原位点')
        lid = matching.get('id') or unique_id('LOC')
        if _identifier(lname) in names or lid in seen:
            raise ValueError('一个品系的位点名称与编号不能重复')
        names.add(_identifier(lname))
        seen.add(lid)
        alleles = raw.get('alleles', matching.get('alleles', DEFAULT_ALLELES))
        if not isinstance(alleles, list) or not 1 <= len(alleles) <= 64:
            raise ValueError('每个位点请设置 1–64 个等位基因标签')
        alleles = [required(a, '等位基因标签', 60) for a in alleles]
        if len({_identifier(a) for a in alleles}) != len(alleles) or any(a in ('?', '？') or '/' in a for a in alleles):
            raise ValueError('等位基因标签不能重复、包含分隔符或使用待定标记')
        if not set(used.get(lid, ())).issubset(alleles):
            raise ValueError('已用于 PCR 或动物判读的等位基因标签须保留')
        loci.append({'id': lid, 'name': lname, 'alleles': alleles})
    if set(used).difference(seen):
        raise ValueError('已用于 PCR 或动物判读的位点须保留')
    sid = prior.get('id') or unique_id('STRAIN')
    entries[sid] = {'id': sid, 'name': name, 'background': cleaned(payload.get('background', prior.get('background')), '背景品系', 200),
                    'loci': loci, 'created_at': prior.get('created_at', edit.now.isoformat()),
                    'updated_at': edit.now.isoformat()}
    return {'strain_id': sid, 'locus_ids': [l['id'] for l in loci]}


def _parents_contain(profiles, parents, key):
    pending, visited = list(parents), set()
    while pending:
        parent = pending.pop()
        if parent == key:
            return True
        if parent and parent not in visited:
            visited.add(parent)
            p = profiles.get(parent, {})
            pending.extend((p.get('sire_key'), p.get('dam_key')))
    return False


def _profile_save(edit, payload):
    member = animal_member(edit, payload.get('key'))
    key = member['key']
    data = colony_context(edit)
    profile = stored_profile(edit, key)
    sid = cleaned(payload.get('strain_id', profile.get('strain_id')), '品系编号')
    if sid:
        get_entry(data['strains'], sid, '品系')
    if sid != profile.get('strain_id', '') and profile.get('history'):
        raise ValueError('该个体已有位点结果，修改品系将使历史位点失去归属')
    vals = {'strain_id': sid, 'generation': generation(payload.get('generation', profile.get('generation'))),
            'source': cleaned(payload.get('source', profile.get('source')), '个体来源', 500)}
    for field, sex in (('sire_key', 'M'), ('dam_key', 'F')):
        parent = cleaned(payload.get(field, profile.get(field)), '亲本编号')
        if parent:
            known = animal_member(edit, parent, active=False)
            if normalize_sex(known['sex']) != sex:
                raise ValueError('登记的亲本性别与父母角色不符')
            if member.get('species') and known.get('species') and member['species'] != known['species']:
                raise ValueError('子代与亲本的物种不一致')
            if member['birth_date'] and known['birth_date'] and known['birth_date'] >= member['birth_date']:
                raise ValueError('亲本出生日期须早于子代')
        vals[field] = parent
    if _parents_contain(data['animals'], (vals['sire_key'], vals['dam_key']), key):
        raise ValueError('亲本关系不能形成循环')
    if profile.get('litter_id') and any(vals[f] != profile.get(f, '') for f in ('sire_key','dam_key')):
        raise ValueError('已出生入窝的子代亲本应与原窝记录一致')
    profile.update(vals, updated_at=edit.now.isoformat())
    return {'key': key, 'strain_id': sid}


def eligible_animal(edit, key, locus_id, *, allow_inactive=False):
    member = animal_member(edit, key, active=not allow_inactive)
    data = colony_context(edit)
    profile = data['animals'].get(member['key'], {})
    strain = get_entry(data['strains'], profile.get('strain_id'), '个体登记品系')
    lookup = {l['id']: l for l in strain['loci']}
    return member, get_entry(lookup, locus_id, '品系位点')


def apply_locus_call(edit, key, locus_id, *, status, alleles, evidence, date, replace=False, allow_inactive=False):
    """Store a human decision; an inconclusive later assay never erases an earlier confirmed result."""
    member, locus = eligible_animal(edit, key, locus_id, allow_inactive=allow_inactive)
    key, locus_id = member['key'], locus['id']
    on_date = day(date, '判读日期', latest=edit.today)
    animal_member(edit, key, active=False, on_date=on_date)
    if not isinstance(evidence, dict) or not any(isinstance(evidence.get(f), str) and evidence[f].strip()
                                                for f in ('record_id', 'note')):
        raise ValueError('请填写已核对的判读来源，或关联原实验记录')
    if not member['active']:
        if not evidence.get('record_id'):
            raise ValueError('退出个体只能回写先前已绑定的真实采样结果')
        sampled = day(evidence.get('sampled_on'), '历史采样日期', latest=on_date)
        animal_member(edit, key, active=False, on_date=sampled)
        if member['exit_date'] and sampled > member['exit_date']:
            raise ValueError('历史采样日期不能晚于实际退出日期')
    if status not in ('confirmed', 'unknown', 'redo') or type(replace) is not bool:
        raise ValueError('请选择已确认、待判定或需重做')
    if not isinstance(alleles, list) or any(not isinstance(a, str) for a in alleles):
        raise ValueError('判读等位基因标签须为列表')
    if status == 'confirmed':
        if not 1 <= len(alleles) <= 2 or any(a not in locus['alleles'] for a in alleles):
            raise ValueError('确认结果须使用该位点已登记的一至两个等位基因标签')
    elif alleles:
        raise ValueError('待判定或需重做的记录应留空基因型')
    profile = stored_profile(edit, key)
    history = profile.setdefault('history', [])
    calls = profile.setdefault('calls', {})
    current = calls.get(locus_id)
    if any(e['locus_id'] == locus_id and e['date'] > on_date for e in history):
        raise ValueError('该位点已有日期更晚的判读，请核对本次判读日期')
    if current and current['status'] == status == 'confirmed' and sorted(alleles) != sorted(current['alleles']) and not replace:
        raise ValueError('该位点已有不同的确认结果，更正须显式确认覆盖并保留原始证据')
    entry = {'key': key, 'locus_id': locus_id, 'status': status, 'alleles': list(alleles),
             'evidence': deepcopy(evidence), 'date': on_date, 'recorded_at': edit.now.isoformat()}
    if current and current['status'] == 'confirmed' and status == 'confirmed' and sorted(alleles) != sorted(current['alleles']):
        entry['correction'] = True
    history.append(entry)
    if status == 'confirmed' or not current or current['status'] != 'confirmed':
        calls[locus_id] = entry
    if status == 'confirmed':
        profile.setdefault('legacy_genotype', member['genotype'])
        if edit.cages[member['cage_id']]['editable']:
            strain = colony_context(edit)['strains'][profile['strain_id']]
            edit.animal(key)['genotype'] = genotype_label(calls, strain['loci'])
    profile['updated_at'] = edit.now.isoformat()
    return deepcopy(entry)


def keep_legacy_genotype(edit, member, fields):
    if 'genotype' not in fields:
        return
    profile = edit.room.get('colony', {}).get('animals', {}).get(member['key'])
    if profile and member['colony']['genotype_label'] and fields['genotype'] != member['genotype']:
        profile['legacy_genotype'] = fields['genotype']
        profile['updated_at'] = edit.now.isoformat()
        fields['genotype'] = member['colony']['genotype_label']


def _call(edit, payload):
    raw = payload.get('evidence')
    if not isinstance(raw, dict) or set(raw) != {'note'}:
        raise ValueError('直接登记请填写原始结果来源说明，泳道及图像证据通过 PCR 记录回写')
    note = required(raw['note'], '已核对的判读来源说明', 2000)
    entry = apply_locus_call(edit, payload.get('key'), payload.get('locus_id'), status=payload.get('status'),
                             alleles=payload.get('alleles', []), evidence={'note': note},
                             date=payload.get('date'), replace=payload.get('replace', False))
    return {'key': entry['key'], 'locus_id': entry['locus_id'], 'status': entry['status'], 'date': entry['date']}


def create_cage(edit, code, purpose, species='', strain=''):
    from animal_room import _save_cage
    from animal_room_model_view import _cage
    saved = _save_cage(edit, {'code': code, 'purpose': purpose, 'species': species, 'strain': strain})
    cid = saved['cage_id']
    cage = _cage(edit.room['cages'][cid], edit._original)
    # Later substeps in this same transaction must also see the new physical cage and its code.
    edit.cages[cid] = cage
    return cage


def move_members(edit, keys, target, on_date, group=None, *, colony_route=False):
    from animal_room import _apply_moves, _assignment, _require_open, _selected
    _require_open(target)
    members = _selected(edit, {'keys': keys}, on_date)
    assignments = [_assignment(edit, m, target, group if group is not None else (
                    target['group'] or ('' if m['study_id'] and not target['study_id'] else m['group'])),
                    on_date, colony_route=colony_route)
                   for m in members if m['cage_id'] != target['id'] or (group is not None and group != m['group'])]
    if assignments:
        op = 'colony_route' if colony_route else 'move'
        return _apply_moves(edit, {'op': op}, {'assignments': assignments, 'date': on_date})
    return None


def _risk_reports(members, risks, labels):
    reports = []
    for member in members:
        key = member['key']
        if key in risks:
            details = [{'label': label, 'dates': sorted({when for when, _ in risks[key][kind]})}
                       for kind, label in labels.items() if kind in risks[key]]
            reports.append({'key': key, 'animal_id': member['animal_id'], 'details': details,
                            'reasons': [item['label'] for item in details]})
    return reports


def _route(edit, payload, *, preview=False):
    from animal_room import _selected
    from colony_route_risks import BREEDER_PURPOSES, LABELS, fingerprint, risk_evidence

    keys = identifiers(payload.get('keys'), '待分流个体')
    on_date = day(payload.get('date'), '实际分流日期', latest=edit.today)
    dest = payload.get('destination')
    permitted = {'stock': ('breeder_stock', 'stock'), 'rebreed': ('breeding', 'breeder_stock'),
                 'control': ('study',), 'study': ('study',)}
    if dest not in (*permitted, 'archive'):
        raise ValueError('请选择有效分流去向')
    validate_general_move(edit, keys)
    data = colony_context(edit)
    reason = cleaned(payload.get('reason'), '分流备注', 1000)
    if dest == 'archive' and not reason:
        raise ValueError('归档时请记录实际原因')
    members = _selected(edit, payload, on_date)
    for member in members:
        key = member['key']
        if dest != 'archive' and not member['study_id']:
            validate_offspring_genotype(edit, member, on_date)
        p = data['animals'].get(key, {})
        if any(r['date'] > on_date for r in p.get('routing_history', [])):
            raise ValueError('分流日期早于最近一次已登记去向')
    target, risks, token, operation_id = None, {}, '', None
    if dest != 'archive':
        cid = cleaned(payload.get('to_cage_id'), '目标笼位')
        code = cleaned(payload.get('to_cage_code'), '新建笼号', 200)
        if cid and code:
            raise ValueError('请选择已有笼位或填写新笼号')
        if cid:
            target = get_entry(edit.cages, cid, '目标笼')
        elif code and dest in ('stock', 'rebreed'):
            purpose = cleaned(payload.get('new_purpose'), '新笼用途') or permitted[dest][0]
            if purpose not in permitted[dest]:
                raise ValueError('新笼用途与分流去向不符')
            target = create_cage(edit, code, purpose, edit.members[keys[0]]['species'])
        else:
            raise ValueError('请选择分流目标笼')
        if target['purpose'] not in permitted[dest]:
            raise ValueError('所选目标笼的用途与分流去向不一致')
        if target['purpose'] == 'breeding' and any(p['cage_id'] == target['id'] and not end_of_cohousing(p)
                                                  for p in data['pairings'].values()):
            raise ValueError('该繁育笼有正在同居的配对')
        group = cleaned(payload.get('group'), '目标分组') or ('对照' if dest == 'control' else None)
        risks = {m['key']: facts for m in members
                 if (target['purpose'] in BREEDER_PURPOSES or (m['study_id'] and not target['study_id']))
                 and (facts := risk_evidence(edit, m['key']))}
        if risks:
            token = fingerprint([edit.state.get('revision', 0), keys, [m['cage_id'] for m in members], on_date,
                                 dest, cid, code, target['purpose'], group, reason, risks])
            if not preview and (payload.get('confirm_breeding_risks') is not True or
                                payload.get('risk_confirmation_token') != token):
                raise ValueError('有个体已有实际处理记录，请重新预览并确认后再返回繁育')
        if all(m['cage_id'] == target['id'] and (group is None or group == m['group']) and
               data['animals'].get(m['key'], {}).get('destination') == dest and
               (data['animals'][m['key']].get('routing_history') or [{}])[-1].get('breeding_risk_evidence', {}) ==
               risks.get(m['key'], {})
               for m in members):
            raise ValueError('所选个体已登记相同去向和笼位')
        operation_id = move_members(edit, keys, target, on_date, group, colony_route=True)
    else:
        for key in keys:
            edit.animal(key).update(exit_kind='withdrawal', exit_date=on_date, status='脱组')
    for key in keys:
        profile = stored_profile(edit, key)
        event = {'destination': dest, 'date': on_date, 'from_cage_id': edit.members[key]['cage_id'],
                 'to_cage_id': target['id'] if target else '', 'reason': reason, 'recorded_at': edit.now.isoformat(),
                 'operation_id': operation_id or ''}
        source_study = edit.members[key]['study_id']
        if source_study:
            event.update(from_study_id=source_study, from_study_version=edit._original[source_study]['version'])
        if key in risks:
            event.update(breeding_risks_confirmed=True, breeding_risk_evidence=risks[key],
                         breeding_risk_reasons=[label for kind, label in LABELS.items() if kind in risks[key]])
        profile.update(destination=dest, updated_at=edit.now.isoformat())
        profile.setdefault('routing_history', []).append(event)
    return {'keys': keys, 'animal_count': len(keys), 'destination': dest, 'cage_id': target['id'] if target and not (preview and code) else '',
            'date': on_date, 'operation_id': operation_id or '', 'risk_confirmation_token': token,
            'risk_animals': _risk_reports(members, risks, LABELS)}


def preview_route(edit, payload):
    result = _route(edit, payload, preview=True)
    edit.validate()
    return result


def _settings(edit, payload):
    data = colony_context(edit)
    new = {**SETTINGS, **data.get('settings', {})}
    for k in SETTINGS:
        if k in payload:
            days = numeric(payload[k], '提醒阈值')
            if days != days.to_integral_value() or days > 3650:
                raise ValueError('提醒阈值须为 0–3650 的整数')
            new[k] = int(days)
    if new['genotype_day'] > new['genotype_end_day']:
        raise ValueError('采样开始日不能晚于结果截止日')
    data['settings'] = new
    data['settings_updated_at'] = edit.now.isoformat()
    return {'settings': new}


def apply_operation(edit, payload):
    from colony_breeding import record_litter, record_pair, record_plug, separate_sire, wean
    handlers = {'colony_strain_save': _save_strain, 'colony_profile_save': _profile_save,
                'colony_pair': record_pair, 'colony_plug': record_plug, 'colony_separate': separate_sire,
                'colony_litter': record_litter, 'colony_wean': wean, 'colony_route': _route,
                'colony_call': _call, 'colony_settings': _settings}
    handler = handlers.get(payload['op'])
    if not handler:
        raise ValueError('未知的繁育登记操作')
    return handler(edit, payload)
