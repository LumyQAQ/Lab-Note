"""Existing ANIM editors must not detach permanently identified colony animals."""
import sys as _sys
from pathlib import Path as _Path
_APP_DIR = str(_Path(__file__).resolve().parents[1] / 'app')
if _APP_DIR not in _sys.path:
    _sys.path.insert(0, _APP_DIR)

from copy import deepcopy
import unittest
from animal_room import apply_room_command, room_view
from lab_records import apply_lab_record

DAY='2026-04-02'


class ColonyLedgerTest(unittest.TestCase):
    def setUp(self):
        self.state={'revision':0,'containers':[],'lab_records':[]}
        self.form={'type':'animal','variant':'study','record_date':DAY,'status':'running','title':'Identity fixture',
                   'tables':{'animals':[{'row_id':'stable-a','animal_id':'A','genotype':'legacy-text'},
                                        {'row_id':'stable-b','animal_id':'B'}]}}
        self.study_id=self.ledger(self.form)['record_id']
        self.key=self.study_id+'|stable-a'
        strain=self.cmd('colony_strain_save',name='Demo',loci=[{'name':'R','alleles':['WT','+','-']},
                                                                {'name':'S','alleles':['+','-']}])
        self.lid=strain['locus_ids'][0]
        self.cmd('colony_profile_save',key=self.key,strain_id=strain['strain_id'])
        self.cmd('colony_call',key=self.key,locus_id=self.lid,alleles=['WT'],status='confirmed',
                 date=DAY,evidence={'note':'Synthetic confirmation'})
        cage=next(c for c in room_view(self.state,DAY)['cages'] if c['study_id']==self.study_id)
        self.cmd('colony_pcr_start',keys=[self.key],cage_id=cage['id'])

    def ledger(self, form):
        return apply_lab_record(self.state,form,lambda _:None)

    def cmd(self,op,**payload):
        return apply_room_command(self.state,{'op':op,**payload},DAY)

    def edit(self):
        study=next(r for r in self.state['lab_records'] if r['id']==self.study_id)
        return {**self.form,'id':self.study_id,'tables':deepcopy(study['tables'])}

    def test_deletion_blank_and_row_substitution_rejected_but_label_correction_works(self):
        for change in ('delete','blank','replace'):
            with self.subTest(change=change):
                record=self.edit(); roster=record['tables']['animals']
                if change=='delete':roster.pop(0)
                if change=='blank':
                    record['status']='draft'
                    roster[0]['animal_id']=''
                if change=='replace':roster[0]['row_id']='other-id'
                before=deepcopy(self.state)
                with self.assertRaisesRegex(ValueError,'繁育|鉴定'):
                    self.ledger(record)
                self.assertEqual(self.state,before)
        record=self.edit();record['tables']['animals'][0]['animal_id']='A-remarked'
        self.ledger(record)
        profile=room_view(self.state,DAY)['colony']['animals'][self.key]
        self.assertEqual((profile['animal_id'],profile['genotype_label']),('A-remarked','R WT'))

    def test_raw_genotype_cannot_diverge_from_structured_confirmation(self):
        record=self.edit()
        record['tables']['animals'][0]['genotype']='unverified'
        with self.assertRaisesRegex(ValueError,'基因型|分型'):
            self.ledger(record)
        record=self.edit()
        record['tables']['animals'][1]['genotype']='independent legacy text'
        record['tables']['animals'][0].pop('genotype')  # older clients omit the room column
        self.ledger(record)
        animals=next(r for r in self.state['lab_records'] if r['id']==self.study_id)['tables']['animals']
        self.assertEqual([r['genotype'] for r in animals],['R WT','independent legacy text'])

    def test_merge_cannot_hide_a_tracked_animal(self):
        try:
            from record_consolidation import merge_record
        except ModuleNotFoundError:
            self.skipTest('record_consolidation is not enabled in this build')
        editing=self.edit()
        editing['status']='draft'
        self.ledger(editing)
        draft={**self.form,'title':'Independent draft','status':'draft','tables':{}}
        primary=self.ledger(draft)['record_id']
        other=next(r for r in self.state['lab_records'] if r['id']==self.study_id)
        payload={'id':primary,'version':1,'from_id':other['id'],'from_version':other['version'],'title':'Combined'}
        before=deepcopy(self.state)
        with self.assertRaisesRegex(ValueError,'繁育|鉴定'):
            merge_record(self.state,payload,DAY+'T19:30:00+08:00')
        self.assertEqual(self.state,before)

    def test_stock_identity_stays_protected_after_enrollment_and_closure(self):
        stock=self.cmd('cage_save',code='Stock-X',species='小鼠',strain='Demo')['cage_id']
        target=self.cmd('cage_save',code='Study-X',species='小鼠',strain='Demo',
                        study_id=self.study_id,stage='followup')['cage_id']
        key=self.cmd('animal_save',cage_id=stock,animal_id='Stock-P1')['key']
        line=room_view(self.state,DAY)['colony']['strains'][0]
        self.cmd('colony_profile_save',key=key,strain_id=line['id'])
        self.cmd('move',keys=[key],to_cage_id=target,date=DAY)
        editing=self.edit()
        editing['status']='completed'
        self.ledger(editing)
        before=deepcopy(self.state)
        editing=self.edit()
        editing['tables']['animals']=[a for a in editing['tables']['animals'] if a['animal_id']!='Stock-P1']
        with self.assertRaisesRegex(ValueError,'繁育|鉴定'):
            self.ledger(editing)
        self.assertEqual(self.state,before)
        profile=room_view(self.state,DAY)['colony']['animals'][key]
        self.assertEqual(profile['study_id'],self.study_id)
