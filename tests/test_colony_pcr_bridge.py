"""Room → PCR and explicit evidence writeback with synthetic animals only."""
import sys as _sys
from pathlib import Path as _Path
_APP_DIR = str(_Path(__file__).resolve().parents[1] / 'app')
if _APP_DIR not in _sys.path:
    _sys.path.insert(0, _APP_DIR)

from copy import deepcopy
import unittest

from animal_room import apply_room_command, preview_command, room_view

TODAY = '2026-03-04'


class ColonyPCRBridgeTest(unittest.TestCase):
    def setUp(self):
        self.state = {'revision': 0, 'containers': [], 'lab_records': []}
        out = self.cmd('colony_strain_save', name='Test line', loci=[
            {'name':'L-A','alleles':['+','-','fl','WT']},{'name':'L-B','alleles':['x','y']}])
        self.strain = out['strain_id']
        self.loci = out['locus_ids']
        self.cage = self.cmd('cage_save', code='WEAN', species='小鼠', strain='Test line', purpose='weaning')['cage_id']
        self.keys = []
        for label in ['P-01','P-02']:
            key = self.cmd('animal_save', cage_id=self.cage,animal_id=label, sex='雄', ear_code='L1')['key']
            self.cmd('colony_profile_save',key=key,strain_id=self.strain)
            self.keys.append(key)

    def cmd(self, op, **fields):
        return apply_room_command(self.state, {'op':op, **fields}, TODAY)

    def start(self):
        result = self.cmd('colony_pcr_start',cage_id=self.cage,keys=self.keys,locus_ids=self.loci,request_tag='test-launch')
        return next(r for r in self.state['lab_records'] if r['id']==result['record_id'])

    def test_controlled_start_selects_only_stable_animals_and_empty_controls(self):
        record = self.start()
        self.assertEqual((record['variant'],record['version'],record['status']),('pcr',1,'draft'))
        self.assertEqual([a['key'] for a in record['colony_pcr']['animals']],self.keys)
        self.assertEqual([a['ear_code'] for a in record['colony_pcr']['animals']],['L1','L1'])
        lanes=record['gel_workbench']['gels'][0]['lanes']
        assigned=[lane for lane in lanes if lane.get('animal_key')]
        self.assertEqual([l['animal_key'] for l in assigned],self.keys)
        self.assertTrue(all(l['role']=='sample' and not l.get('locus_calls') for l in assigned))
        self.assertTrue({'marker','positive','negative'} <= {l['role'] for l in lanes})
        before=deepcopy(self.state)
        with self.assertRaisesRegex(ValueError,'已建|已发起'):
            self.start()
        self.assertEqual(self.state,before)

    def test_writeback_needs_saved_version_and_covered_explicit_calls(self):
        record=self.start()
        with self.assertRaisesRegex(ValueError,'版本'):
            self.cmd('colony_pcr_apply',record_id=record['id'],expected_version=999)
        with self.assertRaisesRegex(ValueError,'判定'):
            self.cmd('colony_pcr_apply',record_id=record['id'],expected_version=1)
        first=next(l for l in record['gel_workbench']['gels'][0]['lanes'] if l.get('animal_key'))
        first['locus_calls']={self.loci[0]:'+/-'}
        before=deepcopy(self.state)
        view=preview_command(self.state,{'op':'colony_pcr_apply','record_id':record['id'],'expected_version':1},TODAY)
        self.assertEqual(view['rows'][0]['images'],[])
        with self.assertRaisesRegex(ValueError,'对齐'):
            self.cmd('colony_pcr_apply',record_id=record['id'],expected_version=1)
        self.assertEqual(self.state,before)

    def test_confirmed_evidence_replay_and_conflicting_results_are_atomic(self):
        from gel_image_model import default_alignment, image_signature
        from test_gel_images_model import png
        import hashlib
        record = self.start()
        gel = record['gel_workbench']['gels'][0]
        assigned = [lane for lane in gel['lanes'] if lane.get('animal_key')]
        for lane in assigned:
            lane['locus_calls'] = {self.loci[0]:'fl/+'}
        image = dict(id='IMG-A', original_id=hashlib.sha256(png()).hexdigest(), label='L-A',
                     filename='gel.png', primer='L-A', antibody='', exposure='', alignment=default_alignment(gel))
        image['signature'] = image_signature(gel, image)
        image['annotated_id'] = hashlib.sha256(png(image['signature'])).hexdigest()
        gel['images'] = [image]
        payload = {'record_id':record['id'], 'expected_version':1}
        before = deepcopy(self.state)
        plan = preview_command(self.state, {'op':'colony_pcr_apply', **payload}, TODAY)
        self.assertEqual(self.state,before)
        self.assertEqual([r['position'] for r in plan['rows']], ['2','3'])
        outcome = self.cmd('colony_pcr_apply',**payload)
        self.assertEqual((outcome['version'], outcome['decision_count']), (2,2))
        member = room_view(self.state,TODAY)['colony']['animals'][self.keys[0]]
        call = member['calls'][self.loci[0]]
        self.assertEqual(call['alleles'], ['fl','+'])
        self.assertEqual(call['evidence']['annotated_id'],image['annotated_id'])
        self.assertEqual(call['evidence']['record_version'],1)
        after = deepcopy(self.state)
        with self.assertRaisesRegex(ValueError,'重复|已经'):
            self.cmd('colony_pcr_apply',record_id=record['id'],expected_version=2)
        self.assertEqual(self.state,after)
        new = self.state['lab_records'][-1]
        lanes = [l for l in new['gel_workbench']['gels'][0]['lanes'] if l.get('animal_key')]
        lanes[0]['locus_calls'][self.loci[0]] = '-/-'
        before = deepcopy(self.state)
        with self.assertRaisesRegex(ValueError,'更正|确认'):
            self.cmd('colony_pcr_apply',record_id=new['id'],expected_version=2)
        self.assertEqual(self.state,before)
        self.cmd('colony_pcr_apply',record_id=new['id'],expected_version=2,confirm_replace=True)
        member=room_view(self.state,TODAY)['colony']['animals'][self.keys[0]]
        self.assertEqual([h['alleles'] for h in member['history']], [['fl','+'],['-','-']])
