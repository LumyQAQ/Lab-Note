"""Versioned medium records, per-well applications and explicit recipe corrections."""
from collections import Counter
from copy import deepcopy
import hashlib
import json
import uuid

from group_units import assay_kind
from medium import DEFAULT, merge_medium, text
from record_evidence import _source_reader, compact_record_sources


SCOPES = {
    'current_wells': '在培养孔位与瓶 / 皿',
    'ended_wells': '已结束培养的孔位与瓶 / 皿',
    'defaults': '容器默认配方',
    'lab_sources': '实验记录中的来源快照',
    'frozen_sources': '冻存批次中的来源快照',
}


def _new_id(prefix):
    return prefix + uuid.uuid4().hex[:16].upper()


def _composition(value):
    result = merge_medium(None, value)
    if not result['base']:
        raise ValueError('请填写基础培养基')
    return result


def _find_recipe(state, recipe_id):
    recipe = next((r for r in state.get('medium_recipe_library', []) if r['id'] == recipe_id), None)
    if recipe is None:
        raise ValueError('这条培养基配方已不可用，请刷新配方库')
    return recipe


def _version(recipe, version):
    versions = recipe['versions']
    if type(version) is not int or not 1 <= version <= len(versions):
        raise ValueError('请选择有效的配方版本')
    return versions[version - 1]


def _save_version(state, action, payload, now):
    composition = _composition(payload.get('medium'))
    note = text(payload.get('note', ''), '版本备注', 500)
    based_on = payload.get('based_on')
    if action == 'recipe_create':
        name = text(payload.get('name', ''), '配方名称', 120)
        if not name:
            raise ValueError('请填写配方名称')
        if any(recipe['name'].casefold() == name.casefold() for recipe in state.get('medium_recipe_library', [])):
            raise ValueError('已有同名配方，请填写其他名称或在原配方下保存新版本')
        if based_on is not None:
            if not isinstance(based_on, dict) or set(based_on) != {'recipe_id', 'version'}:
                raise ValueError('来源配方版本无效')
            _version(_find_recipe(state, based_on['recipe_id']), based_on['version'])
        recipe = {'id': _new_id('MR-'), 'name': name, 'created_at': now, 'versions': []}
        state.setdefault('medium_recipe_library', []).append(recipe)
    else:
        recipe = _find_recipe(state, payload.get('recipe_id'))
        last = recipe['versions'][-1]
        if type(payload.get('latest_version')) is not int or payload['latest_version'] != last['version']:
            raise ValueError('配方版本已更新，请重新核对此次修改')
        if composition == last['medium']:
            raise ValueError('配方组成与最新版本相同')
        based_on = {'recipe_id': recipe['id'], 'version': last['version']}
        name = recipe['name']
    version = len(recipe['versions']) + 1
    entry = {'version': version, 'medium': composition, 'created_at': now, 'note': note}
    if based_on is not None:
        entry['based_on'] = dict(based_on)
    recipe['versions'].append(entry)
    return {'title': '保存培养基配方', 'summary': f'{name} · v{version}',
            'recipe_id': recipe['id'], 'recipe_version': version, 'container_ids': []}


def _well_targets(state, targets):
    if not isinstance(targets, list) or not targets or len(targets) > 100:
        raise ValueError('请选择要登记培养基的容器和培养单元')
    containers = {c['id']: c for c in state['containers']}
    resolved = {}
    for entry in targets:
        if not isinstance(entry, dict) or set(entry) != {'id', 'wells'} or not isinstance(entry['id'], str):
            raise ValueError('培养基应用范围无效')
        container = containers.get(entry['id'])
        keys = entry['wells']
        if (container is None or container['status'] != 'active' or entry['id'] in resolved
                or not isinstance(keys, list) or not keys or len(keys) > len(container['wells'])
                or any(not isinstance(key, str) or key not in container['wells'] for key in keys)
                or len(set(keys)) != len(keys)):
            raise ValueError('请选择在培养的容器及其有效且不重复的培养单元')
        for key in keys:
            well = container['wells'][key]
            if well.get('member_status') == 'archived' or (assay_kind(well) and not well.get('cell')):
                raise ValueError(f'{container["name"]} · {key} 无法登记培养基，请核对所选范围')
        resolved[entry['id']] = (container, keys)
    return resolved


def _apply_version(state, payload, now):
    recipe = _find_recipe(state, payload.get('recipe_id'))
    version = _version(recipe, payload.get('version'))
    composition = version['medium']
    if 'override' in payload:
        composition = _composition(merge_medium(composition, payload['override']))
    targets = _well_targets(state, payload.get('targets'))
    reference = {'id': recipe['id'], 'version': version['version'], 'applied_at': now}
    for container, keys in targets.values():
        for key in keys:
            container['wells'][key] = {**container['wells'][key], 'medium': deepcopy(composition),
                                       'medium_recipe': dict(reference)}
        container['checked_date'] = ''
    count = sum(len(keys) for _, keys in targets.values())
    label = ' · 本次调整' if composition != version['medium'] else ''
    return {'title': '应用培养基配方', 'summary': f'{recipe["name"]} · v{version["version"]} · {count} 个培养单元{label}',
            'recipe_id': recipe['id'], 'recipe_version': version['version'], 'container_ids': list(targets),
            'targets': [{'id': cid, 'wells': keys} for cid, (_, keys) in targets.items()]}


def _well_media(well):
    if not isinstance(well, dict):
        return
    for key in ('medium', 'source_medium'):
        if key in well:
            yield well, key, key
    for index, component in enumerate(well.get('components') or [], 1):
        for owner, key, label in _well_media(component):
            yield owner, key, f'组成 {index} · {label}'


def _lab_sources(record):
    evidence = record.get('source_evidence', [])
    packed = isinstance(evidence, dict)
    if packed:
        reader = _source_reader(record)
        # Packed sources may share a dictionary for identical well snapshots.
        # Count each captured occurrence before re-interning any changed record.
        direct = [deepcopy(reader(i)) for i in range(len(record.get('cell_sources', [])))]
        extra = [deepcopy(reader(i)) for i in range(len(direct), len(direct) + len(evidence['entries']))]
    else:
        direct = record.get('cell_sources', [])
        extra = evidence
    old_refs = []
    for ref in record.get('record_refs', []):
        snapshot = ref.get('snapshot', {})
        if snapshot.get('capture_schema') != 2:
            old_refs.extend(snapshot.get('all_cell_sources', snapshot.get('cell_sources', [])))
    all_saved = [*direct, *extra, *old_refs, *record.get('all_cell_sources', [])]
    return all_saved, (direct, extra) if packed else None


def _matches(value, old):
    # A legacy structured record may omit empty fields. Compare all values
    # without folding case, reordering additives or rewriting amount strings.
    return isinstance(value, dict) and bool(value) and {**DEFAULT, **value} == old


def _correction_plan(state, payload):
    old, new = _composition(payload.get('before')), _composition(payload.get('after'))
    if old == new:
        raise ValueError('更正后的完整配方须与原配方有差异')
    scopes = payload.get('scopes')
    if (not isinstance(scopes, list) or not scopes or any(not isinstance(s, str) or s not in SCOPES for s in scopes)
            or len(set(scopes)) != len(scopes)):
        raise ValueError('请勾选本次要勘误的记录范围')
    reason = text(payload.get('reason', ''), '勘误原因', 1000)
    if not reason:
        raise ValueError('请填写勘误原因或证据')
    changes, groups, packed_records = [], {}, {}

    def collect(scope, item, label, fields):
        item_id = item['id']
        seen = set()
        for owner, key, position in fields:
            identity = (id(owner), key)
            if identity in seen or not _matches(owner.get(key), old):
                continue
            seen.add(identity)
            impact = groups.setdefault((scope, item_id), {'scope': scope, 'id': item_id, 'label': label,
                                                          'count': 0, 'positions': []})
            impact['count'] += 1
            if len(impact['positions']) < 16:
                impact['positions'].append(position)
            changes.append((scope, item, owner, key, position))

    if any(scope in scopes for scope in ('current_wells', 'ended_wells', 'defaults')):
        for container in state.get('containers', []):
            if 'defaults' in scopes:
                collect('defaults', container, container['name'], [(container, 'medium_defaults', '默认配方')])
            for scope in ('current_wells', 'ended_wells'):
                if scope not in scopes:
                    continue
                active = scope == 'current_wells'
                fields = ((well, 'medium', well_key)
                          for well_key, well in container['wells'].items()
                          if active == (container['status'] == 'active' and well.get('member_status') != 'archived'))
                collect(scope, container, container['name'], fields)
    if 'lab_sources' in scopes:
        for record in state.get('lab_records', []):
            sources, packed = _lab_sources(record)
            fields = ((owner, key, ' · '.join(filter(None, [source.get('container_name'), source.get('well'), position])))
                      for source in sources for owner, key, position in _well_media(source.get('snapshot')))
            collect('lab_sources', record, record.get('title', record['id']), fields)
            if packed is not None and ('lab_sources', record['id']) in groups:
                packed_records[record['id']] = packed
    if 'frozen_sources' in scopes:
        for lot in state.get('frozen_batches', []):
            fields = ((owner, key, ' · '.join(filter(None, [source.get('name'), source.get('well'), position])))
                      for source in lot.get('sources', []) for owner, key, position in _well_media(source.get('snapshot')))
            collect('frozen_sources', lot, lot.get('name', lot['id']), fields)
    counts = Counter(scope for scope, *_ in changes)
    impacts = list(groups.values())
    token_input = [state['revision'], old, new, sorted(scopes), reason, impacts]
    token = hashlib.sha256(json.dumps(token_input, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return {'before': old, 'after': new, 'reason': reason, 'scopes': scopes, 'counts': dict(counts),
            'revision': state['revision'], 'count': len(changes), 'token': token,
            'impacts': impacts[:100], 'impact_count': len(impacts)}, changes, packed_records


def preview(state, payload):
    if not isinstance(payload, dict) or type(payload.get('revision')) is not int or payload['revision'] != state['revision']:
        raise ValueError('工作台数据已有变化，请重新打开配方库并核对影响范围')
    return _correction_plan(state, payload)[0]


def _apply_correction(state, payload, now):
    plan, changes, packed_records = _correction_plan(state, payload)
    if payload.get('confirm') is not True or payload.get('token') != plan['token'] or not changes:
        raise ValueError('请重新预览并确认本次勘误范围')
    records, container_ids = {}, set()
    for scope, item, owner, key, position in changes:
        if scope in ('current_wells', 'ended_wells'):
            item['wells'][position] = {**owner, key: deepcopy(plan['after'])}
            item['wells'][position].pop('medium_recipe', None)
        else:
            owner[key] = deepcopy(plan['after'])
        if scope == 'lab_sources':
            records[item['id']] = item
        elif scope != 'frozen_sources':
            container_ids.add(item['id'])
    for record in records.values():
        if record['id'] in packed_records:
            record['cell_sources'], record['source_evidence'] = packed_records[record['id']]
            compact_record_sources(record)
        record['version'] = record.get('version', 1) + 1
        record['updated_at'] = now
        if len(json.dumps(record, ensure_ascii=False, separators=(',', ':')).encode()) >= 200000:
            raise ValueError('勘误后记录过大，请精简记录后重试')
    correction_id = _new_id('MC-')
    # Event before/after states retain the exact affected records. Store one
    # compact receipt in current state for the library's audit view.
    audit = {key: plan[key] for key in ('before', 'after', 'reason', 'scopes', 'counts', 'count')}
    audit.update(id=correction_id, at=now, revision=state['revision'] + 1)
    state.setdefault('medium_recipe_corrections', []).append(audit)
    return {'title': '完整培养基配方勘误', 'summary': f'{plan["count"]} 处 · {plan["reason"]}',
            'correction_id': correction_id, 'container_ids': sorted(container_ids), 'record_ids': list(records),
            'counts': plan['counts']}


def apply(state, action, payload, now):
    if action in ('recipe_create', 'recipe_new_version'):
        return _save_version(state, action, payload, now)
    if action == 'recipe_apply':
        return _apply_version(state, payload, now)
    if action == 'recipe_correct':
        return _apply_correction(state, payload, now)
    raise ValueError('未知的培养基配方操作')
