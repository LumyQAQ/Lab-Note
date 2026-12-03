"""Animal study identities and specimen sources from captured notebook references."""
from decimal import Decimal
import unicodedata


def _identifier(value):
    return unicodedata.normalize('NFKC', value).strip().casefold() if isinstance(value, str) else ''


def _index_rows(rows, field, label):
    indexed = {}
    for row in rows:
        key = _identifier(row[field])
        if key:
            if key in indexed:
                raise ValueError(f'同一动物实验内的{label}不能重复：{row[field]}')
            indexed[key] = row
    return indexed


def validate_animal_tables(tables, status):
    """Resolve entered links to displayed roster IDs; allow unfinished draft rows."""
    animals = _index_rows(tables['animals'], 'animal_id', '动物编号')
    if status in {'running', 'completed'} and not animals:
        raise ValueError('进行中或已完成的动物实验须至少登记一个动物编号')
    _index_rows(tables['specimens'], 'sample_id', '样本编号')
    for row in tables['specimens']:
        if '|' in row['row_id']:
            raise ValueError('样本数据行编号不能包含竖线')
    for row in tables['observations']:
        if row['weight_g'] and Decimal(row['weight_g']) == 0:
            raise ValueError('体重须大于 0 g')
    for table in ('observations', 'specimens'):
        for row in tables[table]:
            if row['animal_id']:
                animal = animals.get(_identifier(row['animal_id']))
                if animal is None:
                    raise ValueError(f'请先在动物个体与分组表登记动物编号：{row["animal_id"]}')
                row['animal_id'] = animal['animal_id']


def specimen_source_labels(refs):
    """Index eligible specimens from the selected study versions; never consult live records."""
    from record_evidence import reference_rows
    labels = {}
    for ref in refs:
        study = ref['snapshot']
        if (study.get('type'), study.get('variant')) != ('animal', 'study'):
            continue
        animals = {key: row for row in reference_rows(study, 'animals') if (key := _identifier(row.get('animal_id')))}
        origin = f"{ref['title']}（{ref['id']} · v{ref['version']}）"
        for row in reference_rows(study, 'specimens'):
            row_id, sample_id = row.get('row_id'), row.get('sample_id')
            animal = animals.get(_identifier(row.get('animal_id', '')))
            if not _identifier(row_id) or row_id != row_id.strip() or '|' in row_id:
                continue
            if not _identifier(sample_id) or not animal:
                continue
            parts = (f"动物 {animal['animal_id']}", f'样本 {sample_id}', animal.get('group'), row.get('material'), origin)
            labels[f"ANIMAL|{ref['id']}|{row_id}"] = ' · '.join(filter(None, parts))
    return labels


def protect_room_evidence(state, prior, tables):
    """The ordinary ANIM editor may annotate source rows, but cannot detach inventory or dosing receipts."""
    protect_colony_roster(state, prior, tables)
    study_id = prior.get('id')
    expected = {r['row_id']: r['frozen_batch_id'] for r in prior.get('tables', {}).get('specimens', [])
                if r.get('frozen_batch_id')}
    if study_id:
        for lot in state.get('frozen_batches', []):
            for key in ('animal_specimen', 'bound_animal_source'):
                origin = lot.get(key) or {}
                if origin.get('study_id') == study_id and origin.get('specimen_row_id'):
                    expected[origin['specimen_row_id']] = lot['id']
    prior_tables = prior.get('tables', {})
    old_animals = {_identifier(r.get('animal_id')):r.get('row_id') for r in prior_tables.get('animals', [])}
    new_animals = {_identifier(r.get('animal_id')):r.get('row_id') for r in tables['animals']}
    old_samples = {r['row_id']: r for r in prior_tables.get('specimens', [])}
    for row in tables['specimens']:
        old = old_samples.get(row['row_id'])
        if row['row_id'] in expected and old and (
                old_animals.get(_identifier(old.get('animal_id'))) != new_animals.get(_identifier(row.get('animal_id')))):
            raise ValueError('已冻存的取材样本须保留原动物身份。')
    actual = {r['row_id']: r['frozen_batch_id'] for r in tables['specimens'] if r.get('frozen_batch_id')}
    if actual != expected:
        raise ValueError('已同步的样本须保留原行和冻存批次。新增入库请从动物房选择样本。')

    prior_obs = {r['row_id']: r for r in prior.get('tables', {}).get('observations', [])
                 if r.get('operation_id')}
    current_obs = {r['row_id']: r for r in tables['observations'] if r.get('operation_id')}
    if prior_obs.keys() != current_obs.keys():
        raise ValueError('动物房操作有独立凭据。请保留原观察行，需要更正时可撤销或补记。')
    for rid, old in prior_obs.items():
        current = current_obs[rid]
        if old_animals.get(_identifier(old.get('animal_id'))) != new_animals.get(_identifier(current.get('animal_id'))):
            raise ValueError('动物房操作凭据须保留原动物身份。')
        # Renaming an animal along with its observations is supported by the ledger.
        editable = {'animal_id','notes','clinical_readout','imaging_readout'}
        if any(current.get(k, '') != old.get(k, '') for k in (old.keys() | current.keys()) - editable):
            raise ValueError('已登记的动物房操作请保留原测量及给药凭据，可在观察备注中补记更正。')


def protect_colony_roster(state, prior, tables):
    """An ordinary study edit may correct labels. Keep identities already used in colony evidence."""
    room = state.get('animal_room') or {}
    colony = room.get('colony') or {}
    departures = room.get('study_departures', {})
    if not (colony or departures) or not prior.get('id'):
        return
    from animal_room_model_view import roster_id
    from colony_view import genotype_label

    profiles = colony.get('animals', {})
    referenced = set(profiles)
    for profile in profiles.values():
        referenced.update((profile.get('sire_key'),profile.get('dam_key')))
    for pair in colony.get('pairings', {}).values():
        referenced.add(pair.get('sire_key'))
        referenced.update(pair.get('dam_keys', []))
    for litter in colony.get('litters', {}).values():
        referenced.update(litter.get('child_keys', []))
    aliases = room.get('enrolled_keys', {})
    by_id = {r['row_id']: r for r in tables['animals']}
    for old in prior.get('tables', {}).get('animals', []):
        rid = roster_id(prior['id'],old)
        native = prior['id'] + '|' + rid
        key = aliases.get(native, native)
        if key not in referenced and native not in departures:
            continue
        row = by_id.get(rid)
        if not row or not _identifier(row.get('animal_id')):
            raise ValueError('该个体有关联繁育或 PCR 记录，须保留原行和动物编号。退组可在动物房登记。')
        if row.get('cage','') != old.get('cage',''):
            raise ValueError('该个体已有繁育履历，请从动物房登记转笼，以保留前后笼位和实际日期。')
        profile = profiles.get(key, {})
        strain = colony.get('strains', {}).get(profile.get('strain_id'), {})
        confirmed = genotype_label(profile.get('calls', {}), strain.get('loci', []))
        if confirmed and row.get('genotype', '') not in (old.get('genotype', ''), confirmed):
            raise ValueError('该个体已有结构化基因型。请在位点判读或鉴定 PCR 中更正，以保留原证据。')
