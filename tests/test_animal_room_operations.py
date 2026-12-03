"""Animal-room transactions, with invented records and isolated storage."""
import sys as _sys
from pathlib import Path as _Path
_APP_DIR = str(_Path(__file__).resolve().parents[1] / 'app')
if _APP_DIR not in _sys.path:
    _sys.path.insert(0, _APP_DIR)

from copy import deepcopy
from datetime import datetime
from tempfile import TemporaryDirectory
from zoneinfo import ZoneInfo
import unittest

from lab_records import apply_lab_record
from animal_room import apply_room_command, preview_command, room_view
from store import Store


NOW = datetime(2025, 6, 15, 15, tzinfo=ZoneInfo('Asia/Shanghai'))
DAY = '2025-06-15'


class AnimalOperationsTests(unittest.TestCase):
    def setUp(self):
        self.state = {'revision': 0, 'containers': [], 'lab_records': []}
        form = {'type': 'animal', 'variant': 'study', 'title': '测试队列', 'record_date': '2025-06-01',
                'status': 'running', 'data': {'species': '小鼠', 'strain': '测试品系'},
                'tables': {'animals': [{'animal_id': a, 'cage': '测试笼'} for a in ('T1', 'T2')],
                           'observations': [
                               {'animal_id': 'T1', 'observed_on': '2025-06-10', 'weight_g': '20'},
                               {'animal_id': 'T2', 'observed_on': '2025-06-10', 'weight_g': '22'},
                               {'animal_id': 'T1', 'observed_on': '2025-06-14', 'weight_g': '24'}]}}
        self.study_id = self.lab(form)
        self.drug_id = self.lab({'type': 'drug', 'variant': 'stock', 'title': '质控标记液',
                                 'record_date': '2025-06-01', 'status': 'available',
                                 'data': {'drug_name': '质控标记液', 'prepared_at': '2025-06-01',
                                          'stock_concentration': '500', 'stock_unit': 'μg/mL', 'lot': 'QA-L1'},
                                 'tables': {'aliquots': [{'label': 'A', 'volume': '1000', 'remaining': '600',
                                                         'unit': 'μL', 'status': '在用'}]}})
        self.cage = self.view()['cages'][0]
        self.keys = [member['key'] for member in self.cage['members']]

    def lab(self, form):
        return apply_lab_record(self.state, form, lambda _: None, saved_at=NOW)['record_id']

    def record(self, record_id):
        return next(x for x in self.state['lab_records'] if x['id'] == record_id)

    def view(self):
        return room_view(self.state, today=DAY)

    def command(self, op, **values):
        return apply_room_command(self.state, {'op': op, 'cage_id': self.cage['id'], **values}, NOW)

    def reject(self, op, **values):
        before = deepcopy(self.state)
        with self.assertRaises(ValueError):
            self.command(op, **values)
        self.assertEqual(before, self.state)

    def test_caliper_direct_zero_and_atomic_validation(self):
        a, b = self.keys
        self.reject('measure', date=DAY, rows=[{'key': a, 'weight_g': '19'},
                                              {'key': b, 'length_mm': '12'}])
        self.reject('measure', date=DAY, rows=[{'key': a, 'length_mm': '10', 'width_mm': '6',
                                               'tumor_volume_mm3': '179'}])
        self.reject('measure', date=DAY, rows=[{'key': a, 'tumor_volume_mm3': 'NaN'}])
        self.reject('measure', date=DAY, rows=[{'key': '测试笼', 'weight_g': '20'}])
        self.reject('measure', date='2025-06-16', rows=[{'key': a, 'weight_g': '20'}])
        self.command('measure', date=DAY, rows=[{'key': a, 'length_mm': '10', 'width_mm': '6'},
                                               {'key': b, 'weight_g': 20, 'tumor_volume_mm3': 0}])
        study = self.record(self.study_id)
        self.assertEqual(study['version'], 2)
        last = study['tables']['observations'][-2:]
        self.assertEqual([r['tumor_volume_mm3'] for r in last], ['180', '0'])
        self.assertEqual(last[0]['length_mm'], '10')
        self.assertEqual(last[0]['width_mm'], '6')
        self.assertTrue(all(r['row_id'] for r in last))

    def test_historical_weight_units_reserve_and_immutable_source(self):
        args = dict(date='2025-06-11', keys=self.keys, drug_id=self.drug_id, drug_version=1, dose_mg_kg='5')
        before = deepcopy(self.state)
        result = preview_command(self.state, {'op': 'dose', 'cage_id': self.cage['id'], **args}, DAY)
        self.assertEqual(before, self.state)
        self.assertEqual(result['concentration_mg_ml'], .5)
        self.assertEqual([r['weight_g'] for r in result['rows']], [20,22])
        self.assertEqual([r['weight_date'] for r in result['rows']], ['2025-06-10'] * 2)
        self.assertEqual([r['volume_ml'] for r in result['rows']], [.2,.22])
        self.assertEqual(result['total_ml'], .42)
        self.assertEqual(result['prepared_ml'], .462)
        self.command('dose', **args)
        self.assertEqual(before['lab_records'][1], self.record(self.drug_id))
        dose = self.state['animal_room']['administrations'][0]
        self.assertEqual(dose['drug_snapshot']['lot'], 'QA-L1')
        self.record(self.drug_id)['data']['lot'] = 'later'
        self.assertEqual(dose['drug_snapshot']['lot'], 'QA-L1')
        self.assertEqual(self.record(self.study_id)['tables']['observations'][-1]['volume_ml'], '0.22')

    def test_molar_stock_explicit_source_and_insufficient_selected_aliquot(self):
        args = dict(date=DAY, keys=self.keys, drug_id=self.drug_id, dose_mg_kg=5)
        stock = self.record(self.drug_id)
        stock['data'].update(stock_concentration='10', stock_unit='mM', molecular_weight='999')
        self.reject('dose', **args)
        self.reject('dose', **args, concentration_mg_ml='1')
        self.reject('dose', **args, concentration_mg_ml='1', concentration_source='  ')
        self.reject('dose', **args, drug_version=2, concentration_mg_ml=1, concentration_source='质控标签')
        self.command('dose', **args, concentration_mg_ml='1', concentration_source='质控标签')
        aliquot = stock['tables']['aliquots'][0]
        stock['data'].update(stock_concentration='500', stock_unit='mg/L')
        aliquot['remaining'] = '20'
        self.reject('dose', **args, aliquot_row_id=aliquot['row_id'])
        self.reject('dose', **args, aliquot_row_id='unknown')
        aliquot['remaining'] = '600'
        self.reject('dose', **dict(args, date='2025-06-03'))
        stock['status'] = 'disposed'
        self.reject('dose', **args)

    def test_partial_receipts_kind_and_overdue_dates(self):
        self.command('schedule', kind='measure', name='称量', start_date='2025-06-11', interval_days=3, total=3)
        self.command('schedule', kind='dose', name='既定给药', start_date='2025-06-15', interval_days=3, total=2)
        v = self.view()
        first = next(t for t in v['tasks'] if t['kind']=='measure' and t['occurrence']==1)
        self.assertEqual(first['due_date'], '2025-06-11')
        self.assertTrue(first['overdue'])
        args = {'date': DAY, 'schedule_id': first['schedule_id'], 'occurrence': 1}
        self.command('measure', **args, rows=[{'key': self.keys[0], 'weight_g': '21'}])
        partial = next(t for t in self.view()['tasks'] if t['id']==first['id'])
        self.assertEqual(partial['completed_keys'], [self.keys[0]])
        self.assertEqual(partial['pending_keys'], [self.keys[1]])
        self.reject('measure', **args, rows=[{'key': self.keys[0], 'weight_g': '21'}])
        self.command('measure', **args, rows=[{'key': self.keys[1], 'weight_g': '21'}])
        v = self.view()
        self.assertNotIn(first['id'], [t['id'] for t in v['tasks']])
        series = {s['kind']: s for s in v['cages'][0]['schedules']}
        self.assertEqual(series['measure']['given'], 1)
        self.assertEqual(series['dose']['given'], 0)

    def test_overlapping_series_require_an_explicit_choice_when_dates_tie(self):
        form = dict(kind='measure', start_date=DAY, interval_days=4, total=2)
        self.command('schedule', name='记录一', **form)
        self.reject('schedule', name='记录一', **form)
        self.command('schedule', name='记录二', **form)
        due = self.view()['tasks']
        self.assertEqual(len(due), 2)
        data = dict(date=DAY, rows=[{'key': k, 'weight_g': '20'} for k in self.keys])
        self.reject('measure', **data)
        self.command('measure', schedule_id=due[1]['schedule_id'], occurrence=1, **data)
        self.command('measure', skip_schedule=True, **data)
        self.assertEqual(len(self.view()['tasks']), 1)
        self.command('schedule', cancel=True, id=due[0]['schedule_id'])
        self.assertEqual(self.view()['tasks'], [])
        self.reject('measure', schedule_id=due[0]['schedule_id'], occurrence=1, **data)

    def test_dated_baseline_and_retrospective_measurements_for_dosing(self):
        cage = self.command('cage_save', code='暂养', species='小鼠', strain='测试品系')['cage_id']
        key = self.command('animal_save', cage_id=cage, animal_id='X2', arrival_date='2025-06-01',
                           baseline_weight_g='20')['key']
        args = dict(cage_id=cage, keys=[key], date='2025-06-10', drug_id=self.drug_id, dose_mg_kg='.5')
        self.reject('dose', **args)
        self.command('animal_save', cage_id=cage, key=key, baseline_date='2025-06-05')
        before_measure = preview_command(self.state, {'op':'dose', **args}, DAY)
        self.assertEqual(before_measure['rows'][0]['weight_source'], 'baseline')
        self.assertEqual(before_measure['rows'][0]['weight_date'], '2025-06-05')
        self.command('measure', cage_id=cage, date='2025-06-05', rows=[{'key':key,'weight_g':'19'}])
        same_date = preview_command(self.state, {'op':'dose', **args}, DAY)
        self.assertEqual(same_date['rows'][0]['weight_g'], 19)
        self.assertTrue(same_date['rows'][0]['weight_row_id'])
        self.record(self.drug_id)['data']['prepared_at'] = '2025-06-12'
        self.reject('dose', **args)

    def test_endpoint_and_exact_native_categories_with_stable_links(self):
        rows = [{'key': self.keys[0], 'sample_id': '组织-甲', 'material': '肿瘤组织', 'site': '部位甲',
                 'exit_kind': 'endpoint'}, {'key': self.keys[0], 'sample_id': '血清-甲', 'material': '血清'},
                {'key': self.keys[1], 'sample_id': '悬液-乙', 'material': '单细胞悬液'}]
        self.reject('endpoint', date=DAY, rows=rows + [dict(rows[1], sample_id='  血清-甲 ')], freeze=True)
        self.reject('endpoint', date=DAY, rows=[dict(rows[2], category='clinical')], freeze=True)
        self.command('endpoint', date=DAY, rows=rows, freeze=True)
        study = self.record(self.study_id)
        self.assertEqual(study['version'], 2)
        lots = self.state['frozen_batches']
        self.assertEqual([r['sample_category'] for r in lots], ['clinical','clinical','cell'])
        self.assertEqual([r['specimen_type'] for r in lots], ['肿瘤组织','血清','单细胞悬液'])
        for lot, row in zip(lots, study['tables']['specimens']):
            self.assertEqual(lot['id'], row['frozen_batch_id'])
            self.assertEqual(lot['animal_specimen']['source_key'], f"ANIMAL|{self.study_id}|{row['row_id']}")
            self.assertEqual(lot['experiment_refs'][0]['version'], study['version'])
        self.assertFalse(next(x for x in self.view()['cages'][0]['members'] if x['key']==self.keys[0])['active'])
        self.reject('freeze_specimens', study_id=self.study_id,
                    sample_row_ids=[study['tables']['specimens'][0]['row_id']])

    def test_deferred_freeze_and_slot_collision_roll_back_both_domains(self):
        rows = [{'key': key, 'sample_id': '样本'+str(i), 'material':'血清'} for i,key in enumerate(self.keys)]
        self.command('endpoint', date='2025-06-13', rows=rows, freeze=False)
        ids = [r['row_id'] for r in self.record(self.study_id)['tables']['specimens']]
        self.state['cryo_storage'] = {'devices': [{'id':'D', 'name':'冰箱'}], 'racks': [], 'templates': [],
                                      'boxes':[{'id':'B', 'name':'盒', 'device_id':'D', 'rows':1,
                                                'cols':2,'numbering':'alpha', 'slots':{}}]}
        base = dict(study_id=self.study_id, sample_row_ids=ids, date=DAY)
        self.reject('freeze_specimens', **base,
                    destinations={r:{'box_id':'B','slot':'A1'} for r in ids})
        self.reject('freeze_specimens', **dict(base, date='2025-06-12'))
        self.command('freeze_specimens', **base,
                     destinations={r:{'box_id':'B','slot':f'A{i}'} for i,r in enumerate(ids,1)})
        self.assertEqual(len(self.state['frozen_batches']), 2)
        self.assertEqual(set(self.state['cryo_storage']['boxes'][0]['slots']), {'A1','A2'})
        self.assertTrue(all(s['frozen_batch_id'] for s in self.view()['specimens']))

    def test_stock_only_freeze_keeps_immutable_origin_when_animal_is_enrolled(self):
        stock = self.command('cage_save', code='库存笼', species='小鼠', strain='测试品系')['cage_id']
        target = self.command('cage_save', code='入组笼', species='小鼠', strain='测试品系',
                              study_id=self.study_id)['cage_id']
        key = self.command('animal_save', cage_id=stock, animal_id='X1')['key']
        event = self.command('endpoint', cage_id=stock, date=DAY, freeze=False,
                             rows=[{'key': key, 'sample_id': 'X1-S', 'material':'血清'}])
        row_id = event['sample_row_ids'][0]
        self.command('freeze_specimens', cage_id=stock, sample_row_ids=[row_id], date=DAY)
        lot = self.state['frozen_batches'][0]
        original = deepcopy(lot['animal_specimen'])
        self.assertEqual(original['source_key'], f'ROOM|{key}|{row_id}')
        self.assertEqual(lot['experiment_refs'], [])
        self.command('move', cage_id=stock, keys=[key], to_cage_id=target, date=DAY)
        lot = self.state['frozen_batches'][0]
        self.assertEqual(lot['animal_specimen'], original)
        self.assertEqual(lot['bound_animal_source']['source_key'], f'ANIMAL|{self.study_id}|{row_id}')
        self.assertEqual(lot['experiment_refs'][0]['version'], self.record(self.study_id)['version'])
        self.assertEqual(self.record(self.study_id)['tables']['specimens'][-1]['frozen_batch_id'], lot['id'])
        self.reject('freeze_specimens', cage_id=target, study_id=self.study_id, sample_row_ids=[row_id])

    def test_no_actions_before_move_and_validated_terminal_without_sample(self):
        target = self.command('cage_save', code='次笼', species='小鼠', strain='测试品系',
                              study_id=self.study_id)['cage_id']
        key = self.keys[0]
        self.command('move', keys=[key], to_cage_id=target, date=DAY)
        self.reject('measure', cage_id=target, date='2025-06-14', rows=[{'key': key, 'weight_g': '22'}])
        self.reject('endpoint', cage_id=target, date=DAY, rows=[{'key': key, 'exit_kind':'未知状态'}])
        self.command('endpoint', cage_id=target, date=DAY,
                     rows=[{'key': key, 'exit_kind':'censored', 'notes':'观察结束，转入长期随访'}])
        animal = self.record(self.study_id)['tables']['animals'][0]
        self.assertEqual((animal['exit_kind'], animal['exit_date']), ('censored',DAY))
        self.assertEqual(self.record(self.study_id)['tables']['observations'][-1]['notes'], '观察结束，转入长期随访')
        self.assertFalse(self.state.get('frozen_batches'))

    def test_repeated_request_and_undo_restore_samples_slots_and_exit(self):
        with TemporaryDirectory(prefix='animal-ops-test-') as path:
            store = Store(path)
            def mutate(action, data):
                return store.mutate(action, data, store.state()['revision'])
            mutate('animal_room', {'op':'cage_save','code':'库存笼','species':'小鼠','strain':'测试品系'})
            cage = room_view(store.state(), DAY)['cages'][0]['id']
            mutate('animal_room', {'op':'animal_save','cage_id':cage,'animal_id':'X'})
            key = room_view(store.state(), DAY)['cages'][0]['members'][0]['key']
            boxed = mutate('cryo_setup_preset', {'device_name':'测试冷柜','device_kind':'minus80','use_rack': False,
                                                'box_count':1,'rows':2,'cols':2,'numbering':'alpha'})
            box = boxed['cryo_storage']['boxes'][0]['id']
            before = store.state()
            form = {'op':'endpoint','cage_id':cage,'date':DAY,'freeze':True,
                    'rows':[{'key':key,'sample_id':'X1','material':'血清','box_id':box,'slot':'A1','exit_kind':'endpoint'}]}
            store.mutate('animal_room', form, before['revision'], 'animal-ops-endpoint-1')
            replay = store.mutate('animal_room', form, before['revision'], 'animal-ops-endpoint-1')
            self.assertEqual(len(replay['frozen_batches']),1)
            self.assertEqual(replay['revision'],before['revision']+1)
            self.assertEqual(replay['cryo_storage']['boxes'][0]['slots']['A1']['batch_id'],replay['frozen_batches'][0]['id'])
            restored = mutate('undo', {'target_event_id': store.undo_info()['event_id']})
            for name in ('animal_room','frozen_batches','cryo_storage','lab_records'):
                self.assertEqual(restored.get(name), before.get(name))
            self.assertTrue(store.command_status('animal-ops-endpoint-1')['undone'])
