"""Isolated transactional tests for recovered sorting sample destinations."""
import io
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.etree import ElementTree

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
from lab_exports import record_html
from lab_records import load_schema
from record_evidence import direct_source_groups
from store import Conflict, Store, current_time
from word_export import make_word


class FlowSortDestinationsTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.store = Store(Path(temporary.name))
        self.today = current_time().date().isoformat()
        self.command('lab_record_save', **self.record_payload())
        self.row1, self.row2 = [row['row_id'] for row in self.record()['tables']['samples']]

    def record_payload(self, **changes):
        return {'type': 'flow', 'variant': 'sorting', 'title': 'Sorting fixture',
                'status': 'completed', 'record_date': self.today,
                'tables': {'samples': [{'sample': 'Input', 'collection': 'T1', 'population': 'Positive'},
                                       {'sample': 'Input', 'collection': 'T2', 'population': 'Negative'}]},
                **changes}

    def command(self, action, **payload):
        return self.store.mutate(action, payload, self.store.state()['revision'])

    def record(self):
        return self.store.state()['lab_records'][0]

    def destination(self, **changes):
        record = self.record()
        return self.command('flow_sort_destination', record_id=record['id'],
                            **{'version': record['version'], 'row_id': self.row1,
                               'mode': 'plant', 'cell': 'Positive cells', 'kind': '细胞系',
                               'wells': ['A1'], **changes})

    def test_full_backup_restores_destination_record_and_well_link(self):
        from backup_import import BackupImporter
        from test_backup_import import bundle
        before = self.destination(new_container={'name': 'Destination', 'type': '6孔板'})
        with TemporaryDirectory() as directory:
            target = Store(Path(directory))
            importer = BackupImporter(target)
            preview = importer.preview(bundle(self.store))
            result = importer.commit(preview['import_id'], preview['current_revision'], True)['state']
            self.assertEqual(result['lab_records'], before['lab_records'])
            self.assertEqual(result['containers'], before['containers'])
            self.assertEqual(target.events(before['containers'][0]['id'])[0]['entry']['record_id'], self.record()['id'])

    def test_plant_new_plate_uses_distinct_rows_for_different_cells_and_undo(self):
        first = self.destination(new_container={'name': 'Recovered cells', 'type': '6孔板'})
        plate = first['containers'][0]
        self.assertEqual(plate['wells']['A1']['anchor'], '分选回铺')
        self.assertEqual(plate['wells']['A1']['day0'], self.today)
        second = self.destination(container_id=plate['id'], row_id=self.row2, wells=['A2'],
                                  cell='Negative cells', kind='原代细胞')
        record = second['lab_records'][0]
        self.assertEqual([(d['row_id'], d['well'], d['cell']) for d in record['sorting_destinations']],
                         [(self.row1, 'A1', 'Positive cells'), (self.row2, 'A2', 'Negative cells')])
        well = second['containers'][0]['wells']['A2']
        self.assertEqual((well['cell'], well['kind']), ('Negative cells', '原代细胞'))
        self.assertEqual(well['sorting_origin'], {'record_id': record['id'], 'row_id': self.row2,
                                                  'destination_id': record['sorting_destinations'][1]['id']})
        undone = self.command('undo', target_event_id=self.store.undo_info()['event_id'])
        self.assertEqual(undone['containers'], first['containers'])
        self.assertEqual(undone['lab_records'], first['lab_records'])

    def test_link_existing_well_preserves_culture_and_survives_later_save(self):
        plate = self.command('create', name='Existing', type='6孔板')['containers'][0]
        before = self.command('wells', id=plate['id'], wells=['A1'], patch={
            'cell': 'Existing cells', 'kind': '细胞系', 'day0': self.today, 'anchor': '复苏', 'notes': 'Original'})
        record = self.record()
        linked = self.command('flow_sort_destination', record_id=record['id'], version=record['version'],
                              row_id=self.row1, mode='link', container_id=plate['id'], wells=['A1'])
        self.assertEqual({key: value for key, value in linked['containers'][0]['wells']['A1'].items()
                          if key != 'sorting_origin'}, before['containers'][0]['wells']['A1'])
        record = linked['lab_records'][0]
        revised = self.command('lab_record_save', **self.record_payload(id=record['id'],
                               title='Corrected title', tables=record['tables']))['lab_records'][0]
        self.assertEqual(revised['sorting_destinations'], record['sorting_destinations'])
        with self.assertRaisesRegex(ValueError, '已登记回铺去向'):
            self.command('lab_record_save', **self.record_payload(id=record['id'], tables={
                         'samples': [record['tables']['samples'][1]]}))

    def test_duplicate_occupied_or_assay_wells_reject_entire_operation(self):
        plate = self.destination(new_container={'name': 'Protected', 'type': '6孔板'})['containers'][0]
        self.command('plate_contents', id=plate['id'], wells=['A3'], kind='pbs')
        before = self.store.state()
        for wells in (['A2', 'A1'], ['A2', 'A3'], ['A2', 'A2'], ['A2', 'H12']):
            with self.subTest(wells=wells):
                with self.assertRaises(ValueError):
                    self.destination(container_id=plate['id'], row_id=self.row2, wells=wells)
                self.assertEqual(self.store.state(), before)
        with self.assertRaises(ValueError):
            self.command('flow_sort_destination', record_id=self.record()['id'], version=self.record()['version'],
                         row_id=self.row2, mode='link', container_id=plate['id'], wells=['A1'])

    def test_reused_hole_keeps_original_receipt_and_rejects_same_row_retry(self):
        plate = self.destination(new_container={'name': 'Reused', 'type': '6孔板'})['containers'][0]
        self.command('clear', id=plate['id'], wells=['A1'])
        with self.assertRaises(ValueError):
            self.destination(container_id=plate['id'])
        reused = self.destination(container_id=plate['id'], row_id=self.row2)
        self.assertEqual([d['row_id'] for d in reused['lab_records'][0]['sorting_destinations']],
                         [self.row1, self.row2])

    def test_stale_record_version_cannot_place(self):
        self.destination(new_container={'name': 'Existing flow plate', 'type': '6孔板'})
        before = self.store.state()
        with self.assertRaises(Conflict):
            self.destination(version=1, new_container={'name': 'Stale', 'type': '6孔板'})
        self.assertEqual(self.store.state(), before)

    def test_network_retry_creates_one_plate_and_two_distinct_well_receipts(self):
        before = self.store.state()
        record = before['lab_records'][0]
        payload = {'record_id': record['id'], 'version': record['version'], 'row_id': self.row1,
                   'mode': 'plant', 'cell': 'Split cells', 'kind': '细胞系', 'wells': ['A1', 'A2'],
                   'new_container': {'name': 'New plate', 'type': '24孔板'}}
        first = self.store.mutate('flow_sort_destination', payload, before['revision'],
                                  client_request_id='retry-flow-sort-create')
        retry = self.store.mutate('flow_sort_destination', payload, before['revision'],
                                  client_request_id='retry-flow-sort-create')
        self.assertEqual(retry, first)
        self.assertEqual(len(retry['containers']), 1)
        destinations = retry['lab_records'][0]['sorting_destinations']
        self.assertEqual([(row['well'], row['row_id']) for row in destinations],
                         [('A1', self.row1), ('A2', self.row1)])
        self.assertNotEqual(destinations[0]['id'], destinations[1]['id'])

    def test_new_flask_group_uses_normal_quantity_and_member_keys(self):
        state = self.destination(new_container={'name': 'Expansion', 'type': 'T25', 'quantity': 3},
                                 wells=['培养瓶2'])
        group = state['containers'][0]
        self.assertEqual(group['quantity'], 3)
        self.assertEqual(list(group['wells']), ['培养瓶', '培养瓶2', '培养瓶3'])
        self.assertEqual([well['cell'] for well in group['wells'].values()], ['', 'Positive cells', ''])
        self.assertEqual(state['lab_records'][0]['sorting_destinations'][0]['well'], '培养瓶2')

class SortingTraceTest(unittest.TestCase):
    def test_two_flasks_one_tube_two_files_one_existing_destination(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory))
            today = current_time().date().isoformat()

            def command(action, **payload):
                return store.mutate(action, payload, store.state()['revision'])

            sources = []
            for name in ('Flask I', 'Flask II'):
                flask = command('create', name=name, type='T25')['containers'][-1]
                command('wells', id=flask['id'], wells=['培养瓶'], patch={
                    'cell': 'Line A', 'batch': name, 'kind': '细胞系', 'day0': today, 'anchor': '传代'})
                sources.append({'container_id': flask['id'], 'well': '培养瓶'})
            target = command('create', name='Recovery plate', type='24孔板')['containers'][-1]
            command('wells', id=target['id'], wells=['B2'], patch={
                'cell': 'Line A', 'kind': '细胞系', 'day0': today, 'anchor': '传代'})
            members = [s['container_id'] + '|培养瓶|' for s in sources]
            record = command('lab_record_save', type='flow', variant='sorting', status='draft',
                             record_date=today, title='Interrupted acquisition', cell_sources=sources,
                             source_groups=[{'id':'SG-1','name':'Both flasks','members': members}],
                             tables={'samples':[{'sample':'Tube A', 'source':'GROUP|SG-1',
                                                 'population':'Gate A', 'file':'part1.fcs\npart2.fcs'}]})['lab_records'][-1]
            row_id = record['tables']['samples'][0]['row_id']
            after = command('flow_sort_destination', record_id=record['id'], version=record['version'],
                            row_id=row_id, mode='link', container_id=target['id'], wells=['B2'])
            updated = after['lab_records'][-1]
            self.assertEqual(len(updated['tables']['samples']), 1)
            self.assertEqual({s['snapshot']['batch'] for s in direct_source_groups(updated)[0]['sources']},
                             {'Flask I', 'Flask II'})
            event = store.events(target['id'])[0]['entry']
            self.assertEqual(event['record_id'], record['id'])
            self.assertFalse(event['is_operation'])
            self.assertIn('B2', event['summary'])
            html = record_html(updated, load_schema())
            with zipfile.ZipFile(io.BytesIO(make_word(updated, load_schema()))) as document:
                word = ''.join(ElementTree.fromstring(document.read('word/document.xml')).itertext())
            for text in (html, word):
                for evidence in ('Tube A', 'part1.fcs', 'part2.fcs', 'Recovery plate', 'B2', '关联已有回铺'):
                    self.assertIn(evidence, text)
