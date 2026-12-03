"""Breeding, pedigree and genotype transactions on synthetic room/ANIM rows only."""
import sys as _sys
from pathlib import Path as _Path
_APP_DIR = str(_Path(__file__).resolve().parents[1] / 'app')
if _APP_DIR not in _sys.path:
    _sys.path.insert(0, _APP_DIR)

from copy import deepcopy
from pathlib import Path
import tempfile
import unittest

from animal_room import RoomEdit, apply_room_command, room_view
from store import Conflict, Store
from test_animal_room_model import roster, study


class ColonyModelTests(unittest.TestCase):
    def setUp(self):
        self.today = '2026-11-30'
        self.state = {'revision': 0, 'lab_records': []}

    def cmd(self, op, **fields):
        return apply_room_command(self.state, {'op': op, **fields}, self.today)

    def reject(self, op, **fields):
        before = deepcopy(self.state)
        with self.assertRaises(ValueError):
            self.cmd(op, **fields)
        self.assertEqual(self.state, before)

    def cage(self, code, purpose='stock', **fields):
        return self.cmd('cage_save', code=code, purpose=purpose, species='小鼠', **fields)['cage_id']

    def animal(self, cage, name, sex, **fields):
        return self.cmd('animal_save', cage_id=cage, animal_id=name, sex=sex, **fields)['key']

    def view(self, date=None):
        return room_view(self.state, date or self.today)

    def colony(self, date=None):
        view = self.view(date)
        self.assertIn('colony', view, '动物房应以稳定个体和当前笼位投影繁育记录')
        return view['colony']

    def family(self, trio=False):
        self.source = self.cage('后备', 'breeder_stock')
        self.breed = self.cage('配对', 'breeding')
        self.male = self.cage('断奶公', 'weaning')
        self.female = self.cage('断奶母', 'weaning')
        self.sire = self.animal(self.source, '父', '公', birth_date='2026-01-01')
        self.dam = self.animal(self.source, '母1', '雌', birth_date='2026-07-01')
        self.dam2 = self.animal(self.source, '母2', 'F', birth_date='2026-07-02') if trio else None
        self.strain_id = self.cmd('colony_strain_save', name='B6-合成甲', background='B6',
            loci=[{'name': 'Lα'}, {'name': 'Lβ', 'alleles': ['x', 'y', 'z']}])['strain_id']
        self.l1, self.l2 = [l['id'] for l in self.colony()['strains'][0]['loci']]
        self.dams = [self.dam, self.dam2] if trio else [self.dam]
        for key in [self.sire, *self.dams]:
            self.cmd('colony_profile_save', key=key, strain_id=self.strain_id, generation='P0', source='供应方原始登记')
        self.pair = self.cmd('colony_pair', cage_id=self.breed, sire_key=self.sire, dam_keys=self.dams,
                             date='2026-09-01')['pairing_id']

    def litter(self, dam=None, date='2026-10-01', count=4, total=5):
        return self.cmd('colony_litter', pairing_id=self.pair, dam_key=dam or self.dam, date=date,
                        born_alive=count, total_born=total)['litter_id']

    def wean(self, litter, date='2026-10-22', **fields):
        return self.cmd('colony_wean', litter_id=litter, date=date, male_cage_id=self.male,
                        female_cage_id=self.female, **fields)['child_keys']

    def test_legacy_roster_is_pure_no_auto_call_and_study_purpose(self):
        self.state['lab_records'] = [study('S', [roster('old', '旧个体', genotype='旧自由文本标记')])]
        before = deepcopy(self.state)
        view = self.view()
        self.assertEqual(self.state, before)
        self.assertEqual(view['cages'][0].get('purpose'), 'study')
        self.assertEqual(view['cages'][0]['members'][0]['genotype'], '旧自由文本标记')
        self.assertEqual(self.colony()['animals']['S|old']['calls'], {})
        self.assertEqual(self.colony()['strains'], [])
        self.assertEqual(self.colony()['alerts'], [])
        self.assertIsNone(self.colony()['stats']['survival_percent'])

    def test_cage_purpose_checks_enrollment_and_protects_breeding_cage(self):
        self.family()
        self.reject('cage_save', id=self.breed, purpose='study')
        self.reject('cage_save', id=self.breed, purpose='freeform')
        self.reject('cage_save', id=self.breed, purpose='stock')
        self.reject('colony_pair', cage_id=self.breed, sire_key=self.sire, dam_keys=[self.dam], date=self.today)
        self.reject('colony_pair', cage_id=self.source, sire_key=self.sire, dam_keys=[self.dam], date=self.today)
        self.reject('move', keys=[self.sire], to_cage_id=self.source, date=self.today)

    def test_catalog_rejects_orphaning_rename_or_duplicate_and_nonexistent_locus(self):
        self.family()
        self.reject('colony_strain_save', name='Ｂ６-合成甲', loci=[])
        loci = self.colony()['strains'][0]['loci']
        self.assertEqual(loci[0]['alleles'], ['WT', '+', '-', 'fl'])
        self.cmd('colony_call', key=self.sire, locus_id=self.l2, status='confirmed', alleles=['x','y'],
                 evidence={'note':'原始文件'}, date=self.today)
        self.reject('colony_strain_save', id=self.strain_id, name='甲', loci=[{'id': self.l1, 'name': 'X'}])
        self.reject('colony_strain_save', id=self.strain_id, name='甲', loci=[loci[0], {**loci[1], 'alleles':['y','z']}])
        self.reject('colony_strain_save', id=self.strain_id, name='甲', loci=[*loci, {'name': 'Ｌα'}])
        self.cmd('colony_strain_save', id=self.strain_id, name='甲', loci=[{**loci[0], 'name': '位点甲'}, loci[1]])
        self.assertEqual(self.colony()['strains'][0]['loci'][0]['id'], self.l1)
        self.reject('colony_call', key=self.sire, locus_id='unknown', status='confirmed', alleles=['WT'],
                    evidence={'note': '原始报告'}, date=self.today)

    def test_specific_dam_plug_stage_separation_and_independent_litter_numbers(self):
        self.family(trio=True)
        self.cmd('colony_plug', pairing_id=self.pair, dam_key=self.dam, date='2026-09-03')
        self.cmd('colony_plug', pairing_id=self.pair, dam_key=self.dam2, date='2026-09-04')
        pair = self.colony('2026-09-04')['pairings'][0]
        self.assertEqual(pair['embryonic_days'], {self.dam: 'E1.5', self.dam2: 'E0.5'})
        self.assertEqual(self.colony('2026-09-21')['pairings'][0]['embryonic_days'].get(self.dam), 'E18.5')
        self.assertNotIn(self.dam, self.colony('2026-09-22')['pairings'][0]['embryonic_days'])
        self.reject('colony_plug', pairing_id=self.pair, dam_key='missing', date='2026-09-06')
        self.reject('colony_separate', pairing_id=self.pair, to_cage_id=self.source, date='2026-09-03')
        self.cmd('colony_separate', pairing_id=self.pair, to_cage_id=self.source, date='2026-09-05')
        self.reject('colony_plug', pairing_id=self.pair, dam_key=self.dam, date='2026-09-06')
        self.reject('colony_separate', pairing_id=self.pair, to_cage_id=self.source, date='2026-09-06')
        a = self.litter(date='2026-09-25')
        b = self.litter(dam=self.dam2, date='2026-09-26')
        self.assertEqual([x['index'] for x in self.colony()['litters'] if x['id'] in [a,b]], [1,1])
        self.assertEqual(next(c for c in self.view()['cages'] if c['id'] == self.source)['active_count'], 1)
        self.assertEqual(next(c for c in self.view()['cages'] if c['id'] == self.breed)['active_count'], 2)

    def test_one_time_split_creates_only_weaned_mice_with_parents_by_stable_key(self):
        self.family()
        li = self.litter()
        self.assertEqual(self.colony()['litters'][0]['weaned_count'], None)
        self.reject('colony_wean', litter_id=li, date='2026-09-30', male_count=1, female_count=1,
                    male_cage_id=self.male, female_cage_id=self.female)
        self.reject('colony_wean', litter_id=li, date='2026-10-22', male_count=4, female_count=1,
                    male_cage_id=self.male, female_cage_id=self.female)
        self.reject('colony_wean', litter_id=li, date='2026-10-22', male_count=1, female_count=1,
                    male_cage_id=self.male, female_cage_id=self.male)
        kids = self.wean(li, rows=[{'animal_id':'耳01','sex':'M','ear_code':'右1'},
                                  {'animal_id':'耳02','sex':'F'},{'animal_id':'耳03','sex':'F'}])
        self.reject('colony_wean', litter_id=li, date='2026-10-23', rows=[])
        profiles = self.colony()['animals']
        for key in kids:
            self.assertEqual([profiles[key][f] for f in ('sire_key','dam_key','litter_id','generation')],
                             [self.sire, self.dam, li, 'F1'])
            self.assertEqual(profiles[key]['pending_loci'], [self.l1, self.l2])
            self.assertEqual(self.state['animal_room']['stock'][key]['birth_date'], '2026-10-01')
        self.assertEqual(self.state['animal_room']['stock'][kids[0]]['ear_code'], '右1')
        self.assertEqual((self.colony()['stats']['survival_percent'], self.colony()['stats']['born_alive']), (75,4))
        self.assertTrue(all(not r['observations'] for r in self.state['animal_room']['stock'].values()))

    def test_counts_zero_unknown_and_interval_denominators(self):
        self.family()
        a = self.litter(date='2026-09-10', count=4)
        b = self.litter(date='2026-10-05', count=3)
        self.wean(a, date='2026-10-01', male_count=0, female_count=0)
        self.assertEqual(self.colony()['stats']['survival_percent'], 0)
        self.assertEqual(self.colony()['stats']['mean_litter_interval_days'], 25)
        self.assertEqual(self.colony()['stats']['by_dam'][0]['litter_count'], 2)
        self.assertEqual(next(l for l in self.colony()['litters'] if l['id']==b)['index'], 2)
        kids = self.wean(b, date='2026-10-27', male_count=1, female_count=2)
        self.assertEqual(len(set(kids)), 3)
        rows = [self.state['animal_room']['stock'][key] for key in kids]
        self.assertEqual(len({r['animal_id'] for r in rows}), 3)
        self.assertTrue(all(not r['ear_code'] for r in rows))
        self.assertAlmostEqual(self.colony()['stats']['survival_percent'], 100*3/7, places=1)
        self.reject('colony_litter', pairing_id=self.pair, dam_key=self.dam, date='2026-10-05', born_alive=1)
        self.reject('colony_litter', pairing_id=self.pair, dam_key=self.dam, date='2026-10-06', born_alive=3, total_born=2)

    def test_dashboard_boundaries_with_individual_missing_loci_and_no_read_side_effect(self):
        self.family(trio=True)
        li = self.litter(count=1, total=1)
        # Only the other dam has continuously shared a cage >45 days without litter.
        before = deepcopy(self.state)
        alerts = self.colony('2026-10-16')['alerts']
        self.assertFalse(any(r['kind']=='no_litter' for r in alerts))
        alerts = self.colony('2026-10-17')['alerts']
        self.assertEqual([r['key'] for r in alerts if r['kind']=='no_litter'], [self.dam2])
        self.assertEqual(self.state, before)
        alerts = self.colony('2026-10-22')['alerts']
        self.assertEqual([(r['kind'],r['overdue']) for r in alerts if r.get('litter_id') == li and r['kind']=='wean'],
                         [('wean',False)])
        self.assertTrue(any(r['kind']=='genotype' and r.get('litter_id')==li for r in alerts))
        self.assertTrue(any(r['kind']=='genotype_overdue' and r.get('litter_id')==li
                            for r in self.colony('2026-10-23')['alerts']))
        self.assertTrue(any(r['kind']=='breeder_age' and r['key']==self.sire for r in alerts))
        kids = self.wean(li, male_count=1, female_count=0)
        self.assertTrue(any(r['kind']=='genotype_overdue' and r.get('key')==kids[0] for r in self.colony()['alerts']))
        for locus, alleles in ((self.l1,['WT']), (self.l2,['x','z'])):
            self.cmd('colony_call', key=kids[0], locus_id=locus, status='confirmed', alleles=alleles,
                     evidence={'note':'人工原始结果'}, date=self.today)
        self.assertFalse(any(r['kind'].startswith('genotype') and r.get('key')==kids[0] for r in self.colony()['alerts']))
        self.reject('colony_settings', genotype_day=22, genotype_end_day=21)
        self.cmd('colony_settings', wean_day=23, genotype_day=12, genotype_end_day=18, breeder_weeks=39, open_days=61)
        self.assertEqual(self.colony()['settings']['genotype_end_day'],18)

    def test_manual_multilocus_calls_keep_legacy_unknown_evidence_and_native_identity(self):
        self.family()
        key = self.wean(self.litter(count=1, total=1), male_count=1, female_count=0)[0]
        self.cmd('animal_save', key=key, cage_id=self.male, genotype='旧自由文字')
        self.reject('colony_call', key=key, locus_id=self.l1, status='confirmed', alleles=['?'],
                    date='2026-10-22', evidence={'note':'raw'})
        self.reject('colony_call', key=key, locus_id=self.l2, status='confirmed', alleles=['bad'],
                    date='2026-10-22', evidence={'note':'raw'})
        self.reject('colony_call', key=key, locus_id=self.l1, status='confirmed', alleles=['WT'],
                    date='2026-10-22', evidence={})
        base=dict(key=key, locus_id=self.l1, date='2026-10-24', evidence={'note':'人工原始资料'})
        self.cmd('colony_call', **base, status='confirmed', alleles=['WT'])
        self.cmd('colony_call', **{**base,'date':'2026-10-25'}, status='redo', alleles=[])
        p=self.colony()['animals'][key]
        self.assertEqual(p['calls'][self.l1]['alleles'], ['WT'])
        self.assertIn(self.l1, p['pending_loci'])
        self.assertEqual(p['history'][-1]['status'], 'redo')
        self.reject('colony_call', **base, status='confirmed', alleles=['-','-'])
        self.cmd('colony_call', **{**base,'date':'2026-10-26'}, status='confirmed', alleles=['-','-'], replace=True)
        self.cmd('colony_call', key=key,locus_id=self.l2, date='2026-10-27',status='confirmed',
                 alleles=['x','y'], evidence={'note':'独立报告'})
        self.assertEqual(self.colony()['animals'][key]['pending_loci'], [])
        self.state['lab_records'] = [study('S', [], data={'species':'小鼠'})]
        native=self.cage('实验甲','study',study_id='S')
        self.cmd('colony_route', keys=[key], destination='study', to_cage_id=native, group='实验', date='2026-10-30')
        room=self.view()
        member=next(c for c in room['cages'] if c['id']==native)['members'][0]
        self.assertEqual((member['key'],member['study_id'],member['group']), (key,'S','实验'))
        self.assertNotIn(key,self.state['animal_room']['stock'])
        self.assertEqual(member['colony']['legacy_genotype'],'旧自由文字')
        self.assertEqual(member['colony']['calls'][self.l2]['evidence']['note'],'独立报告')
        self.assertIn('-/-',self.state['lab_records'][0]['tables']['animals'][0]['genotype'])
        self.assertEqual(member['colony']['litter_id'], self.colony()['litters'][0]['id'])
        self.assertEqual(self.colony()['animals'][key]['destination'],'study')

    def test_kinship_warns_and_explicit_generation_retained_without_inferred_alleles(self):
        self.family()
        li=self.litter()
        kids=self.wean(li, male_count=1, female_count=1)
        second=self.cage('二次配对','breeding')
        res=self.cmd('colony_pair', cage_id=second, sire_key=kids[0], dam_keys=[kids[1]], date='2026-11-03',
                     generation='N2')
        pair=next(p for p in self.colony()['pairings'] if p['id']==res['pairing_id'])
        self.assertTrue(pair['kinship_warnings'])
        self.assertEqual(pair['generation'],'N2')
        self.assertEqual(self.colony()['animals'][kids[0]]['calls'],{})
        self.reject('colony_profile_save', key=self.sire, sire_key=kids[0], generation='P0')
        self.reject('colony_profile_save', key=kids[0], dam_key=self.sire, generation='N1')

    def test_atomic_automatic_sex_cages_and_independent_ids_across_litters(self):
        self.family()
        a = self.litter(count=3)
        original = set(self.state['animal_room']['cages'])
        self.reject('colony_wean', litter_id=a, date='2026-10-23', male_count=1, female_count=2,
                    male_cage_code='公母同号', female_cage_code='公母同号')
        self.reject('colony_wean', litter_id=a, date='2026-10-23', male_count=1, female_count=2,
                    male_cage_code='新笼', female_cage_code='配对')
        result = self.cmd('colony_wean', litter_id=a, date='2026-10-23', male_count=1, female_count=2)
        cages = self.state['animal_room']['cages']
        new_ids = set(cages) - original
        self.assertEqual(new_ids, {result['male_cage_id'], result['female_cage_id']})
        self.assertEqual([cages[c]['purpose'] for c in new_ids], ['weaning', 'weaning'])
        male = next(c for c in self.view()['cages'] if c['id'] == result['male_cage_id'])
        self.assertEqual([m['sex'] for m in male['members']], ['M'])
        b = self.litter(date='2026-11-01', count=2)
        later = self.cmd('colony_wean', litter_id=b, date='2026-11-24', male_count=0, female_count=1,
                         female_cage_code='本窝母笼')
        self.assertFalse(later.get('male_cage_id'))
        self.assertEqual(len(set(self.state['animal_room']['cages']) - new_ids - original), 1)
        self.assertEqual(self.state['animal_room']['cages'][later['female_cage_id']]['code'], '本窝母笼')
        self.assertFalse(set(result['child_keys']) & set(later['child_keys']))

    def test_route_new_breeder_stock_then_new_breeding_cage_without_claiming_pair(self):
        self.family()
        key = self.wean(self.litter(count=1), male_count=1, female_count=0)[0]
        self.cmd('colony_call', key=key, locus_id=self.l1, status='confirmed', alleles=['fl','+'],
                 evidence={'note':'合成来源'}, date='2026-10-23')
        self.cmd('colony_route', keys=[key], destination='stock', to_cage_code='留种架01',
                 new_purpose='breeder_stock', date='2026-10-24')
        self.assertEqual(next(c for c in self.view()['cages'] if c['code']=='留种架01')['purpose'], 'breeder_stock')
        self.reject('colony_route', keys=[key], destination='rebreed', to_cage_id=self.breed, date='2026-10-25')
        self.cmd('colony_route', keys=[key], destination='rebreed', to_cage_code='复配笼02',
                 new_purpose='breeding', date='2026-10-25')
        current = next(c for c in self.view()['cages'] if c['code']=='复配笼02')
        self.assertEqual(current['members'][0]['key'],key)
        self.assertEqual(len(self.colony()['pairings']), 1)
        self.reject('colony_route', keys=[key], destination='rebreed', to_cage_id=current['id'], date='2026-10-25')
        self.cmd('colony_route', keys=[key], destination='archive', reason='实际退出繁育', date='2026-10-26')
        self.assertEqual(self.colony()['animals'][key]['destination'],'archive')
        self.assertFalse(next(c for c in self.view()['cages'] if c['id']==current['id'])['members'][0]['active'])

    def test_late_pcr_outcome_on_previously_sampled_animal_preserves_archived_study(self):
        from colony import apply_locus_call
        self.family()
        key = self.wean(self.litter(count=1,total=1), male_count=1,female_count=0)[0]
        self.state['lab_records']=[study('S',[],data={'species':'小鼠'})]
        cage=self.cage('结题','study',study_id='S')
        self.cmd('move', keys=[key], to_cage_id=cage,date='2026-10-23')
        self.cmd('animal_save', key=key, cage_id=cage, exit_kind='endpoint',exit_date='2026-10-27')
        self.state['lab_records'][0]['status']='completed'
        before=deepcopy(self.state['lab_records'])
        args=dict(status='confirmed',alleles=['fl','+'],date='2026-10-30',allow_inactive=True)
        with self.assertRaises(ValueError):
            apply_locus_call(RoomEdit(self.state,self.today),key,self.l1,**args,
                             evidence={'record_id':'PCR-fixture','sampled_on':'2026-10-28'})
        edit=RoomEdit(self.state,self.today)
        apply_locus_call(edit,key,self.l1,**args,evidence={'record_id':'PCR-fixture','sampled_on':'2026-10-25'})
        edit.finish()
        self.assertEqual(self.state['lab_records'], before)
        member=next(c for c in self.view()['cages'] if c['id']==cage)['members'][0]
        self.assertFalse(member['active'])
        self.assertIn('fl/+',member['genotype'])

    def test_snapshot_pedigree_and_backcross_count_from_reference_parent(self):
        self.family(trio=True)
        l1=self.litter(dam=self.dam,date='2026-10-01')
        l2=self.litter(dam=self.dam2,date='2026-10-01')
        litters=sorted(self.colony()['litters'],key=lambda l:l['pair_index'])
        self.assertEqual([l['pair_index'] for l in litters],[1,2])
        self.assertEqual([l['index'] for l in litters],[1,1])
        self.assertEqual(self.colony()['stats']['by_pair'][0]['litter_count'],2)
        self.cmd('colony_separate',pairing_id=self.pair,to_cage_id=self.source,date='2026-10-02')
        child=self.wean(l1,male_count=0,female_count=1)[0]
        new_cage=self.cage('回交','breeding')
        result=self.cmd('colony_pair',cage_id=new_cage,sire_key=self.sire,dam_keys=[child],
                        generation_mode='backcross',recurrent_parent_key=self.sire,date='2026-11-01')
        second=next(p for p in self.colony()['pairings'] if p['id']==result['pairing_id'])
        self.assertEqual((second['generation'],second['generation_mode'],second['recurrent_parent_key']),
                         ('N1','backcross',self.sire))
        self.assertEqual(second['parent_snapshots'][1]['generation'],'F1')
        self.assertTrue(second['kinship_warnings'])
        self.assertEqual(self.colony()['stats']['by_pair'][1]['litter_count'],0)

    def test_unused_catalogue_alleles_can_change_and_archived_calls_keep_old_lane_evidence(self):
        self.family()
        loci=self.colony()['strains'][0]['loci']
        self.cmd('colony_strain_save',id=self.strain_id,name='合成',loci=[{**loci[0],'alleles':['A','B']}])
        saved=self.colony()['strains'][0]['loci']
        self.assertEqual([(l['id'],l['alleles']) for l in saved], [(self.l1,['A','B'])])
        self.state['lab_records'].append({'id':'PCR-1','type':'pcr','colony_pcr':{'strain_id':self.strain_id,
                                    'loci':deepcopy(saved)}})
        self.reject('colony_strain_save',id=self.strain_id,name='合成',loci=[])
        self.reject('colony_strain_save',id=self.strain_id,name='合成',loci=[{**saved[0],'alleles':['A']}])

    def test_existing_weaning_cage_pups_with_birth_date_get_window_and_truthful_event_dates(self):
        self.family()
        res=self.cmd('colony_litter',pairing_id=self.pair,dam_key=self.dam,date='2026-10-03',born_alive=2)
        self.assertEqual(res.get('date'), '2026-10-03')
        imported=self.animal(self.male,'外来已断奶','M',birth_date='2026-11-10')
        self.cmd('colony_profile_save',key=imported,strain_id=self.strain_id,source='原始引种记录')
        self.assertIn(imported,[a.get('key') for a in self.colony()['alerts'] if a['kind']=='genotype'])
        self.cmd('colony_settings',genotype_day=0)
        self.assertIn(imported,[a.get('key') for a in self.colony('2026-11-10')['alerts'] if a['kind']=='genotype'])

    def test_manual_free_text_correction_keeps_structured_current_calls_without_loss(self):
        self.family()
        self.cmd('animal_save',key=self.sire,cage_id=self.breed,genotype='原备注')
        self.cmd('colony_call',key=self.sire,locus_id=self.l1,status='confirmed',alleles=['WT'],
                 date=self.today,evidence={'note':'纸质判读'})
        self.cmd('animal_save',key=self.sire,cage_id=self.breed,genotype='更正后的原标记')
        member=next(m for c in self.view()['cages'] for m in c['members'] if m['key']==self.sire)
        self.assertEqual(member['colony']['legacy_genotype'], '更正后的原标记')
        self.assertIn('WT',member['genotype'])
        self.reject('colony_call',key=self.sire,locus_id=self.l2,status='confirmed',alleles=['x','x'],
                    date=self.today,evidence={'record_id':'不存在的PCR','original_id':'伪造证据'})

    def test_terminal_parent_closes_actual_cohousing_without_inventing_a_sire_transfer(self):
        self.family(trio=True)
        self.cmd('colony_plug',pairing_id=self.pair,dam_key=self.dam2,date='2026-09-05')
        self.reject('animal_save',key=self.sire,cage_id=self.breed,exit_kind='endpoint',exit_date='2026-09-04')
        self.cmd('animal_save',key=self.dam,cage_id=self.breed,exit_kind='withdrawal',exit_date='2026-09-07')
        pair=self.colony()['pairings'][0]
        self.assertFalse(pair.get('cohousing_ended_on'))
        self.assertEqual(pair.get('dam_ended_on',{}).get(self.dam),'2026-09-07')
        self.cmd('animal_save',key=self.sire,cage_id=self.breed,exit_kind='endpoint',exit_date='2026-09-08')
        pair=self.colony()['pairings'][0]
        self.assertEqual(pair['cohousing_ended_on'],'2026-09-08')
        self.assertFalse(pair['separated_on'])
        self.assertFalse(any(r['kind']=='no_litter' for r in self.colony()['alerts']))
        self.assertFalse(any(m['key']==self.sire and m['from_cage_id']==self.breed for m in self.view()['moves']))
        self.cmd('animal_save',key=self.sire,cage_id=self.breed,exit_kind='endpoint',exit_date='2026-09-09')
        self.assertEqual(self.colony()['pairings'][0]['cohousing_ended_on'], '2026-09-09')
        self.cmd('move',keys=[self.dam2],to_cage_id=self.source,date='2026-09-09')

    def test_journaled_atomic_undo_and_idempotent_repeat(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(Path(folder))
            original=store.state()
            payload={'op':'colony_strain_save','name':'Synthetic','loci':[{'name':'L'}]}
            once=store.mutate('animal_room',payload,original['revision'],'test-id')
            again=store.mutate('animal_room',payload,original['revision'],'test-id')
            self.assertEqual(once['revision'],again['revision'])
            with self.assertRaises(Conflict):
                store.mutate('animal_room',dict(payload,name='New'),original['revision'])
            restored=store.mutate('undo',{'target_event_id':store.undo_info()['event_id']},again['revision'])
            self.assertEqual(original.get('animal_room'),restored.get('animal_room'))
            self.assertEqual(store.animal_room_view()['colony']['strains'],[])

    def test_add_and_replace_pcr_record_with_one_anim_version_and_immutable_snapshot(self):
        self.state['lab_records']=[study('S',[roster('r','R')]),{'id':'PCR-old','version':1,'type':'pcr'},
            {'id':'ref','snapshot':{'id':'PCR-old','version':1}}]
        edit=RoomEdit(self.state,self.today)
        self.assertTrue(hasattr(edit,'add_lab_record'))
        edit.add_lab_record({'id':'PCR-new','version':1,'type':'pcr'})
        edit.update_lab_record({'id':'PCR-old','version':2,'type':'pcr'})
        edit.animal('S|r')['genotype']='确认'
        self.assertEqual(edit.finish(),['S'])
        records={r['id']:r for r in self.state['lab_records']}
        self.assertEqual(records['S']['version'],2)
        self.assertEqual(records['PCR-old']['version'],2)
        self.assertIn('PCR-new',records)
        self.assertEqual(records['ref']['snapshot'],{'id':'PCR-old','version':1})


if __name__=='__main__':
    unittest.main()
