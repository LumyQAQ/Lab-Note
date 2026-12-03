"""Animal room model regressions using only an in-memory synthetic notebook."""
import sys as _sys
from pathlib import Path as _Path
_APP_DIR = str(_Path(__file__).resolve().parents[1] / 'app')
if _APP_DIR not in _sys.path:
    _sys.path.insert(0, _APP_DIR)

from copy import deepcopy
from datetime import datetime
import unittest
from zoneinfo import ZoneInfo

from animal_room import apply_room_command, preview_command, room_view

DAY = '2026-02-10'
NOW = datetime.fromisoformat(DAY + 'T12:00:00').replace(tzinfo=ZoneInfo('Asia/Shanghai'))


def roster(key, animal_id, cage='1', **fields):
    return {'row_id': key, 'animal_id': animal_id, 'cage': cage, 'sex': '', 'group': '',
            'source': '', 'status': '正常', 'notes': '', **fields}


def observation(key, animal_id, day, **fields):
    return {'row_id': key, 'animal_id': animal_id, 'observed_on': day, 'weight_g': '',
            'event': '', 'tumor_volume_mm3': '', 'notes': '', **fields}


def study(key, animals, observations=(), **fields):
    return {'id': key, 'type': 'animal', 'variant': 'study', 'title': '合成研究' + key,
            'status': 'running', 'version': 1, 'data': {'species': '小鼠', 'strain': '品系甲'},
            'tables': {'animals': list(animals), 'observations': list(observations), 'specimens': []},
            **fields}


class AnimalRoomTests(unittest.TestCase):
    def setUp(self):
        self.state = {'revision': 0, 'lab_records': []}

    def cmd(self, op, **fields):
        return apply_room_command(self.state, {'op': op, **fields}, NOW)

    def preview(self, op, **fields):
        return preview_command(self.state, {'op': op, **fields}, DAY)

    def view(self):
        return room_view(self.state, DAY)

    def cage(self, code, **fields):
        return self.cmd('cage_save', code=code, species='小鼠', strain='品系甲', **fields)['cage_id']

    def animal(self, cage, label, **fields):
        return self.cmd('animal_save', cage_id=cage, animal_id=label, **fields)['key']

    def assert_reject(self, op, **fields):
        before = deepcopy(self.state)
        with self.assertRaises(ValueError):
            self.cmd(op, **fields)
        self.assertEqual(self.state, before)

    def test_pure_legacy_projection_independent_studies_and_missing_ids(self):
        self.state['lab_records'] = [
            study('A', [roster('x', 'M01'), roster('', 'M02', cage='')]),
            study('B', [roster('x', 'M01'), roster('z', '', cage='unused')])]
        before = deepcopy(self.state)
        view = self.view()
        self.assertEqual(self.state, before)
        self.assertEqual(len(view['cages']), 3)
        self.assertEqual(len(set(c['id'] for c in view['cages'])), 3)
        self.assertEqual(len({m['key'] for c in view['cages'] for m in c['members']}), 3)
        self.assertTrue(all(c['is_virtual'] for c in view['cages']))
        self.assertEqual(view['summary']['active_animals'], 3)

    def test_legacy_dates_weight_thresholds_and_independent_diameter(self):
        self.state['lab_records'] = [study('A', [
            roster('r', 'M', baseline_weight_g='25', birth_date='2025-12-30',
                   arrival_date='2026-02-05', model_day0='2026-02-10', treatment_day0='2026-02-12')],
            [observation('obs2', 'M', DAY, weight_g='20', tumor_volume_mm3='0'),
             observation('old', 'M', '2026-02-01', weight_g='24', width_mm='20'),
             observation('plan', 'M', '2026-02-20', length_mm='99', weight_g='10')])]
        card = self.view()['cages'][0]
        animal = card['members'][0]
        self.assertEqual((animal['age_weeks'], animal['room_day'], animal['model_day'], animal['treatment_day']),
                         (6, 6, 0, None))
        self.assertEqual((animal['latest_weight_g'], animal['weight_date'], animal['latest_volume_mm3']), (20, DAY, 0))
        self.assertEqual(animal['alert']['level'], 'red')
        self.assertEqual(len(animal['alert']['reasons']), 2)
        self.assertEqual(card['alert']['level'], 'red')
        self.assertTrue(animal['recorded_today'])

    def test_thresholds_are_inclusive_finite_and_atomic(self):
        cage = self.cage('K')
        key = self.animal(cage, 'S1', baseline_weight_g=20, arrival_date='2026-02-05', arrival_age_weeks=4)
        self.cmd('measure', cage_id=cage, date=DAY,
                 rows=[{'key': key, 'weight_g': 17, 'tumor_volume_mm3': 1500}])
        member = self.view()['cages'][0]['members'][0]
        self.assertEqual(member['age_weeks'], 4.7)
        self.assertEqual(member['alert']['level'], 'yellow')
        self.cmd('thresholds', volume_red=1500, volume_yellow=1000)
        self.assertEqual(self.view()['summary']['alert_animals'], 1)
        self.assertEqual(self.view()['cages'][0]['members'][0]['alert']['level'], 'red')
        for fields in [{'loss_red': 0}, {'volume_yellow': 1500}, {'diameter_red': float('inf')},
                       {'loss_yellow': True}, {'loss_red': 'NaN'}]:
            self.assert_reject('thresholds', **fields)

    def test_enrollment_keep_identity_rows_historical_dates_and_immutable_capture(self):
        target_study = study('S', [roster('existing', 'existing', cage='123')])
        self.state['lab_records'].extend([target_study, {'id': 'downstream', 'type': 'flow',
            'variant': 'assay', 'record_refs': [{'id': 'S', 'snapshot': deepcopy(target_study)}]}])
        source = self.cage('stock', arrival_date='2026-02-01', model_day0='2026-02-04')
        target = self.cage('T', study_id='S', group='治疗')
        key = self.animal(source, 'S01', baseline_weight_g=20)
        self.cmd('measure', cage_id=source, date='2026-02-05', rows=[{'key': key, 'weight_g': 21}])
        obs_id = next(c for c in self.view()['cages'] if c['id'] == source)['members'][0]['observations'][0]['row_id']
        result = self.cmd('move', keys=[key], to_cage_id=target, date=DAY)
        self.assertEqual(result['study_versions'], {'S': 2})
        moved = next(c for c in self.view()['cages'] if c['id'] == target)['members'][0]
        self.assertEqual((key, '治疗', '2026-02-04', 21), (moved['key'], moved['group'], moved['model_day0'], moved['latest_weight_g']))
        self.assertEqual(moved['observations'][0]['row_id'], obs_id)
        saved, child = self.state['lab_records']
        self.assertEqual(saved['version'], 2)
        self.assertEqual(child['record_refs'][0]['snapshot'], target_study)
        self.assertEqual(self.view()['moves'][-1]['from_cage_id'], source)
        self.cmd('animal_save', key=key, cage_id=target, animal_id='S01新')
        self.assertEqual(self.state['lab_records'][0]['tables']['observations'][-1]['animal_id'], 'S01新')
        self.assertEqual(self.state['lab_records'][0]['version'], 3)

    def test_duplicate_enrollment_rolls_back_every_animal(self):
        self.state['lab_records'] = [study('S', [roster('existing', 'dup')])]
        source = self.cage('stock')
        target = self.cage('target', study_id='S')
        good = self.animal(source, 'X')
        dup = self.animal(source, 'ＤＵＰ')
        self.assert_reject('move', keys=[good, dup], to_cage_id=target, date=DAY)
        self.assert_reject('cage_save', id=source, study_id='S')

    def test_preview_allocation_reproducible_balanced_and_historical(self):
        source = self.cage('A')
        targets = [{'cage_id': self.cage('T' + name), 'group': name} for name in ('一', '二', '三')]
        keys = [self.animal(source, 'M' + str(i)) for i in range(8)]
        self.cmd('measure', cage_id=source, date='2026-02-05',
                 rows=[{'key': key, 'weight_g': 20 + i} for i, key in enumerate(keys)])
        self.cmd('measure', cage_id=source, date=DAY, rows=[{'key': keys[0], 'weight_g': 48}])
        args = dict(keys=keys, targets=targets, metric='weight', seed='visible', date='2026-02-06')
        before = deepcopy(self.state)
        a = self.preview('allocation', **args)
        b = self.preview('allocation', **{**args, 'keys': list(reversed(keys))})
        self.assertEqual(a, b)
        self.assertEqual(self.state, before)
        rows = a['assignments']
        self.assertEqual(len(rows), 8)
        self.assertEqual(next(r['metric_value'] for r in rows if r['key'] == keys[0]), 20)
        self.assertEqual(sorted(sum(r['cage_id'] == t['cage_id'] for r in rows) for t in targets), [2, 3, 3])
        self.cmd('allocation', **args)
        self.assertEqual(len(self.view()['moves']), 8)
        self.assertEqual(set(keys), {m['key'] for c in self.view()['cages'] if c['id'] != source for m in c['members']})

    def test_dated_exits_retained_and_cannot_be_moved(self):
        cage = self.cage('C')
        dest = self.cage('D')
        key = self.animal(cage, 'A')
        self.assert_reject('animal_save', key=key, cage_id=cage, status='已安乐死')
        self.cmd('animal_save', key=key, cage_id=cage, exit_kind='euthanasia', exit_date=DAY)
        self.assert_reject('move', keys=[key], to_cage_id=dest, date=DAY)
        self.assert_reject('animal_save', key=key, cage_id=cage, status='正常', exit_kind='', exit_date='')
        dead = next(c for c in self.view()['cages'] if c['id'] == cage)['members'][0]
        self.assertFalse(dead['active'])
        self.assertEqual((dead['exit_kind'], dead['exit_date']), ('euthanasia', DAY))
        self.assertEqual(self.view()['summary']['active_animals'], 0)


    def test_whole_cage_enrollment_binds_retired_history_but_keeps_original_position(self):
        self.state['lab_records'] = [study('S', [roster('r', 'Origin')])]
        source = self.cage('Stock', group='库存', arrival_date='2026-01-02')
        live = self.animal(source, 'A', ear_code='L1', genotype='QA/+')
        retired = self.animal(source, 'B', group='原组')
        self.cmd('endpoint', date='2026-02-05', cage_id=source,
                 rows=[{'key': retired, 'sample_id': 'QA-1', 'material': '血清', 'exit_kind': 'death'}], freeze=True)
        old_lot = deepcopy(self.state['frozen_batches'][0])
        self.cmd('cage_save', id=source, study_id='S', group='分配组')
        animals = {m['key']: m for m in next(c for c in self.view()['cages'] if c['id'] == source)['members']}
        self.assertEqual((animals[live]['ear_code'], animals[live]['genotype'], animals[live]['group']),
                         ('L1', 'QA/+', '分配组'))
        self.assertEqual((animals[retired]['group'], animals[retired]['exit_date'], animals[retired]['active']),
                         ('原组', '2026-02-05', False))
        self.assertEqual(self.state['lab_records'][0]['version'], 2)
        lot = self.state['frozen_batches'][0]
        self.assertEqual(lot['animal_specimen'], old_lot['animal_specimen'])
        self.assertEqual(lot['bound_animal_source']['source_key'], 'ANIMAL|S|' + animals[retired]['specimens'][0]['row_id'])
        self.assertEqual(len(self.view()['moves']), 2)

    def test_authoritative_roster_edits_and_explicit_physical_location(self):
        self.state['lab_records'] = [study('S', [roster('r', 'A', cage='C', group='甲')])]
        legacy = self.view()['cages'][0]
        self.assertTrue(legacy['stage_unspecified'])
        member_key = legacy['members'][0]['key']
        self.cmd('cage_save', id=legacy['id'], code='新笼', rack='架')
        self.assertTrue(self.view()['cages'][0]['stage_unspecified'])
        self.cmd('cage_save', id=legacy['id'], stage='treatment')
        self.assertFalse(self.view()['cages'][0]['stage_unspecified'])
        physical = self.view()['cages'][0]
        self.assertFalse(physical['is_virtual'])
        self.assertEqual(physical['members'][0]['key'], member_key)
        self.assertEqual(physical['code'], '新笼')
        # Simulate a routine ANIM editor update of the same authoritative row.
        row = self.state['lab_records'][0]['tables']['animals'][0]
        row.update(cage='C2', group='乙', animal_id='A更名')
        cages = {c['code']: c for c in self.view()['cages']}
        self.assertEqual(cages['新笼']['members'], [])
        native = cages['C2']['members'][0]
        self.assertEqual((native['key'], native['group'], native['animal_id']), (member_key, '乙', 'A更名'))
        self.assertTrue(cages['C2']['is_virtual'])

    def test_preserves_uncertain_legacy_exit_and_excludes_closed_studies_from_work(self):
        self.state['lab_records'] = [study('S', [roster('one', 'A', status='已死亡'),
                    roster('two', 'B', birth_date='2026-01-01')], status='completed')]
        view = self.view()
        cage = view['cages'][0]
        self.assertFalse(cage['editable'])
        self.assertEqual(view['summary']['active_animals'], 0)
        death, unknown = cage['members']
        self.assertEqual((death['exit_date'], death['exit_kind'], death['age_as_of']), (None, 'death', None))
        self.assertFalse(unknown['exited'])
        self.assertIsNone(unknown['age_weeks'])
        self.assert_reject('cage_save', id=cage['id'], code='TRY')
        self.assert_reject('animal_save', key=death['key'], cage_id=cage['id'], tail_mark='TRY')

    def test_source_anchors_and_group_lineage_across_multiple_steps(self):
        source = self.cage('旧', model_day0='2026-01-15', coat='#123456', group='组甲')
        second = self.cage('新', model_day0='2026-02-01', coat='#abcdef')
        key = self.animal(source, 'A')
        self.cmd('move', date='2026-02-05', keys=[key], to_cage_id=second)
        row = next(c for c in self.view()['cages'] if c['id'] == second)['members'][0]
        self.assertEqual((row['model_day0'], row['coat'], row['group']), ('2026-01-15', '#123456', '组甲'))
        self.cmd('animal_save', key=key, cage_id=second, group='组乙')
        last = self.view()['moves'][-1]
        self.assertEqual((last['kind'],last['from_group'],last['to_group']), ('regroup','组甲','组乙'))
        self.assert_reject('move', keys=[key], date='2026-02-07', to_cage_id=source)
        self.assert_reject('measure', cage_id=second, date='2026-02-04', rows=[{'key': key, 'weight_g': 21}])

    def test_terminal_date_must_cover_later_observations_and_moves(self):
        cage = self.cage('C')
        key = self.animal(cage, 'A', birth_date='2025-09-01')
        self.cmd('measure', cage_id=cage, date=DAY, rows=[{'key': key, 'weight_g': 24}])
        self.assert_reject('animal_save', cage_id=cage, key=key, exit_kind='death', exit_date='2026-02-08')
        self.assert_reject('endpoint', cage_id=cage, rows=[{'key': key, 'exit_kind':'death'}], date='2026-02-09')

    def test_unmeasured_metric_duplicate_keys_incompatible_study_and_species_rejected(self):
        self.state['lab_records'] = [study('A', [roster('r', 'M')]), study('B', [roster('r', 'M')])]
        old = {c['study_id']: c for c in self.view()['cages']}
        a, b = old['A']['members'][0]['key'], old['B']['members'][0]['key']
        source = self.cage('stock')
        self.assert_reject('move', keys=[a], to_cage_id=old['B']['id'],date=DAY)
        self.assert_reject('move', keys=[b], to_cage_id=source,date=DAY)
        rat = self.cmd('cage_save', code='R',species='大鼠')['cage_id']
        new = self.animal(source,'U')
        self.assert_reject('move', keys=[new],to_cage_id=rat,date=DAY)
        self.assert_reject('move', keys=[new,new],to_cage_id=old['A']['id'],date=DAY)
        other = self.animal(source,'V')
        targets = [{'cage_id': source,'group':'A'},{'cage_id':old['A']['id'],'group':'B'}]
        self.assert_reject('allocation',keys=[new,other],targets=targets,date=DAY,seed='seed',metric='volume')
        self.assert_reject('animal_save',cage_id=source,animal_id='W',baseline_weight_g='-1')
        self.assert_reject('animal_save',cage_id=source,animal_id='W',birth_date='2026-02-11')

    def test_seeded_allocation_may_retain_some_individuals_without_rejecting_the_batch(self):
        c1 = self.cage('A', group='甲')
        c2 = self.cage('B', group='乙')
        keys = [self.animal(c1, 'M1',baseline_weight_g=18,baseline_date=DAY),
                self.animal(c2, 'M2',baseline_weight_g=20,baseline_date=DAY)]
        targets = [{'cage_id':c1,'group':'甲'},{'cage_id':c2,'group':'乙'}]
        for seed in ('A','B','C'):
            plan = self.preview('allocation',targets=targets,keys=keys,date=DAY,metric='weight',seed=seed)
            self.assertEqual(len(plan['assignments']), 2)
        self.cmd('allocation',targets=targets,keys=keys,date=DAY,metric='weight',seed='A')
        self.assertEqual(len(self.view()['moves']), 2)


if __name__ == '__main__':
    unittest.main()
