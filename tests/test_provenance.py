import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

import tempfile
import unittest

from store import Conflict, Store, current_time


class ProvenanceTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='lab-provenance-')
        self.addCleanup(directory.cleanup)
        self.store = Store(directory.name)
        self.at = current_time().strftime('%Y-%m-%dT00:00')

    def cmd(self, action, **payload):
        return self.store.mutate(action, payload, self.store.state()['revision'])

    def test_explicit_links_keep_inventory_unchanged_and_validate_atomically(self):
        for i in range(2):
            state = self.cmd('create', name=f'容器 {i}', type='6孔板')
            cid = state['containers'][-1]['id']
            self.cmd('wells', id=cid, wells=['A1'], patch={
                'cell': '测试细胞', 'batch': '制备一', 'kind': '细胞系', 'day0': self.at[:10], 'anchor': '传代',
            })
        original = self.cmd('cryo_stock_create', name='测试冻存', at=self.at, vials=3, storage_stage='unassigned')
        refs = [{'kind': 'culture', 'container_id': c['id'], 'well': 'A1'} for c in original['containers']]
        refs += [{'kind': 'cryo', 'lot_id': original['frozen_batches'][0]['id']}]
        state = self.cmd('provenance_identity_save', name='测试身份', status='unknown')
        identity = state['provenance']['identities'][0]
        state = self.cmd('provenance_batch_save', name='试制来源批次', identity_id=identity['id'], links=refs)
        batch = state['provenance']['batches'][0]
        state = self.cmd('provenance_batch_link', batch_id=batch['id'], links=[
            {'kind': 'handover', 'label': '接收方甲', 'amount': '1份', 'reference': '记录号1'},
            {'kind': 'other', 'label': '留样', 'at': self.at[:10]},
        ])
        batch = state['provenance']['batches'][0]
        self.assertEqual([x['kind'] for x in batch['links']], ['culture', 'culture', 'cryo', 'handover', 'other'])
        self.assertEqual(state['containers'], original['containers'])
        self.assertEqual(state['frozen_batches'], original['frozen_batches'])
        self.assertEqual(state.get('frozen_withdrawals'), original.get('frozen_withdrawals'))
        with self.assertRaisesRegex(ValueError, '相同的去向'):
            self.cmd('provenance_batch_link', batch_id=batch['id'], links=refs[:1])
        with self.assertRaisesRegex(ValueError, '不存在'):
            self.cmd('provenance_batch_link', batch_id=batch['id'], links=[
                {'kind': 'other', 'label': '不可部分写入'}, {'kind': 'cryo', 'lot_id': 'missing'},
            ])
        self.assertEqual(self.store.state(), state)
        with self.assertRaises(Conflict):
            self.store.mutate('provenance_batch_unlink',
                              {'batch_id': batch['id'], 'link_id': batch['links'][0]['id']}, state['revision'] - 1)
        state = self.cmd('provenance_batch_unlink', batch_id=batch['id'], link_id=batch['links'][0]['id'])
        self.assertEqual(len(state['provenance']['batches'][0]['links']), 4)

    def test_same_well_new_population_keeps_previous_snapshot(self):
        state = self.cmd('create', name='容器', type='6孔板')
        cid = state['containers'][0]['id']
        self.cmd('wells', id=cid, wells=['A1'], patch={
            'cell': '细胞甲', 'kind': '细胞系', 'day0': self.at[:10], 'anchor': '传代',
        })
        state = self.cmd('provenance_identity_save', name='测试身份', status='unknown')
        ref = {'kind': 'culture', 'container_id': cid, 'well': 'A1'}
        state = self.cmd('provenance_batch_save', name='来源批次', identity_id=state['provenance']['identities'][0]['id'], links=[ref])
        first = state['provenance']['batches'][0]['links'][0]
        self.cmd('wells', id=cid, wells=['A1'], patch={'cell': '细胞乙'})
        state = self.cmd('provenance_batch_link', batch_id=state['provenance']['batches'][0]['id'], links=[ref])
        links = state['provenance']['batches'][0]['links']
        self.assertEqual(links[0], first)
        self.assertEqual([link['sample'] for link in links], ['细胞甲', '细胞乙'])
