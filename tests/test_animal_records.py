"""Animal record and specimen provenance tests with synthetic, isolated data."""
import sys as _sys
from pathlib import Path as _Path
_APP_DIR = str(_Path(__file__).resolve().parents[1] / 'app')
if _APP_DIR not in _sys.path:
    _sys.path.insert(0, _APP_DIR)

import copy
from datetime import datetime
from io import BytesIO
import json
import tempfile
import unittest
from xml.etree import ElementTree
from zipfile import ZipFile

from record_evidence import all_cell_sources, reference_rows
from lab_exports import record_html
from lab_records import apply_lab_record, load_schema
from platform_config import TZ
from store import Conflict, Store
from word_export import make_word


NOW = datetime(2025, 3, 1, 12, tzinfo=TZ)
DAY = NOW.date().isoformat()


def study_form(**changes):
    return {'type': 'animal', 'variant': 'study', 'title': '合成动物记录', 'record_date': DAY,
            'status': 'completed', 'data': {'species': '示例物种', 'strain': '品系甲', 'model': '模型甲',
                'objective': '核对记录', 'approval_id': 'DEMO-001', 'operator': '示例人员',
                'endpoint_notes': '示例终点备注', 'result_notes': '示例结果备注'},
            'tables': {'animals': [{'animal_id': ' M-01 ', 'group': '甲组', 'cage': 'C1', 'sex': '雌',
                                    'status': '已登记'}, {'animal_id': 'M-02'}],
                       'observations': [{'animal_id': 'ｍ－０１', 'observed_on': DAY, 'weight_g': '20.5',
                                         'tumor_volume_mm3': '0', 'imaging_readout': '示例信号',
                                         'clinical_readout': '示例观察'}],
                       'specimens': [{'animal_id': 'm-01', 'sample_id': ' S-01 ', 'material': '材料甲',
                                      'collected_on': DAY, 'site': '部位甲', 'storage': '位置甲'}]}, **changes}


def assay_form(study, **changes):
    row_id = study['tables']['specimens'][0]['row_id']
    key = f"ANIMAL|{study['id']}|{row_id}"
    return {'type': 'flow', 'variant': 'assay', 'title': '合成读数记录', 'record_date': DAY,
            'record_refs': [study['id']], 'tables': {'samples': [{'sample': '读数甲', 'source': key}]},
            **changes}


def word_text(record):
    with ZipFile(BytesIO(make_word(record, load_schema()))) as doc:
        return ''.join(ElementTree.fromstring(doc.read('word/document.xml')).itertext())


class AnimalRecordTests(unittest.TestCase):
    def setUp(self):
        self.state = {'revision': 0, 'containers': []}

    def save(self, payload):
        event = apply_lab_record(self.state, payload, lambda _: None, saved_at=NOW)
        return next(record for record in self.state['lab_records'] if record['id'] == event['record_id'])

    def reject(self, payload):
        before = copy.deepcopy(self.state)
        with self.assertRaises(ValueError):
            self.save(payload)
        self.assertEqual(self.state, before)

    def test_round_trip_preserves_identity_readings_and_stable_rows(self):
        saved = self.save(study_form())
        self.assertTrue(saved['id'].startswith('ANIM-'))
        self.assertEqual(saved['tables']['observations'][0]['animal_id'], 'M-01')
        self.assertEqual(saved['tables']['specimens'][0]['animal_id'], 'M-01')
        self.assertEqual(saved['tables']['specimens'][0]['sample_id'], 'S-01')
        self.assertEqual(saved['tables']['observations'][0]['tumor_volume_mm3'], '0')
        self.assertEqual(saved['tables']['observations'][0]['weight_g'], '20.5')
        self.assertTrue(all(row['row_id'] for rows in saved['tables'].values() for row in rows))
        edited = self.save(study_form(id=saved['id'], tables=json.loads(json.dumps(saved['tables']))))
        self.assertEqual(edited['tables'], saved['tables'])
        self.assertEqual(edited['version'], 2)
        self.assertEqual(self.state['containers'], [])

    def test_invalid_identity_measurements_and_actual_dates_are_atomic(self):
        cases = [('animals', {'animal_id': ' ｍ－０１ '}), ('animals', {'animal_id': '   ', 'group': '乙组'}),
                 ('observations', {'animal_id': 'M-99', 'observed_on': DAY}),
                 ('observations', {'weight_g': '1', 'observed_on': DAY}),
                 ('observations', {'animal_id': 'M-01', 'weight_g': '1'}),
                 ('observations', {'animal_id': 'M-01', 'observed_on': '2025-02-30'}),
                 ('observations', {'animal_id': 'M-01', 'observed_on': '2025-03-02'}),
                 ('observations', {'animal_id': 'M-01', 'observed_on': DAY, 'weight_g': '0'}),
                 ('observations', {'animal_id': 'M-01', 'observed_on': DAY, 'weight_g': 'Infinity'}),
                 ('observations', {'animal_id': 'M-01', 'observed_on': DAY, 'tumor_volume_mm3': '-1'}),
                 ('specimens', {'sample_id': ' s-01', 'animal_id': 'M-02', 'collected_on': DAY}),
                 ('specimens', {'sample_id': 'S-02', 'animal_id': 'unknown', 'collected_on': DAY}),
                 ('specimens', {'sample_id': 'S-02', 'collected_on': DAY}),
                 ('specimens', {'animal_id': 'M-01', 'collected_on': DAY}),
                 ('specimens', {'sample_id': 'S-02', 'animal_id': 'M-01', 'collected_on': '2025-03-02'}),
                 ('specimens', {'sample_id': 'S-02', 'animal_id': 'M-01', 'collected_on': DAY,
                                'row_id': 'bad|key'})]
        for name, row in cases:
            with self.subTest(table=name, row=row):
                form = study_form()
                form['tables'][name].append(row)
                self.reject(form)
        self.reject(study_form(tables={}))

    def test_draft_retains_partial_entries_but_only_identified_specimens_can_be_used(self):
        tables = {'animals': [{'animal_id': 'A'}, {'animal_id': ' '}],
                  'observations': [{'notes': '待核对观察'}],
                  'specimens': [{'sample_id': '无动物编号'}, {'animal_id': 'A'},
                                {'animal_id': 'A', 'sample_id': '有来源'}]}
        draft = self.save(study_form(status='draft', tables=tables))
        self.assertEqual(len(draft['tables']['animals']), 1)
        for row in draft['tables']['specimens']:
            form = assay_form(draft)
            form['tables']['samples'][0]['source'] = f"ANIMAL|{draft['id']}|{row['row_id']}"
            if row['sample_id'] == '有来源':
                self.save(form)
            else:
                self.reject(form)
        self.save(study_form(status='planned', tables={}))
        with_unknown = {'animals': [{'animal_id': 'A'}], 'specimens': [{'animal_id': 'missing'}]}
        self.reject(study_form(status='draft', tables=with_unknown))

    def test_all_readout_sources_and_no_cell_or_placement_sources(self):
        study = self.save(study_form())
        form = assay_form(study)
        sample = form['tables']['samples'][0]
        for kind, stages in {'flow': ['assay'], 'western': ['protein', 'bca', 'blot'],
                             'pcr': ['extraction', 'pcr', 'qpcr'], 'elisa': ['assay'], 'luci': ['assay']}.items():
            for stage in stages:
                with self.subTest(kind=kind, stage=stage):
                    table = 'lanes' if stage == 'blot' else 'samples'
                    saved = self.save({**form, 'type': kind, 'variant': stage, 'tables': {table: [sample]}})
                    self.assertEqual(saved['tables'][table][0]['source'], sample['source'])
                    self.assertEqual(all_cell_sources(saved), [])
                    self.assertEqual(saved['cell_sources'], [])
        for col in ('source', 'destination'):
            self.reject({**form, 'type': 'infection', 'variant': 'lentiviral',
                         'tables': {'samples': [{'sample': '行甲', col: sample['source']}]}})
        self.reject({**form, 'source_groups': [{'id': 'group', 'name': '组', 'members': [sample['source']]}]})

    def test_study_scopes_equal_identifiers_and_keeps_normal_cell_and_record_links(self):
        self.state['containers'] = [{'id': 'C-demo', 'type': '6孔板', 'name': '合成培养板',
                                     'wells': {'A1': {'cell': '合成培养样本'}}}]
        upstream = self.save({'type': 'drug', 'variant': 'stock', 'title': '合成上游', 'record_date': DAY})
        rows = study_form()['tables']
        rows['specimens'][0]['row_id'] = 'fixed-row'
        assigned = copy.deepcopy(rows)
        assigned['animals'][0]['source'] = 'C-demo|A1|'
        assigned['observations'][0]['event'] = '当日检查'
        first = self.save(study_form(tables=assigned, record_refs=[upstream['id']],
                                     cell_sources=[{'container_id': 'C-demo', 'well': 'A1'}]))
        second = self.save(study_form(title='第二个合成实验', tables=rows))
        self.assertEqual(first['record_refs'][0]['snapshot']['id'], upstream['id'])
        self.assertEqual(first['cell_sources'][0]['snapshot']['cell'], '合成培养样本')
        self.assertEqual(first['tables']['animals'][0]['source'], 'C-demo|A1|')
        self.assertIn('当日检查', word_text(first))
        form = assay_form(first, record_refs=[first['id'], second['id']])
        form['tables']['samples'].append(assay_form(second)['tables']['samples'][0])
        form['tables']['samples'].append({'sample': '培养样本', 'source': 'C-demo|A1|'})
        child = self.save(form)
        self.assertEqual(len(all_cell_sources(child)), 1)
        self.assertEqual(all_cell_sources(child)[0]['well'], 'A1')
        self.assertEqual(len(child['animal_source_labels']), 2)
        for study in (first, second):
            self.assertIn(study['title'], child['animal_source_labels'][f"ANIMAL|{study['id']}|fixed-row"])

    def test_unidentified_legacy_rows_do_not_become_selectable(self):
        legacy = self.save(study_form())
        legacy['tables']['animals'].append({'animal_id': ' '})
        legacy['tables']['specimens'].extend([
            {'sample_id': 'legacy', 'animal_id': '', 'row_id': 'ambiguous-row'},
            {'sample_id': 'missing-row', 'animal_id': 'M-01'}])
        for suspect in ('ambiguous-row', 'missing-row'):
            form = assay_form(legacy)
            form['tables']['samples'][0]['source'] = f"ANIMAL|{legacy['id']}|{suspect}"
            self.reject(form)

    def test_frozen_source_survives_edits_reorder_and_forged_or_invalid_refresh(self):
        study = self.save(study_form())
        form = assay_form(study)
        key = form['tables']['samples'][0]['source']
        derived = self.save(form)
        capture = derived['record_refs'][0]['snapshot']
        self.assertNotIn('tables', capture)
        self.assertEqual([r['row_id'] for r in reference_rows(capture, 'specimens')],
                         [r['row_id'] for r in study['tables']['specimens']])
        label = derived['animal_source_labels'][key]
        for part in ('M-01', 'S-01', '甲组', '材料甲', study['title'], study['id'], 'v1'):
            self.assertIn(part, label)
        for other_key in ('ANIMAL|unlinked|ROW-a', 'ANIMAL|'+study['id']+'|not-a-specimen-row'):
            self.reject({**form, 'animal_source_labels': {other_key: '伪造名称'},
                         'tables': {'samples': [{'sample': '行', 'source': other_key}]}})
        self.reject({**form, 'record_refs': [], 'animal_source_labels': {key: '伪造来源'}})
        self.reject({**form, 'record_refs': [dict(id=study['id'], snapshot=study)]})

        tables = copy.deepcopy(study['tables'])
        tables['animals'].reverse()
        tables['specimens'][0]['sample_id'] = 'S-修改'
        tables['specimens'].insert(0, {'animal_id': 'M-02', 'sample_id': 'S-02', 'collected_on': DAY})
        self.save(study_form(id=study['id'], title='已更名上游', tables=tables))
        held = self.save({**form, 'id': derived['id']})
        self.assertEqual(held['animal_source_labels'][key], label)
        self.assertEqual(held['record_refs'], derived['record_refs'])
        refreshed = self.save({**form, 'id': derived['id'], 'refresh_refs': True})
        self.assertIn('S-修改', refreshed['animal_source_labels'][key])
        self.assertIn('v2', refreshed['animal_source_labels'][key])
        self.assertNotIn('S-02', refreshed['animal_source_labels'][key])
        self.save(study_form(id=study['id'], tables={**tables, 'specimens': []}))
        self.reject({**form, 'id': derived['id'], 'refresh_refs': True})
        refresh_only = {k: v for k, v in form.items() if k != 'tables'}
        self.reject({**refresh_only, 'id': derived['id'], 'refresh_refs': True})
        self.assertEqual(self.save({**form, 'id': derived['id']})['record_refs'], refreshed['record_refs'])

    def test_default_exports_and_flat_upstream_snapshot_have_readable_provenance(self):
        study = self.save(study_form())
        for output in (record_html(study, load_schema()), word_text(study)):
            for text in ('核对记录', '品系甲', 'DEMO-001', 'M-01', 'S-01', '甲组', '材料甲', '20.5',
                         '示例信号', '示例观察', '位置甲', '示例终点备注', '示例结果备注'):
                self.assertIn(text, output)
        child = self.save(assay_form(study))
        grandchild = self.save({'type': 'western', 'variant': 'bca', 'record_date': DAY,
                                'title': '合成二级引用', 'record_refs': [child['id']]})
        self.assertNotIn('record_refs', grandchild['record_refs'][0]['snapshot'])
        self.assertEqual(json.loads(json.dumps(child))['tables'], child['tables'])
        for record in (child, grandchild):
            for output in (record_html(record, load_schema()), word_text(record)):
                for text in ('M-01', 'S-01', '甲组', '材料甲', study['title'], study['id'], 'v1'):
                    self.assertIn(text, output)
                self.assertNotIn('ANIMAL|', output)
        self.reject({**assay_form(study), 'record_refs': [child['id']]})

    def test_store_history_and_conflict_use_captured_reference_version(self):
        with tempfile.TemporaryDirectory() as root:
            store = Store(root)

            def save(payload):
                return store.mutate('lab_record_save', payload, store.state()['revision'])

            study = save(study_form())['lab_records'][0]
            form = assay_form(study)
            derived = save(form)['lab_records'][1]
            baseline = store.state()['revision']
            snapshot = store.snapshot()
            save(study_form(id=study['id'], title='其他窗口修改'))
            for refresh, expected in ((False, 'unrelated'), (True, 'dependency_changed')):
                with self.subTest(refresh=refresh), self.assertRaises(Conflict) as caught:
                    store.mutate('lab_record_save', {**form, 'id': derived['id'], 'base_version': 1,
                                 'base_revision': baseline, 'refresh_refs': refresh}, baseline)
                self.assertEqual(caught.exception.conflict['level'], expected)
            held = save({**form, 'id': derived['id']})['lab_records'][1]
            self.assertEqual(held['record_refs'], derived['record_refs'])
            self.assertEqual(store.get_lab_record(derived['id'], snapshot['id']), derived)
            self.assertEqual(Store(root).get_lab_record(derived['id']), held)


if __name__ == '__main__':
    unittest.main()
