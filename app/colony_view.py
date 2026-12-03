"""Read-only breeding dashboard built from stable animal identities and dated records."""
from collections import defaultdict
from copy import deepcopy
from datetime import date, timedelta


SETTINGS = {'wean_day': 21, 'genotype_day': 14, 'genotype_end_day': 21, 'breeder_weeks': 28, 'open_days': 45}
PURPOSES = {'stock', 'study', 'breeding', 'weaning', 'breeder_stock'}


def elapsed(end, start):
    return (date.fromisoformat(end) - date.fromisoformat(start)).days


def due_on(start, days):
    try:
        return (date.fromisoformat(start) + timedelta(days=days)).isoformat()
    except OverflowError:
        return None


def end_of_cohousing(pair):
    return pair.get('separated_on') or pair.get('ended_on') or ''


def genotype_label(calls, loci):
    return ' · '.join(f"{locus['name']} {'/'.join(calls[locus['id']]['alleles'])}" for locus in loci
                      if calls.get(locus['id'], {}).get('status') == 'confirmed')


def profile_view(data, member, strains, today):
    profile = {'key': member['key'], 'strain_id': '', 'generation': '', 'source': '', 'sire_key': '',
               'dam_key': '', 'litter_id': '', 'destination': '', 'history': [], 'routing_history': [],
               'legacy_genotype': member['genotype'], **deepcopy(data)}
    loci = strains.get(profile['strain_id'], {}).get('loci', [])
    history = [h for h in profile['history'] if h['date'] <= today]
    calls, latest = {}, {}
    for entry in history:
        lid = entry['locus_id']
        latest[lid] = entry['status']
        if entry['status'] == 'confirmed' or calls.get(lid, {}).get('status') != 'confirmed':
            calls[lid] = entry
    profile.update(calls=calls, history=history, pending_loci=[l['id'] for l in loci if latest.get(l['id']) != 'confirmed'],
                   animal_id=member['animal_id'], ear_code=member['ear_code'], cage_id=member['cage_id'],
                   birth_date=member['birth_date'], sex=member['sex'], study_id=member['study_id'])
    profile['genotype_label'] = genotype_label(calls, loci)
    return profile


def _stats(litters):
    finished = [l for l in litters if l['weaned_count'] is not None]
    weaned = sum(l['weaned_count'] for l in finished)
    denominator = sum(l['born_alive'] for l in finished)
    born = [l['total_born'] for l in litters if l['total_born'] is not None]
    births = defaultdict(list)
    for litter in litters:
        births[litter['dam_key']].append(litter['birth_date'])
    gaps = [elapsed(b, a) for dates in births.values() for a, b in zip(sorted(dates), sorted(dates)[1:])]
    return {'litter_count': len(litters), 'completed_litters': len(finished), 'born_alive': sum(l['born_alive'] for l in litters),
            'total_born': sum(born) if len(born) == len(litters) and born else None, 'weaned_count': weaned,
            'survival_percent': round(100 * weaned / denominator, 2) if denominator else None,
            'survival_denominator': denominator, 'mean_litter_interval_days': round(sum(gaps)/len(gaps), 1) if gaps else None}


def project_colony(state, view):
    data = (state.get('animal_room') or {}).get('colony') or {}
    today = view['today']
    settings = {**SETTINGS, **data.get('settings', {})}
    strains = data.get('strains', {})
    members, animals, cages = {}, {}, {}
    for cage in view['cages']:
        cages[cage['id']] = cage
        for member in cage['members']:
            key = member['key']
            members[key] = member
            profile = profile_view(data.get('animals', {}).get(key, {}), member, strains, today)
            member['colony'] = animals[key] = profile
            # The card shows confirmed calls; closed studies retain their historical signed roster.
            if profile['genotype_label']:
                member['genotype'] = profile['genotype_label']

    alerts = []
    def alert(kind, cage_id, title, due_date, **identity):
        if due_date and due_date <= today:
            alerts.append({'kind': kind, 'cage_id': cage_id, 'title': title, 'due_date': due_date,
                           'overdue': due_date < today, **identity})

    litters = []
    by_pair, by_dam = defaultdict(list), defaultdict(list)
    for stored in data.get('litters', {}).values():
        if stored['birth_date'] > today:
            continue
        litter = deepcopy(stored)
        if litter['weaned_on'] and litter['weaned_on'] > today:
            litter.update(weaned_on='', weaned_count=None, child_keys=[])
        litter['age_days'] = elapsed(today, litter['birth_date'])
        litters.append(litter)
        by_pair[litter['pairing_id']].append(litter)
        by_dam[litter['dam_key']].append(litter)
        if litter['weaned_count'] is None and litter['born_alive'] > 0:
            cage_id = litter['cage_id']
            alert('wean', cage_id, f"第 {litter['pair_index']} 窝待登记断奶", due_on(litter['birth_date'], settings['wean_day']),
                  litter_id=litter['id'])
            if strains.get(litter['strain_id'], {}).get('loci'):
                _genotype_alert(alert, today, settings, litter['birth_date'], cage_id, f"第 {litter['pair_index']} 窝",
                                litter_id=litter['id'])
    pairs = []
    breeder_keys = {k for k,m in members.items() if cages[m['cage_id']]['purpose'] == 'breeder_stock'}
    for stored in data.get('pairings', {}).values():
        if stored['date'] > today:
            continue
        pair = deepcopy(stored)
        for field in ('separated_on', 'ended_on'):
            if pair.get(field, '') > today:
                pair[field] = ''
        pair['cohousing_ended_on'] = end_of_cohousing(pair)
        pair['dam_ended_on'] = {k: d for k,d in pair.get('dam_ended_on', {}).items() if d <= today}
        plugs = {}
        for event in pair['plug_history']:
            if event['date'] <= today:
                dam = event['dam_key']
                plugs[dam] = max(plugs.get(dam, ''), event['date'])
        stages = {}
        for dam, when in plugs.items():
            age = elapsed(today, when)
            if age <= 18 and not any(l['dam_key'] == dam and l['birth_date'] >= when for l in by_pair[pair['id']]):
                stages[dam] = f'E{age}.5'
        pair.update(plug_dates=plugs, embryonic_days=stages)
        pairs.append(pair)
        if pair['cohousing_ended_on']:
            continue
        sire = members.get(pair['sire_key'], {})
        if not sire.get('active') or sire['cage_id'] != pair['cage_id']:
            continue
        breeder_keys.add(pair['sire_key'])
        for dam in pair['dam_keys']:
            member = members.get(dam, {})
            if not member.get('active') or member['cage_id'] != pair['cage_id']:
                continue
            breeder_keys.add(dam)
            last_birth = max((l['birth_date'] for l in by_pair[pair['id']] if l['dam_key'] == dam), default=pair['date'])
            alert('no_litter', pair['cage_id'], member['animal_id'] + ' 连续同笼未登记新窝',
                  due_on(last_birth, settings['open_days'] + 1), key=dam, pairing_id=pair['id'])
    for key, profile in animals.items():
        member = members[key]
        if not member['active']:
            continue
        if key in breeder_keys:
            earliest = None
            if member['birth_date']:
                earliest = due_on(member['birth_date'], settings['breeder_weeks'] * 7 + 1)
            elif member['arrival_date'] and member['arrival_age_weeks'] is not None:
                remaining = (settings['breeder_weeks'] - member['arrival_age_weeks']) * 7
                earliest = due_on(member['arrival_date'], max(0, int(remaining) + 1))
            alert('breeder_age', member['cage_id'], member['animal_id'] + ' 种鼠周龄复核', earliest, key=key)
        if member['birth_date'] and (profile['litter_id'] or cages[member['cage_id']]['purpose'] == 'weaning') and profile['pending_loci']:
            _genotype_alert(alert, today, settings, member['birth_date'], member['cage_id'], member['animal_id'],
                            key=key, litter_id=profile['litter_id'], locus_ids=profile['pending_loci'])
    stats = _stats(litters)
    stats['by_dam'] = [{'dam_key': key, **_stats(rows)} for key,rows in by_dam.items()]
    stats['by_pair'] = [{'pairing_id': p['id'], **_stats(by_pair[p['id']])} for p in pairs]
    view['colony'] = {'animals': animals, 'strains': deepcopy(list(strains.values())), 'pairings': pairs,
                      'litters': litters, 'alerts': sorted(alerts, key=lambda a: (a['due_date'], a['title'])),
                      'stats': stats, 'settings': settings}


def _genotype_alert(alert, today, settings, birth, cage_id, label, **fields):
    overdue = due_on(birth, settings['genotype_end_day'] + 1)
    if overdue and today >= overdue:
        alert('genotype_overdue', cage_id, label + ' 分型结果已逾期', overdue, **fields, overdue=True)
    else:
        alert('genotype', cage_id, label + ' 已到分型采样期', due_on(birth, settings['genotype_day']), **fields, overdue=False)
