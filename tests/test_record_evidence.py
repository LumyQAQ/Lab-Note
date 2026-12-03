"""Domain tests use isolated in-memory culture states; never open the live database."""
import copy
import unittest
from datetime import datetime
from unittest.mock import patch
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
from platform_config import TZ

from lab_records import apply_lab_record, load_schema
from record_evidence import all_cell_sources, direct_cell_sources

NOW = datetime(2026, 11, 15, 12, tzinfo=TZ)


class LabRecordTests(unittest.TestCase):
    def setUp(self):
        self.clock = patch('lab_records.current_time', return_value=NOW)
        self.clock.start()
        self.addCleanup(self.clock.stop)
        self.state = {'revision': 7, 'containers': [{'id': 'C-1', 'name': 'Culture', 'type': '24孔板',
            'status': 'active', 'wells': {'A1': {'cell': 'Test', 'day0': '2026-11-10',
                'experiment': 'old text', 'medium': {'base': 'Medium A'},
                'components': [{'cell': 'Part', 'day0': '2026-11-12'}]}}}]}
        self.history = {'S-1': {'date': '2026-11-14', 'at': '2026-11-14T18:00:00+08:00',
                               'state': copy.deepcopy(self.state)}}

    def payload(self, **changes):
        return {'type': 'flow', 'variant': 'assay', 'title': 'Flow record',
                'record_date': '2026-11-15', 'status': 'draft', **changes}

    def save(self, **changes):
        event = apply_lab_record(self.state, self.payload(**changes), self.history.get)
        return next(r for r in self.state['lab_records'] if r['id'] == event['record_id'])

    def reject(self, **changes):
        before = copy.deepcopy(self.state)
        with self.assertRaises(ValueError):
            self.save(**changes)
        self.assertEqual(self.state, before)

    def test_flow_sorting_sample_values_survive_save_and_exports(self):
        from io import BytesIO
        from xml.etree import ElementTree
        from zipfile import ZipFile
        from lab_exports import record_html
        from word_export import make_word

        sample = {'sample': 'SORT-S1', 'population': 'Population <A>', 'collection': 'Tube B3',
                  'sorted_count': '约1200', 'gate_percent': '12.3', 'purity': '98.5'}
        record = self.save(variant='sorting', tables={'samples': [sample]})
        row = record['tables']['samples'][0]
        self.assertEqual({key: row[key] for key in sample}, sample)
        revised = self.save(id=record['id'], variant='sorting', tables=record['tables'])
        self.assertEqual(revised['tables']['samples'], [row])

        schema = load_schema()
        html = record_html(revised, schema)
        self.assertIn('Population &lt;A&gt;', html)
        with ZipFile(BytesIO(make_word(revised, schema))) as document:
            word = ''.join(ElementTree.fromstring(document.read('word/document.xml')).itertext())
        self.assertIn('流式分选', html)
        for output in (html, word):
            for value in ('SORT-S1', 'Tube B3', '1200', '12.3', '98.5'):
                self.assertIn(value, output)
        self.assertIn('Population <A>', word)

    def test_flow_sorting_gate_percent_and_measured_purity_are_independently_optional(self):
        sorting = self.save(variant='sorting', status='completed', tables={'samples': [
            {'sample': 'Gate only', 'gate_percent': '0'},
            {'sample': 'Purity only', 'purity': '100'},
            {'sample': 'Event counts only', 'gate_events': '30', 'parent_events': '100'},
        ]})
        self.assertEqual([(row['gate_percent'], row['purity']) for row in sorting['tables']['samples']],
                         [('0', ''), ('', '100'), ('', '')])

    def test_flow_sorting_rejects_out_of_range_percentages(self):
        for field in ('gate_percent', 'purity', 'viability'):
            for value in ('-0.1', '100.1'):
                with self.subTest(field=field, value=value):
                    self.reject(variant='sorting', tables={'samples': [{'sample': 'S1', field: value}]})

    def test_existing_flow_assay_keeps_original_sample_columns_when_edited(self):
        from lab_exports import record_html

        sample = {'row_id': 'ROW-LEGACY', 'sample': 'ANALYSIS-S1', 'events': '8421', 'file': 'analysis.fcs'}
        record = self.save(tables={'samples': [sample]})
        revised = self.save(id=record['id'], title='Analysis revised', tables=record['tables'])
        self.assertEqual((revised['type'], revised['variant']), ('flow', 'assay'))
        row = revised['tables']['samples'][0]
        self.assertEqual({key: row[key] for key in sample}, sample)
        html = record_html(revised, load_schema())
        for value in ('流式分析', 'ANALYSIS-S1', '8421', 'analysis.fcs'):
            self.assertIn(value, html)

    def test_reference_captures_share_frozen_source_evidence(self):
        import json
        source = {'container_id':'C-1', 'well':'A1'}
        self.state['containers'][0]['wells']['A1']['notes'] = 'unique well annotation'
        parent = self.save(cell_sources=[source], tables={'results':[
            {'sample':str(i), 'notes':'X' * 2000} for i in range(200)
        ]})
        sibling1 = self.save(record_refs=[parent['id']])
        sibling2 = self.save(record_refs=[parent['id']])
        child = self.save(cell_sources=[source], record_refs=[sibling1['id'], sibling2['id']])
        serialized = json.dumps(child)
        self.assertEqual(serialized.count('unique well annotation'), 1)
        self.assertLess(len(serialized), 20_000)
        self.assertEqual(sibling1['record_refs'][0]['snapshot']['table_counts']['results'], 200)
        direct, inherited = all_cell_sources(child)
        self.assertEqual(direct['table_key'], 'C-1|A1|')
        self.assertTrue(inherited['table_key'].startswith('OBS|C-1|A1||'))
        self.assertEqual(inherited['snapshot']['notes'], 'unique well annotation')

    def test_legacy_capture_survives_a_save_until_explicit_refresh(self):
        from lab_exports import record_html
        parent = self.save(cell_sources=[{'container_id':'C-1','well':'A1'}],
                           tables={'results':[{'sample':'full legacy result'}]})
        child = self.save(record_refs=[parent['id']])
        legacy_snapshot = copy.deepcopy(parent)
        legacy_snapshot['all_cell_sources'] = all_cell_sources(legacy_snapshot)
        for key in ('record_refs', 'source_evidence', 'source_containers'):
            legacy_snapshot.pop(key, None)
        legacy_ref = {
            **{key:parent[key] for key in ('id','title','type','variant','status','version')},
            'captured_at':NOW.isoformat(), 'snapshot':legacy_snapshot
        }
        child['all_cell_sources'] = all_cell_sources(child)
        child['record_refs'] = [legacy_ref]
        child.pop('source_evidence')
        child.pop('source_containers')
        self.save(id=parent['id'], title='Renamed upstream')
        reopened = self.save(id=child['id'], record_refs=[parent['id']])
        self.assertEqual(reopened['record_refs'], [legacy_ref])
        self.assertEqual(all_cell_sources(reopened)[0]['snapshot']['cell'], 'Test')
        self.assertIn('full legacy result', record_html(reopened, load_schema()))
        refreshed = self.save(id=child['id'], record_refs=[parent['id']], refresh_refs=True)
        self.assertEqual(refreshed['record_refs'][0]['version'], 2)
        self.assertEqual(refreshed['record_refs'][0]['captured_state_revision'], 7)
        self.assertNotIn('tables', refreshed['record_refs'][0]['snapshot'])

    def test_shared_inherited_well_fields_keep_many_distinct_observations_small(self):
        import json
        wells = self.state['containers'][0]['wells']
        annotations = 'shared note ' * 190
        for n in range(120):
            wells[str(n)] = {'cell': 'fixture', 'notes': annotations,
                             'components': [{'cell':'detail','notes':annotations,'well':str(n)}]}
        refs = [{'container_id':'C-1','well':str(n)} for n in range(120)]
        parent = self.save(cell_sources=refs)
        self.assertLess(len(json.dumps(parent)), 200_000)
        wells['58']['notes'] = 'current well changed after capture'
        retained = self.save(id=parent['id'], cell_sources=refs)
        self.assertEqual(direct_cell_sources(retained), direct_cell_sources(parent))
        child = self.save(record_refs=[parent['id']])
        serialized = json.dumps(child)
        self.assertLess(len(serialized), 200_000)
        observed = all_cell_sources(json.loads(serialized))
        self.assertEqual(len(observed), 120)
        self.assertEqual(observed[58]['snapshot']['notes'], annotations)
        self.assertEqual(observed[58]['snapshot']['components'][0]['well'], '58')
