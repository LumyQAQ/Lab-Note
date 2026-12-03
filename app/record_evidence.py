"""Read frozen lab evidence from legacy and compact records."""
from collections import defaultdict
import json


def reference_rows(snapshot, table):
    return snapshot.get('row_evidence', snapshot.get('tables', {})).get(table, [])


def compact_record_sources(record):
    """Share repeated strings and JSON values across larger frozen observations."""
    direct, sources = record['cell_sources'], record['source_evidence']

    def size(value):
        return len(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))

    snapshots = [source.get('snapshot') for source in direct]
    snapshot_size = size(snapshots)
    original_size = size(sources) + snapshot_size
    if original_size < 60_000:
        return
    ids, values = {}, []

    def intern(value):
        # 0 is an object with alternating key/value indices, 1 is an array.
        if isinstance(value, dict):
            value = (0, *(intern(part) for pair in value.items() for part in pair))
        elif isinstance(value, list):
            value = (1, *map(intern, value))
        key = (type(value), value)
        if key not in ids:
            ids[key] = len(values)
            values.append(value)
        return ids[key]

    entries = [intern(source) for source in sources]
    direct_indices = [intern(snapshot) for snapshot in snapshots] if snapshot_size >= 60_000 else []
    packed = {'entries': entries, 'values': [list(value) if isinstance(value, tuple) else value for value in values]}
    if direct_indices:
        packed['direct'] = direct_indices
    if size(packed) < (original_size if direct_indices else original_size - snapshot_size):
        record['source_evidence'] = packed
        if direct_indices:
            record['cell_sources'] = [{key:value for key, value in source.items() if key != 'snapshot'} for source in direct]


def _source_reader(record):
    direct = record.get('cell_sources', [])
    extra = record.get('source_evidence', [])
    packed_direct = []
    if isinstance(extra, dict):
        values = extra['values']
        indices = extra['entries']
        decoded = {}

        def expand(index):
            if index not in decoded:
                value = values[index]
                if isinstance(value, list):
                    if value[0] == 0:
                        parts = iter(value[1:])
                        value = {expand(key):expand(item) for key, item in zip(parts, parts)}
                    else:
                        value = [expand(item) for item in value[1:]]
                decoded[index] = value
            return decoded[index]

        read_extra = lambda i: expand(indices[i])
        packed_direct = extra.get('direct', [])
    else:
        read_extra = extra.__getitem__

    def source(item):
        index = item if isinstance(item, int) else item[0]
        if index < len(direct):
            value = direct[index]
            if packed_direct:
                value = {**value, 'snapshot':expand(packed_direct[index])}
        else:
            value = read_extra(index - len(direct))
        return value if isinstance(item, int) else {**value, 'captured_at':item[1]}

    return source


def direct_cell_sources(record):
    direct = record.get('cell_sources', [])
    pool = record.get('source_evidence')
    if not isinstance(pool, dict) or not pool.get('direct'):
        return direct
    read = _source_reader(record)
    return [read(i) for i in range(len(direct))]


def reference_sources(record, ref, read_source=None):
    snapshot = ref['snapshot']
    if snapshot.get('capture_schema') == 2:
        read = read_source or _source_reader(record)
        return [read(item) for item in snapshot.get('source_indices', [])]
    return snapshot.get('all_cell_sources', snapshot.get('cell_sources', []))


def _group_sources(group, read_source):
    if 'source_indices' not in group:
        return group
    return {**{key:value for key, value in group.items() if key != 'source_indices'}, 'sources': [
        {**read_source(item), 'table_key': key}
        for key, item in zip(group['members'], group['source_indices'])
    ]}


def direct_source_groups(record):
    read = _source_reader(record)
    return [_group_sources(group, read) for group in record.get('source_groups', [])]


def reference_groups(record, ref, read_source=None):
    snapshot = ref['snapshot']
    if snapshot.get('capture_schema') == 2:
        read = read_source or _source_reader(record)
        return [_group_sources(group, read) for group in snapshot.get('groups', [])]
    return snapshot.get('all_source_groups', snapshot.get('source_groups', []))


def all_cell_sources(record):
    if 'source_evidence' not in record and 'all_cell_sources' in record:
        return record['all_cell_sources']
    read = _source_reader(record)
    direct = [read(i) for i in range(len(record.get('cell_sources', [])))]
    result = [{**source, 'table_key':source['key']} for source in direct]
    seen = {source['table_key'] for source in result}
    for ref in record.get('record_refs', []):
        for source in reference_sources(record, ref, read):
            key = 'OBS|' + source['key'] + '|' + source['observed_at']
            if key not in seen:
                result.append({**source, 'table_key':key})
                seen.add(key)
    return result


def all_source_groups(record):
    if 'source_evidence' not in record and 'all_source_groups' in record:
        return record['all_source_groups']
    result = [{**group, 'table_key':group['key']} for group in direct_source_groups(record)]
    read = _source_reader(record)
    for ref in record.get('record_refs', []):
        for group in reference_groups(record, ref, read):
            key = group.get('table_key', group['key'])
            suffix = key if key.startswith('OBS_GROUP|') else group['id']
            result.append({**group, 'table_key':f"OBS_GROUP|{ref['id']}|{ref['version']}|{suffix}"})
    return result


def source_containers(record):
    if 'source_containers' in record:
        return record['source_containers']
    return list({source['container_id']: {
        'id':source['container_id'], 'name':source['container_name']
    } for source in all_cell_sources(record)}.values())


_ROW_FIELDS = {
    ('western', 'protein'): {'samples': ('row_id','sample','source','group','volume','volume_unit','location')},
    ('western', 'bca'): {'samples': ('row_id','sample','source','well','protein_concentration','unit')},
    ('pcr', 'extraction'): {'samples': ('row_id','sample','source','concentration','unit','ratio260280','ratio260230')},
    ('animal', 'study'): {'animals': ('row_id','animal_id','group','ear_code'),
                          'specimens': ('row_id','animal_id','sample_id','material','collected_on','frozen_batch_id')},
}
_SUMMARY_FIELDS = ('objective', 'drug_name', 'supplier', 'catalog', 'lot', 'stock_concentration',
                   'stock_unit', 'aliquot_volume', 'aliquot_unit', 'expiry',
                   'material', 'species', 'strain', 'model', 'analyte')
_REFERENCE_FIELDS = ('id', 'title', 'type', 'variant', 'status', 'version', 'record_date')


def _reference_summary(record):
    from lab_attachments import record_attachment_ids
    tables = record.get('tables', {})
    summary = {key: record[key] for key in _REFERENCE_FIELDS if key in record}
    summary.update(capture_schema=2, table_counts={key:len(rows) for key, rows in tables.items()},
                   file_count=len(record.get('files', [])),
                   observation_count=len(record.get('well_observations', [])))
    data = record.get('data', {})
    summary['data'] = {key: data[key] if len(data[key]) <= 240 else data[key][:239] + '…'
                       for key in _SUMMARY_FIELDS if data.get(key)}
    evidence = {key: [{field:row[field] for field in fields if row.get(field)}
                      for row in tables.get(key, [])]
                for key, fields in _ROW_FIELDS.get((record['type'],record['variant']), {}).items()}
    if evidence:
        summary['row_evidence'] = evidence
    for key in ('animal_source_labels', 'gel_animal_origins'):
        if record.get(key):
            summary[key] = record[key]
    if attachment_ids := record_attachment_ids({'gel_workbench': record.get('gel_workbench', {})}):
        summary['attachment_ids'] = sorted(attachment_ids)
    return summary


class RecordEvidence:
    """Give every full frozen source one slot across the record's references and groups."""
    def __init__(self, direct):
        self.direct = direct
        self.extra = []
        self._prior = None
        self._read_prior = None
        self._slots = defaultdict(list)
        for i, source in enumerate(direct):
            self._slots[self._identity(source)].append((i, source))

    @staticmethod
    def _identity(source):
        return (source['key'], source.get('observed_at'), source.get('state_revision'))

    def _index(self, source):
        canonical = {key: value for key, value in source.items() if key != 'table_key'}
        slots = self._slots[self._identity(source)]
        for index, registered in slots:
            if canonical == registered:
                return index
            if (canonical.keys() == registered.keys() and 'captured_at' in canonical and
                    all(value == registered[key] for key, value in canonical.items() if key != 'captured_at')):
                return [index, canonical['captured_at']]
        index = len(self.direct) + len(self.extra)
        self.extra.append(canonical)
        slots.append((index, canonical))
        return index

    def pack_groups(self, groups):
        return [{**{key:value for key, value in group.items() if key != 'sources'},
                 'source_indices':[self._index(source) for source in group['sources']]}
                for group in groups]

    def capture(self, record, captured_at, revision):
        snapshot = _reference_summary(record)
        self._pack_reference(snapshot, all_cell_sources(record), all_source_groups(record))
        return {**{key:snapshot[key] for key in _REFERENCE_FIELDS if key in snapshot},
                'captured_at':captured_at, 'captured_state_revision':revision, 'snapshot':snapshot}

    def retain(self, record, ref):
        snapshot = dict(ref['snapshot'])
        if snapshot.get('capture_schema') == 2:
            if self._prior is not record:
                self._prior = record
                self._read_prior = _source_reader(record)
            self._pack_reference(snapshot, reference_sources(record, ref, self._read_prior),
                                 reference_groups(record, ref, self._read_prior))
        return {**ref, 'snapshot':snapshot}

    def _pack_reference(self, snapshot, sources, groups):
        snapshot['source_indices'] = [self._index(source) for source in sources]
        if groups:
            snapshot['groups'] = self.pack_groups(groups)
