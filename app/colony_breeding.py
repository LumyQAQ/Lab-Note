"""Actual pairing, plug detection, birth and single-commit weaning records."""
from copy import deepcopy

from animal_records import _identifier
from animal_room_inputs import cleaned, day, identifiers, numeric, unique_id
from colony_view import end_of_cohousing
from colony import (animal_member, colony_context, create_cage, generation, get_entry, move_members, normalize_sex,
                    stored_profile)


def _count(value, label):
    number = numeric(value, label)
    if number != number.to_integral_value() or number > 2000:
        raise ValueError(f'{label}须为 0–2000 的整数')
    return int(number)


def _purpose_cage(edit, cage_id, purposes):
    cage = get_entry(edit.cages, cage_id, '笼位')
    if not cage['editable'] or cage['purpose'] not in purposes:
        raise ValueError('请选择用途匹配、仍在使用的笼位')
    return cage


def _pedigree(profiles, key):
    parents = profiles.get(key, {})
    direct = {p for p in (parents.get('sire_key'), parents.get('dam_key')) if p}
    grandparents = {p for parent in direct for p in (profiles.get(parent, {}).get('sire_key'),
                                                     profiles.get(parent, {}).get('dam_key')) if p}
    return direct, grandparents


def _kinship(profiles, sire, dam):
    a, ag = _pedigree(profiles, sire['key'])
    b, bg = _pedigree(profiles, dam['key'])
    relationship = ''
    if sire['key'] in b or dam['key'] in a:
        relationship = '亲子'
    elif a & b:
        relationship = '有共同亲本'
    elif sire['key'] in bg or dam['key'] in ag or (a | ag) & (b | bg):
        relationship = '两代内有共同亲缘'
    if relationship:
        return f"{sire['animal_id']} 与 {dam['animal_id']}：{relationship}，请核对所选配对。"
    return ''


def _offspring_generation(profiles, keys, payload):
    explicit = generation(payload.get('generation'))
    mode = cleaned(payload.get('generation_mode'), '世代登记方式', 40)
    if not mode:
        mode = 'backcross' if explicit.startswith('N') else 'filial'
    if mode not in ('filial', 'backcross'):
        raise ValueError('请选择子代繁衍或回交方式')
    if explicit and ((mode == 'filial' and not explicit.startswith('F')) or
                     (mode == 'backcross' and not explicit.startswith('N'))):
        raise ValueError('子代 F / 回交 N 世代与所选方式不符')
    recurrent = cleaned(payload.get('recurrent_parent_key'), '回交参考亲本')
    if recurrent and (mode != 'backcross' or recurrent not in keys):
        raise ValueError('回交参考亲本须为本次配对中的亲本')
    parents = [profiles.get(k, {}).get('generation', '') for k in keys if k != recurrent]
    if explicit:
        return explicit, mode, recurrent
    if not all(parents) or len(set(parents)) != 1:
        return '', mode, recurrent
    g = parents[0]
    if mode == 'filial' and (g == 'P0' or g.startswith('F')):
        return f'F{int(g[1:]) + 1}', mode, recurrent
    if mode == 'backcross' and recurrent and (g == 'P0' or g.startswith(('N', 'F'))):
        return f'N{int(g[1:])+1 if g.startswith("N") else 1}', mode, recurrent
    return '', mode, recurrent


def _parent_snapshot(member):
    profile = member['colony']
    return {'key': member['key'], 'animal_id': member['animal_id'], 'ear_code': member['ear_code'],
            'sex': member['sex'], 'birth_date': member['birth_date'], 'strain_id': profile['strain_id'],
            'generation': profile['generation'], 'genotype': member['genotype'],
            'calls': deepcopy(profile['calls'])}


def record_pair(edit, payload):
    from colony_route_risks import require_breeder_clearance

    data = colony_context(edit)
    cage = _purpose_cage(edit, payload.get('cage_id'), {'breeding'})
    on_date = day(payload.get('date'), '实际合笼日期', latest=edit.today)
    keys = identifiers(payload.get('dam_keys'), '母鼠')
    if len(keys) not in (1,2):
        raise ValueError('请选择一只或两只母鼠')
    sire = animal_member(edit, payload.get('sire_key'), on_date=on_date)
    dams = [animal_member(edit, key, on_date=on_date) for key in keys]
    parents = [sire, *dams]
    chosen = [sire['key'], *keys]
    for member in parents:
        require_breeder_clearance(edit, member, cage['purpose'])
    if normalize_sex(sire['sex']) != 'M' or any(normalize_sex(d['sex']) != 'F' for d in dams):
        raise ValueError('配对亲本须已登记为一公一母或一公两母')
    if len({m['species'] for m in parents if m.get('species')}) > 1:
        raise ValueError('配对亲本须为相同物种')
    if any(m['active'] and m['key'] not in chosen for m in cage['members']):
        raise ValueError('目标配对笼有其他在笼个体，请核对亲本和笼位')
    if any(l['cage_id'] == cage['id'] and l['weaned_count'] is None and l['born_alive'] for l in data['litters'].values()):
        raise ValueError('目标配对笼仍有待断奶窝')
    for p in data['pairings'].values():
        overlapping = p['cage_id'] == cage['id'] or set(chosen).intersection([p['sire_key'], *p['dam_keys']])
        if overlapping and (not end_of_cohousing(p) or end_of_cohousing(p) > on_date):
            raise ValueError('同一笼位或亲本在该日期已有未分离配对')
    profiles = data['animals']
    sid = cleaned(payload.get('strain_id'), '子代品系')
    known = {profiles.get(k, {}).get('strain_id', '') for k in chosen}
    if not sid and len(known) == 1:
        sid = known.pop()
    if sid:
        get_entry(data['strains'], sid, '子代品系')
    gen, mode, recurrent = _offspring_generation(profiles, chosen, payload)
    warnings = [msg for d in dams if (msg := _kinship(profiles, sire, d))]
    move_members(edit, chosen, cage, on_date)
    pid = unique_id('PAIR')
    data['pairings'][pid] = {'id': pid, 'cage_id': cage['id'], 'date': on_date, 'sire_key': sire['key'],
                             'dam_keys': keys, 'parent_snapshots': [_parent_snapshot(m) for m in parents],
                             'strain_id': sid, 'generation': gen, 'generation_mode': mode, 'recurrent_parent_key': recurrent,
                             'plug_history': [], 'separated_on': '', 'kinship_warnings': warnings,
                             'created_at': edit.now.isoformat()}
    return {'pairing_id': pid, 'cage_id': cage['id'], 'kinship_warnings': warnings, 'date': on_date,
            'animal_count': len(chosen)}


def _pair_dam(edit, payload, label):
    pair = get_entry(colony_context(edit)['pairings'], payload.get('pairing_id'), '配对')
    key = cleaned(payload.get('dam_key'), '母鼠编号')
    if key not in pair['dam_keys']:
        raise ValueError('所选母鼠不属于该配对')
    on_date = day(payload.get('date'), label, latest=edit.today)
    if on_date < pair['date']:
        raise ValueError(f'{label}不能早于实际合笼日期')
    return pair, key, on_date


def record_plug(edit, payload):
    pair, dam, when = _pair_dam(edit, payload, '查栓日期')
    if end_of_cohousing(pair) and when > end_of_cohousing(pair):
        raise ValueError('查栓日期晚于公鼠分离日期')
    if any(e['dam_key'] == dam and e['date'] == when for e in pair['plug_history']):
        raise ValueError('该母鼠这一天已记录见栓')
    for key in (dam, pair['sire_key']):
        member = animal_member(edit, key, active=False, on_date=when)
        if member['exit_date'] and member['exit_date'] < when:
            raise ValueError('查栓日期晚于亲本退出日期')
    pair['plug_history'].append({'dam_key': dam, 'date': when, 'recorded_at': edit.now.isoformat()})
    return {'pairing_id': pair['id'], 'dam_key': dam, 'date': when}


def separate_sire(edit, payload):
    data = colony_context(edit)
    pair = get_entry(data['pairings'], payload.get('pairing_id'), '配对')
    when = day(payload.get('date'), '实际分离日期', latest=edit.today)
    if end_of_cohousing(pair) or when < pair['date'] or any(e['date'] > when for e in pair['plug_history']):
        raise ValueError('配对已经分离，或分离日期早于合笼、查栓记录')
    dest = _purpose_cage(edit, payload.get('to_cage_id'), {'stock','breeder_stock'})
    sire = animal_member(edit, pair['sire_key'], on_date=when)
    if sire['cage_id'] != pair['cage_id']:
        raise ValueError('公鼠当前笼位与配对不符')
    move_members(edit, [sire['key']], dest, when)
    pair.update(separated_on=when, sire_destination_id=dest['id'], separated_at=edit.now.isoformat())
    return {'pairing_id': pair['id'], 'key': sire['key'], 'cage_id': dest['id'], 'date': when}


def record_litter(edit, payload):
    data = colony_context(edit)
    pair, dam, birth = _pair_dam(edit, payload, 'P0 出生日期')
    member = animal_member(edit, dam, active=False, on_date=birth)
    if member['exit_date'] and member['exit_date'] < birth:
        raise ValueError('出生日期晚于母鼠退出日期')
    edit.validate_cage_date(dam, birth)
    born = _count(payload.get('born_alive'), '活仔数')
    total = None if payload.get('total_born') in (None, '') else _count(payload['total_born'], '总产仔数')
    if total is not None and total < born:
        raise ValueError('活仔数不能超过总产仔数')
    earlier = list(data['litters'].values())
    if any(l['dam_key'] == dam and l['birth_date'] == birth for l in earlier):
        raise ValueError('同一母鼠在该日期已登记一窝')
    pid = pair['id']
    lid = unique_id('LITTER')
    litter = {'id': lid, 'pairing_id': pid, 'cage_id': member['cage_id'], 'sire_key': pair['sire_key'],
              'dam_key': dam, 'birth_date': birth, 'born_alive': born, 'total_born': total,
              'strain_id': pair['strain_id'], 'generation': pair['generation'], 'generation_mode': pair['generation_mode'],
              'weaned_count': None, 'weaned_on': '', 'child_keys': [], 'created_at': edit.now.isoformat(),
              'birth_notes': cleaned(payload.get('notes'), '出生登记备注', 1000)}
    data['litters'][lid] = litter
    # Late entry can insert a litter before another. Identity never depends on the displayed ordinal.
    for field, reference, index in (('dam_key', dam, 'index'), ('pairing_id', pid, 'pair_index')):
        timeline = [l for l in data['litters'].values() if l[field] == reference]
        for number, l in enumerate(sorted(timeline, key=lambda x: (x['birth_date'], x['created_at'], x['id'])), 1):
            l[index] = number
    return {'litter_id': lid, 'pairing_id': pid, 'cage_id': member['cage_id'], 'pair_index': litter['pair_index'],
            'date': birth, 'born_alive': born, 'total_born': total}


def _weaning_rows(payload, litter):
    if 'rows' in payload:
        rows = payload['rows']
        if not isinstance(rows, list) or len(rows) > 2000 or not all(isinstance(r, dict) for r in rows):
            raise ValueError('逐只断奶记录须为有效列表')
        if 'male_count' in payload or 'female_count' in payload:
            raise ValueError('逐只登记和按数量登记请选择一种')
    else:
        male = _count(payload.get('male_count'), '实际断奶公鼠数')
        female = _count(payload.get('female_count'), '实际断奶母鼠数')
        if male + female > litter['born_alive']:
            raise ValueError('断奶总数不能超过该窝实际活仔数')
        rows = [{'sex': sex} for sex,count in (('M', male), ('F', female)) for _ in range(count)]
    if len(rows) > litter['born_alive']:
        raise ValueError('断奶总数不能超过该窝实际活仔数')
    output, seq = [], {'M': 0, 'F': 0}
    for raw in rows:
        sex = normalize_sex(raw.get('sex'))
        if not sex:
            raise ValueError('每只断奶幼仔须登记公母')
        seq[sex] += 1
        label = cleaned(raw.get('animal_id'), '动物编号', 200) or f"{litter['id']}-{sex}{seq[sex]:02d}"
        output.append({'animal_id': label, 'sex': sex, 'ear_code': cleaned(raw.get('ear_code'), '耳号', 200)})
    if len({_identifier(r['animal_id']) for r in output}) != len(output):
        raise ValueError('同一窝中的动物编号不能重复')
    return output


def wean(edit, payload):
    from animal_room import _new_animal
    data = colony_context(edit)
    litter = get_entry(data['litters'], payload.get('litter_id'), '幼仔窝')
    when = day(payload.get('date'), '实际断奶日期', latest=edit.today)
    if litter['weaned_count'] is not None:
        raise ValueError('这窝已登记断奶，请核对原始记录')
    if when < litter['birth_date']:
        raise ValueError('断奶日期不能早于 P0 出生日期')
    rows = _weaning_rows(payload, litter)
    used = {r['sex'] for r in rows}
    targets = {}
    dam = edit.members.get(litter['dam_key'], {})
    strain_name = data['strains'].get(litter['strain_id'], {}).get('name', '')
    for sex, prefix in (('M','male'), ('F','female')):
        if sex not in used:
            continue
        cid = cleaned(payload.get(prefix + '_cage_id'), '已有断奶笼')
        code = cleaned(payload.get(prefix + '_cage_code'), '新断奶笼号', 200)
        if cid and code:
            raise ValueError('每个性别请选择已有断奶笼或填写新笼号')
        if cid:
            cage = _purpose_cage(edit, cid, {'weaning'})
        else:
            cage = create_cage(edit, code or f"{litter['id']}-{sex}", 'weaning', dam.get('species',''), strain_name)
        if dam.get('species') and cage['species'] and dam['species'] != cage['species']:
            raise ValueError('断奶目标笼的物种与母鼠不符')
        if any(m['active'] and normalize_sex(m['sex']) != sex for m in cage['members']):
            raise ValueError('分性别的断奶笼内已有另一个性别或性别不明的个体')
        targets[sex] = cage
    if len({c['id'] for c in targets.values()}) != len(targets):
        raise ValueError('公母须分别登记不同的断奶笼')
    keys = []
    for row in rows:
        cage = targets[row['sex']]
        child = _new_animal(edit, cage, {**row, 'birth_date': litter['birth_date'], 'species': dam.get('species',''),
                                        'status': '正常', 'source': '本窝繁育', 'strain': strain_name})
        stored_profile(edit, child).update(strain_id=litter['strain_id'], sire_key=litter['sire_key'],
            dam_key=litter['dam_key'], litter_id=litter['id'], generation=litter['generation'],
            source='本窝繁育', generation_mode=litter['generation_mode'], updated_at=edit.now.isoformat())
        keys.append(child)
    litter.update(weaned_count=len(keys), weaned_on=when, child_keys=keys, weaned_at=edit.now.isoformat(),
                  male_count=sum(r['sex']=='M' for r in rows), female_count=sum(r['sex']=='F' for r in rows),
                  weaning_notes=cleaned(payload.get('notes'), '断奶备注', 1000))
    destinations = {'male_cage_id': targets.get('M', {}).get('id', ''),
                    'female_cage_id': targets.get('F', {}).get('id', '')}
    litter.update(destinations)
    return {'litter_id': litter['id'], 'child_keys': keys, 'weaned_count': len(keys), 'animal_count': len(keys), 'date': when, **destinations}
