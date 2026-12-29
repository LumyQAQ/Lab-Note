"""Homepage check reasons use only isolated, temporary databases."""
import json
import tempfile
import unittest
from copy import deepcopy

import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

from store import Store, current_time


class HomeCheckTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(self.tmp.name)
        self.today = current_time().date().isoformat()
        self.at = self.today + 'T00:00'
        self.first = self.create('First')
        self.second = self.create('Second')
        self.other = self.create('Other')
        self.command('lab_record_save', type='flow', variant='assay', title='Existing experiment',
                     status='draft', record_date=self.today, cell_sources=[{'container_id':self.first,'well':'培养瓶'}])

    def tearDown(self):
        self.tmp.cleanup()

    def command(self, action, **payload):
        return self.store.mutate(action, payload, self.store.state()['revision'])

    def create(self, name):
        state = self.command('create', name=name, type='T25')
        cid = state['containers'][-1]['id']
        self.command('wells', id=cid, wells=['培养瓶'], patch={
            'cell':'Cells', 'kind':'细胞系', 'day0':self.today, 'anchor':'复苏'})
        return cid

    def check_event(self):
        with self.store.connect() as conn:
            row = conn.execute("SELECT payload FROM events WHERE action='check' ORDER BY id DESC LIMIT 1").fetchone()
            return json.loads(row[0])

    def test_reason_is_logged_without_changing_cultures_or_existing_operations(self):
        self.command('activity', id=self.first, wells=['培养瓶'], kind='observe', occurred_at=self.at, details='Existing observation')
        before = deepcopy(self.store.state())
        for reason, summary in [('no_operation','未操作，确认今日核对'), ('experiment','已开展实验，确认今日核对')]:
            with self.subTest(reason=reason):
                checked = self.command('check', id=self.first, reason=reason)
                self.assertEqual(self.check_event().get('reason'), reason)
                entry = next(e for e in self.store.workday()['timeline'] if e['action']=='check' and not e['undone'])
                self.assertIn(summary, entry['summary'])
                self.assertFalse(entry['is_operation'], 'Check declarations must not invent an experiment operation')
                self.assertEqual(self.store.workday()['counts']['operations'], 1)
                self.assertEqual(checked['lab_records'], before['lab_records'])
                self.assertEqual(checked['containers'][0]['wells'], before['containers'][0]['wells'])
                self.assertEqual(checked['containers'][1:], before['containers'][1:])
                self.assertEqual(checked['containers'][0]['checked_date'], self.today)
                self.command('undo', target_event_id=self.store.undo_info()['event_id'])
                self.assertEqual(self.store.state()['containers'], before['containers'])

    def test_unknown_reasons_reject_atomically_and_legacy_check_still_works(self):
        for reason in ['', 'medium', 'anything', None, 1, {}, []]:
            with self.subTest(reason=reason):
                before = self.store.state()
                with self.assertRaises(ValueError):
                    self.command('check', id=self.first, reason=reason)
                self.assertEqual(self.store.state(), before)
        self.command('check', id=self.first)
        self.assertNotIn('reason', self.check_event())
        self.assertEqual(self.store.state()['containers'][0]['checked_date'], self.today)

    def test_group_check_keeps_original_member_context_and_one_step_undo(self):
        state = self.command('merge_groups', name='Merged cells', container_ids=[self.first, self.second])
        gid = state['display_groups'][0]['id']
        before = deepcopy(state)
        state = self.command('check', id=gid, reason='experiment')
        self.assertEqual([c['checked_date'] for c in state['containers']], [self.today, self.today, ''])
        event = self.check_event()
        self.assertEqual(event.get('reason'), 'experiment')
        self.assertEqual({m['container_id'] for m in event['group_context']['members'].values()}, {self.first, self.second})
        entry = next(e for e in self.store.workday()['timeline'] if e['action']=='check')
        self.assertEqual(set(entry['container_ids']), {gid, self.first, self.second})
        self.command('undo', target_event_id=self.store.undo_info()['event_id'])
        self.assertEqual(self.store.state()['containers'], before['containers'])
        self.assertEqual(self.store.state()['display_groups'], before['display_groups'])

    def test_archived_and_empty_cultures_cannot_be_checked(self):
        self.command('status', id=self.first, status='archived')
        empty = self.command('create', name='Empty', type='T25')['containers'][-1]['id']
        for cid in [self.first, empty]:
            before = self.store.state()
            with self.assertRaises(ValueError):
                self.command('check', id=cid, reason='no_operation')
            self.assertEqual(self.store.state(), before)

    def test_explicit_empty_plate_check_is_separate_from_no_operation(self):
        state=self.command('create',name='未填板',type='24孔板')
        plate=state['containers'][-1]
        cid=plate['id']
        other=self.command('create',name='空瓶',type='T25')['containers'][-1]['id']
        for target,reason in [(cid,'no_operation'),(other,'empty_plate'),(self.first,'empty_plate')]:
            with self.assertRaises(ValueError):
                self.command('check',id=target,reason=reason)
        before=self.store.workday()['counts']
        checked=self.command('check',id=cid,reason='empty_plate')
        self.assertEqual(checked['containers'][-2],dict(plate,checked_date=self.today))
        self.assertEqual(self.store.workday()['counts'],dict(before,checked=before['checked']+1,pending=before['pending']-1))
        self.assertEqual(self.check_event()['reason'],'empty_plate')
        self.assertIn('空板',self.store.workday()['timeline'][0]['summary'])
        self.command('undo',target_event_id=self.store.undo_info()['event_id'])
        self.assertEqual(self.store.state()['containers'][-2],plate)
        self.command('check',id=cid,reason='empty_plate')
        self.command('wells',id=cid,wells=['B2'],patch=dict(cell='Cells',kind='细胞系',day0=self.today,anchor='复苏'))
        self.assertFalse(self.store.state()['containers'][-2]['checked_date'])
        with self.assertRaises(ValueError):
            self.command('check',id=cid,reason='empty_plate')
        self.command('check',id=cid)
        self.assertNotIn('reason',self.check_event())

    def test_layout_and_archive_do_not_allow_empty_check(self):
        cid=self.command('create',name='布局板',type='24孔板')['containers'][-1]['id']
        self.command('plate_contents',id=cid,wells=['A1'],kind='pbs')
        with self.assertRaises(ValueError):
            self.command('check',id=cid,reason='empty_plate')
        self.command('plate_contents',id=cid,wells=['A1'],kind='empty')
        self.command('status',id=cid,status='archived')
        with self.assertRaises(ValueError):
            self.command('check',id=cid,reason='empty_plate')

    def test_empty_plate_review_agrees_with_snapshot_and_exempt_layout(self):
        for cid in (self.first, self.second, self.other):
            self.command('check', id=cid)
        layout = self.command('create', name='Layout', type='24孔板')['containers'][-1]['id']
        self.command('plate_contents', id=layout, wells=['A1'], kind='pbs')
        plate = self.command('create', name='Blank', type='24孔板')['containers'][-1]['id']
        rows = {row['id']: row for row in self.store.workday()['containers']}
        self.assertTrue(rows[layout]['review_exempt'])
        self.assertTrue(rows[plate]['empty_plate'])
        self.assertFalse(rows[plate]['review_exempt'])
        self.assertFalse(self.store.snapshot()['verified'])
        self.command('check', id=plate, reason='empty_plate')
        self.assertTrue(self.store.snapshot()['verified'])
        self.assertEqual(self.store.workday()['counts']['pending'], 0)

    def transfer_payload(self):
        return {'mode':'passage','at':self.at,'sources':[{'id':self.first,'well':'培养瓶'}],
                'new_containers':[{'key':'next','name':'Next culture','type':'T25'}],
                'targets':[{'new_key':'next','wells':['培养瓶'],'source_indices':[0]}],
                'check_after':self.first}

    def test_transfer_and_final_check_are_atomic_and_undo_together(self):
        before=deepcopy(self.store.state())
        state=self.command('transfer',**self.transfer_payload())
        self.assertEqual(state['containers'][0]['checked_date'],self.today)
        self.assertEqual(state['containers'][1:3],before['containers'][1:3])
        self.assertEqual(state['containers'][-1]['checked_date'],'')
        self.assertEqual(state['revision'],before['revision']+1)
        self.assertEqual(state['lab_records'],before['lab_records'])
        self.assertIn('核对',self.store.events()[0]['entry']['summary'])
        self.command('undo',target_event_id=self.store.undo_info()['event_id'])
        self.assertEqual(self.store.state()['containers'],before['containers'])

    def test_unrelated_review_or_failed_transfer_cannot_check_sources(self):
        for patch in [{'check_after':self.other},{'check_after':True},
                      {'targets':[{'new_key':'next','wells':['bad'],'source_indices':[0]}]}]:
            before=deepcopy(self.store.state());events=self.store.events()
            with self.assertRaises(ValueError):self.command('transfer',**{**self.transfer_payload(),**patch})
            self.assertEqual(self.store.state(),before);self.assertEqual(self.store.events(),events)

    def test_final_review_skips_ended_sources_and_can_check_retained_group_members(self):
        group=self.command('merge_groups',name='Group',container_ids=[self.first,self.second])['display_groups'][0]['id']
        state=self.command('finish_sampling',at=self.at,sources=[{'id':self.first,'well':'培养瓶'}],
                           end_sources=[self.first],experiment_ids=[],notes='',check_after=group)
        self.assertEqual(state['containers'][0]['status'],'archived')
        self.assertEqual(state['containers'][0]['checked_date'],'')
        self.assertEqual(state['containers'][1]['checked_date'],self.today)
        self.assertEqual(state['containers'][2]['checked_date'],'')


if __name__ == '__main__':
    unittest.main()
