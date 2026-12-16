import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

import tempfile
import unittest
from copy import deepcopy

from batch_desk import preview
from store import Store, current_time, Conflict


class BatchDeskTests(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.s = Store(d.name)
        self.ids = []
        self.at = current_time().strftime('%Y-%m-%dT%H:%M')
        for name in ('one','two'):
            c = self.save('create',name=name,type='6孔板')['containers'][-1]
            self.ids.append(c['id'])
            self.save('wells',id=c['id'], wells=['A1','A2'],patch={
                'cell':name,'kind':'细胞系','day0':'2001-01-01','anchor':'复苏'})
        self.original = self.s.state()
        self.rev = self.original['revision']

    def save(self,action,**p):
        return self.s.mutate(action,p,self.s.revision())

    def request(self,items):
        data = dict(revision=self.rev,items=items)
        result = preview(self.s.prepare_command().state,data,self.s._conflict_key)
        self.assertEqual(self.original,self.s.state())
        return dict(items=items,ticket=result['ticket'])

    def submit(self,p):
        return self.s.mutate('batch_commit',p,self.rev,actor_type='codex',client_request_id='trial1')

    def test_activities_atomic_and_traced(self):
        items=[]
        for cid in self.ids:
            items += [{'action':'activity','payload':dict(id=cid,kind='count',occurred_at=self.at,
                      wells=['A1','A2'],cell_count=dict(mode='concentration',coefficient='2',exponent='3',unit='个/mL'))},
                      {'action':'check','payload':{'id':cid}}]
        p=self.request(items)
        result=self.submit(p)
        self.assertEqual(result['revision'],self.rev+1)
        self.assertEqual(result,self.submit(p))
        changed=deepcopy(p)
        changed['items'].pop()
        with self.assertRaises(ValueError):
            self.submit(changed)
        for c in result['containers']:
            self.assertEqual(c['checked_date'],self.at[:10])
            self.assertEqual(c['wells']['A2']['cell_count']['coefficient'],'2')
        event,=self.s.event_feed(actor='codex')['items']
        self.assertEqual(event['entry']['action'],'batch_commit')
        self.assertEqual(len(event['payload']['items']),4)
        self.assertTrue(self.s.activities(self.ids[1])[0]['is_operation'])
        self.assertEqual(self.s.event_feed(actor='manual')['filtered_total'], 0)
        self.save('check',id=self.ids[0])
        with self.assertRaises(ValueError):
            self.save('undo',target_event_id=event['id'])

    def test_74_items_undo_and_duplicate(self):
        # 74 layout edits across boards share a single event and can be reverted together.
        c = self.save('create',name='grid',type='96孔板')['containers'][-1]
        self.original=self.s.state()
        self.rev=self.s.revision()
        items=[dict(action='plate_contents',payload=dict(id=c['id'],wells=[k],kind='pbs')) for k in list(c['wells'])[:74]]
        p=self.request(items)
        saved=self.submit(p)
        self.assertEqual(saved['revision'],self.rev+1)
        self.assertEqual(sum('assay_contents' in w for w in saved['containers'][-1]['wells'].values()),74)
        result=self.save('undo',target_event_id=self.s.undo_info()['event_id'])
        self.assertEqual(result,{**self.original,'revision':self.rev+2})

    def test_bad_row_conflict_and_token(self):
        items=[dict(action='well_group_save',payload=dict(id=cid,wells=['A1','A2'],name='A')) for cid in self.ids]
        p=self.request(items)
        with self.assertRaises(ValueError):
            self.request(items+items)
        with self.assertRaises(ValueError):
            self.submit({**p,'items':items[:-1]})
        self.assertEqual(self.s.state(),self.original)
        self.save('check',id=self.ids[0])
        with self.assertRaises(Conflict):
            self.submit(p)
        self.assertFalse(self.s.state()['containers'][0].get('well_groups'))
