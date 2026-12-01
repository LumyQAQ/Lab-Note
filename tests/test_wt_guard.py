"""Plan A guard regressions through revision-checked writes on synthetic stores."""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
from agent_api import v1_action_cryo_withdraw
from cryo_storage import contamination_risk_map
from store import Store


class WtGuardTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Store(temp.name)

    def command(self, action, **payload):
        return self.db.mutate(action, payload, self.db.state()['revision'])

    def stock(self, **payload):
        return self.command('cryo_stock_create', name='Synthetic sample', at='2020-01-01',
                            vials=1, storage_stage='unassigned', **payload)['frozen_batches'][-1]

    def test_edits_and_resistance_remove_wt_but_nonediting_and_empty_stay_distinct(self):
        for treatment in ('CD7 KO', 'GFP', '空载对照', '基因编辑', 'CD7 +/-'):
            with self.subTest(treatment=treatment):
                lot = self.stock(special_treatments=['wt', treatment])
                self.assertEqual(lot['special_treatments'], [treatment])
        lot = self.stock(special_treatments=['WT', '亚克隆挑选', '流式分选'])
        self.assertEqual(lot['special_treatments'], ['WT', '亚克隆挑选', '流式分选'])
        self.assertEqual(self.stock(special_treatments=[])['special_treatments'], [])
        self.assertEqual(self.stock(special_treatments=['WT'], resistance_tags=['-Puro'])['special_treatments'], [])

    def test_resistance_only_update_and_undo_preserve_prior_annotation(self):
        lot = self.stock(special_treatments=['WT', '流式分选'])
        changed = self.command('cryo_batch_update', lot_id=lot['id'], resistance_tags=['-Neo'])
        self.assertEqual(changed['frozen_batches'][-1]['special_treatments'], ['流式分选'])
        restored = self.command('undo', target_event_id=self.db.undo_info()['event_id'])
        self.assertEqual(restored['frozen_batches'][-1], lot)

    def test_template_guard_applies_without_mutating_unrelated_stock(self):
        lot = self.stock(special_treatments=['WT'])
        state = self.command('cryo_template_save', name='Synthetic template', label='Synthetic',
                             special_treatments=['WT', 'mCherry'])
        self.assertEqual(state['cryo_storage']['templates'][0]['special_treatments'], ['mCherry'])
        self.assertEqual(state['frozen_batches'][-1], lot)

    def test_red_risk_requires_boolean_true_and_rejections_leave_state_unchanged(self):
        state = self.command('cryo_stock_create', name='Synthetic risk sample', at='2020-01-01',
                             vials=3, storage_stage='unassigned')
        lot_id = state['frozen_batches'][-1]['id']
        for _ in range(2):
            state = self.command('cryo_withdraw_vials', lot_id=lot_id, vials=1, mode='take', at='2020-01-02T09:00')
            self.command('cryo_mark_contamination', withdrawal_id=state['frozen_withdrawals'][-1]['id'],
                         at='2020-01-02T10:00', kind='Synthetic positive')
        before = self.db.state()
        self.assertEqual(contamination_risk_map(before)[lot_id]['level'], 'red')
        payload = {'lot_id': lot_id, 'vials': 1, 'mode': 'take', 'at': '2020-01-03T09:00'}
        for ack in (None, False, 0, 1, 'true', 'false', [], {}):
            with self.subTest(ack=ack):
                with self.assertRaisesRegex(ValueError, 'ack_risk=true'):
                    v1_action_cryo_withdraw(self.db, {**payload, 'ack_risk': ack})
                self.assertEqual(self.db.state(), before)
        result = v1_action_cryo_withdraw(self.db, {**payload, 'ack_risk': True})
        self.assertTrue(result['ok'])
        self.assertEqual(result['contamination_warning']['level'], 'red')
        restored = self.command('undo', target_event_id=self.db.undo_info()['event_id'])
        self.assertEqual(restored['frozen_withdrawals'], before['frozen_withdrawals'])


if __name__ == '__main__':
    unittest.main()
