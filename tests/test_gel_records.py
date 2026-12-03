"""Synthetic PCR and Western blot records exercise the ordinary lab-save path."""
import sys as _sys
from pathlib import Path as _Path
_APP_DIR = str(_Path(__file__).resolve().parents[1] / 'app')
if _APP_DIR not in _sys.path:
    _sys.path.insert(0, _APP_DIR)

from copy import deepcopy
from datetime import datetime
import unittest

from lab_records import apply_lab_record
from platform_config import TZ


NOW = datetime(2026, 12, 1, 10, tzinfo=TZ)


def slot(number, role='sample', **fields):
    return {'id': f'physical-{number}', 'row': 1, 'column': number, 'role': role, **fields}


def board(*lanes, columns=8, rows=1, gel_id='first', name='示例胶'):
    return {'version': 1, 'gels': [{'id': gel_id, 'name': name, 'rows': rows, 'columns': columns,
                                    'lanes': list(lanes), 'images': []}]}


class GelRecordsTests(unittest.TestCase):
    def setUp(self):
        self.state = {'revision': 1, 'containers': [], 'lab_records': []}

    def save(self, old=None, *, stage=('pcr', 'pcr'), origin=None, **changes):
        p = {'title': '合成验收', 'record_date': '2026-11-15', 'type': stage[0], 'variant': stage[1]}
        if old:
            p.update({k: deepcopy(old[k]) for k in ('id', 'title', 'status', 'type', 'variant', 'data', 'tables', 'files')})
            p['record_refs'] = [r['id'] for r in old['record_refs']]
        p.update(changes)
        kw = {'colony_origin': origin} if origin is not None else {}
        result = apply_lab_record(self.state, p, lambda _: None, saved_at=NOW, **kw)
        return next(r for r in self.state['lab_records'] if r['id'] == result['record_id'])

    def reject(self, old=None, **changes):
        before = deepcopy(self.state)
        with self.assertRaises(ValueError):
            self.save(old, **changes)
        self.assertEqual(self.state, before)

    @staticmethod
    def lanes(saved):
        return saved.get('gel_workbench', {}).get('gels', [{}])[0].get('lanes', [])

    def test_physical_double_comb_preserves_blanks_markers_and_native_ids(self):
        wb = board(slot(1, 'marker'), slot(2, 'blank'), slot(3, sample='A', row_id='native-a'),
                   slot(4, 'positive'), slot(5, 'negative'), slot(6, 'loading_buffer'), rows=2)
        record = self.save(gel_workbench=wb)
        self.assertEqual(len(self.lanes(record)), 16)
        rows = record['tables']['samples']
        self.assertEqual([(x['sample'], x['position']) for x in rows], [('A', 'A3'), ('+Ctrl', 'A4'), ('NTC', 'A5')])
        self.assertEqual(rows[0]['row_id'], 'native-a')
        repeated = self.save(record, notes='补记')
        self.assertEqual(record['gel_workbench'], repeated['gel_workbench'])
        self.assertEqual(record['tables'], repeated['tables'])

    def test_existing_records_are_opt_in_and_arbitrary_positions_survive_import(self):
        old = self.save(tables={'samples': [{'row_id': 'q', 'sample': '甲', 'position': '手写 L-03', 'band': '观察'}]})
        self.assertNotIn('gel_workbench', old)
        plain = self.save(old, title='更名')
        self.assertNotIn('gel_workbench', plain)
        upgraded = self.save(plain, gel_workbench=board(slot(3, row_id='q')))
        lanes = self.lanes(upgraded)
        self.assertTrue(lanes)
        self.assertEqual(lanes[2]['sample'], '甲')
        self.assertEqual(upgraded['tables']['samples'], old['tables']['samples'])

    def test_ordinary_edit_add_delete_and_omitted_tables_use_same_row_mapping(self):
        rec = self.save(gel_workbench=board(slot(1, 'marker'), slot(2, sample='A', row_id='native'), columns=2))
        native = {'samples': [{'row_id': 'native', 'sample': 'renamed', 'notes': '注', 'position': 'hand'},
                              {'row_id': 'later', 'sample': 'B', 'band': '观察'}]}
        rec = self.save(rec, tables=native)
        gels = rec.get('gel_workbench', {}).get('gels', [])
        self.assertEqual(len(gels), 2)
        self.assertEqual((gels[0]['lanes'][1]['sample'], gels[1]['lanes'][0]['row_id']), ('renamed', 'later'))
        self.assertEqual(gels[0]['lanes'][1]['notes'], '注')
        p = {k: rec[k] for k in ('id','type','variant','record_date','status','title')}
        apply_lab_record(self.state, p, lambda _: None, saved_at=NOW)
        latest = self.state['lab_records'][-1]
        self.assertEqual(latest['tables'], rec['tables'])
        deleted = self.save(latest, tables={'samples':[rec['tables']['samples'][1]]})
        self.assertEqual(self.lanes(deleted)[1]['role'], 'unused')
        self.assertEqual(self.lanes(deleted)[1]['id'], 'physical-2')
        self.assertEqual(len(deleted['tables']['samples']), 1)

    def test_same_field_mismatch_fails_atomically_and_grid_changes_native_fields(self):
        rec = self.save(stage=('western','blot'), gel_workbench=board(slot(1, sample='甲', row_id='a')))
        self.assertTrue(self.lanes(rec))
        layout = deepcopy(rec['gel_workbench'])
        layout['gels'][0]['lanes'][0].update(sample='乙', group='组', loading_amount='1.25', unit='U')
        altered = deepcopy(rec['tables'])
        altered['lanes'][0]['sample'] = '丙'
        self.reject(rec, tables=altered, gel_workbench=layout)
        saved = self.save(rec, gel_workbench=layout)
        self.assertEqual([saved['tables']['lanes'][0][k] for k in ('sample','group','loading_amount','unit')], ['乙','组','1.25','U'])
        self.assertEqual(saved['tables']['results'], [])
        layout['gels'][0]['lanes'][0]['loading_amount'] = 'invalid'
        self.reject(saved, gel_workbench=layout)

    def test_wb_results_follow_row_identity_and_native_reassignment(self):
        tables = {'lanes': [{'row_id':'a','sample':'A'}, {'row_id':'b','sample':'B'}],
                  'results': [{'row_id':'band1','sample':'A','target':'甲','signal':'2'},
                              {'row_id':'band2','sample':'A','target':'乙','band':'标注'}]}
        rec = self.save(stage=('western','blot'), tables=tables, gel_workbench=board(slot(1, 'marker')))
        self.assertTrue(self.lanes(rec))
        self.assertEqual(self.lanes(rec)[1]['result_row_ids'], ['band1','band2'])
        rows = deepcopy(rec['tables'])
        rows['lanes'][0]['sample'] = 'A2'
        updated = self.save(rec, tables=rows)
        self.assertEqual([r['sample'] for r in updated['tables']['results']], ['A2','A2'])
        rows = deepcopy(updated['tables'])
        rows['results'][0]['sample'] = 'B'
        moved = self.save(updated, tables=rows)
        self.assertEqual(self.lanes(moved)[1]['result_row_ids'], ['band2'])
        self.assertEqual(self.lanes(moved)[2]['result_row_ids'], ['band1'])
        rows['results'].pop(0)
        trimmed = self.save(moved, tables=rows)
        self.assertEqual(self.lanes(trimmed)[2]['result_row_ids'], [])
        self.assertEqual(trimmed['tables']['results'][0]['band'], '标注')

    def test_unlinked_result_stays_unlinked_after_unrelated_old_client_saves(self):
        rec = self.save(stage=('western','blot'), tables={'results':[{'row_id':'q','sample':'A','signal':'1'}]},
                        gel_workbench=board(slot(1, sample='A', row_id='row-a')))
        layout = deepcopy(rec['gel_workbench'])
        self.assertEqual(self.lanes(rec)[0]['result_row_ids'], ['q'])
        layout['gels'][0]['lanes'][0]['result_row_ids'] = []
        detached = self.save(rec, gel_workbench=layout)
        self.assertEqual(self.lanes(detached)[0]['result_row_ids'], [])
        unrelated = self.save(detached,title='仅改标题')
        self.assertEqual(self.lanes(unrelated)[0]['result_row_ids'], [])
        self.assertEqual(unrelated['tables']['results'][0]['signal'], '1')

    def test_source_capture_requires_selected_frozen_version_and_stable_row_id(self):
        source = self.save(stage=('western','bca'), tables={'samples':[{'row_id':'B1','sample':'试样','protein_concentration':'2','unit':'U'}]})
        binding = {'record_id':source['id'],'version':1,'table':'samples','row_id':'B1'}
        layout = board(slot(1, row_id='L1', upstream=binding))
        self.reject(stage=('western','blot'), gel_workbench=layout)
        rec = self.save(stage=('western','blot'), gel_workbench=layout, record_refs=[source['id']])
        self.assertEqual(self.lanes(rec)[0]['upstream']['row_id'], 'B1')
        self.assertEqual(rec['tables']['lanes'][0]['sample'], '试样')
        self.assertEqual(rec['tables']['lanes'][0]['sample_ref'], '试样')
        self.save(source, tables={'samples':[{'row_id':'B1','sample':'新名'}]})
        still = self.save(rec, notes='同一记录')
        self.assertEqual(still['gel_workbench'], rec['gel_workbench'])
        self.reject(still, refresh_refs=True)
        bad = deepcopy(still['gel_workbench'])
        bad['gels'][0]['lanes'][0]['upstream']['row_id'] = 'missing'
        self.reject(still, gel_workbench=bad)

    def test_legacy_bca_reference_edit_resolves_selected_version_or_reports_ambiguity(self):
        source = self.save(stage=('western','bca'), tables={'samples':[
            {'row_id':'a','sample':'A'}, {'row_id':'b','sample':'B'}, {'row_id':'c','sample':'overlap'},
            {'row_id':'d','sample':'overlap'}]})
        binding = {'record_id':source['id'],'version':source['version'],'table':'samples','row_id':'a'}
        rec = self.save(stage=('western','blot'),record_refs=[source['id']],
                        gel_workbench=board(slot(1, sample='alias', row_id='w', upstream=binding)))
        rows = deepcopy(rec['tables'])
        rows['lanes'][0]['sample_ref'] = 'B'
        changed = self.save(rec,tables=rows)
        self.assertEqual(self.lanes(changed)[0]['upstream']['row_id'],'b')
        self.assertEqual(changed['tables']['lanes'][0]['sample'], 'alias')
        rows['lanes'][0]['sample_ref'] = 'overlap'
        self.reject(changed,tables=rows)
        rows['lanes'][0]['sample_ref'] = ''
        detached = self.save(changed,tables=rows)
        self.assertNotIn('upstream',self.lanes(detached)[0])
        self.assertEqual(detached['tables']['lanes'][0]['sample_ref'], '')

    def test_unsupported_stage_duplicate_locations_and_dangling_result_rejected(self):
        self.reject(stage=('pcr','qpcr'), gel_workbench=board())
        self.reject(gel_workbench=board(slot(1), slot(1, id='other')))
        self.reject(gel_workbench=board(slot(1, row_id='r', sample='A'), slot(2, row_id='r', sample='A')))
        self.reject(gel_workbench=board(slot(1, sample='x', result_row_ids=['ghost'])), stage=('western','blot'))
        self.reject(gel_workbench=board(columns=0))
        self.reject(gel_workbench=board(slot(1, upstream=['bad'])))

    def test_ordinary_pcr_cannot_forge_colony_or_preserved_receipts(self):
        self.reject(colony_pcr={'animals':[]})
        self.reject(colony_pcr_receipts=[{'fake':True}])
        self.reject(gel_workbench=board(slot(1, sample='Fake', animal_key='ANIM|1')))
        self.reject(gel_workbench=board(slot(1, sample='Fake', locus_calls={'L':'WT'})))

    def test_native_unassigned_positions_prefer_free_physical_labels_across_comb_rows(self):
        legacy = {'samples': [{'row_id':'r4','sample':'old','position':'B4'}, {'row_id':'r3','sample':'A','position':'3'}]}
        saved = self.save(tables=legacy, gel_workbench=board(slot(1, 'marker'), columns=5, rows=2))
        self.assertEqual([(l['row'],l['column'],l['row_id']) for l in self.lanes(saved) if l['row_id']],
                         [(1,3,'r3'), (2,4,'r4')])

    def test_new_native_row_never_falls_back_from_a_claimed_physical_position(self):
        from gel_image_model import current_gel_images, default_alignment, image_signature
        for stage,table,position in [(('western','blot'),'lanes','lane'), (('pcr','pcr'),'samples','position')]:
            with self.subTest(stage=stage):
                rec = self.save(stage=stage,gel_workbench=board(slot(1,'marker'),slot(2,sample='A',row_id='a'),columns=4))
                layout = deepcopy(rec['gel_workbench'])
                gel = layout['gels'][0]
                image = {'id':'original','original_id':'a'*64,'annotated_id':'b'*64,'alignment':default_alignment(gel)}
                image['signature'] = image_signature(gel,image)
                gel['images'] = [image]
                rec = self.save(rec,gel_workbench=layout)
                original = deepcopy(rec)
                tables = deepcopy(rec['tables'])
                tables[table].append({'sample':'B','row_id':'b',position:'2'})
                self.reject(rec,tables=tables)
                layout = deepcopy(rec['gel_workbench'])
                layout['gels'][0]['lanes'][2].update(role='sample',sample='B',row_id='b')
                self.reject(rec,tables=tables,gel_workbench=layout)
                self.assertEqual(rec,original)
                self.assertEqual(len(current_gel_images(rec['gel_workbench']['gels'][0],'physical-2')),1)
                tables[table][-1][position]='3'
                saved=self.save(rec,tables=tables)
                self.assertEqual(self.lanes(saved)[2]['row_id'],'b')
                self.assertEqual(saved['tables'][table][-1][position],'3')
                self.assertEqual(current_gel_images(saved['gel_workbench']['gels'][0]),[])

    def test_new_native_position_needs_one_free_match_across_gels_or_explicit_binding(self):
        for stage,table,position in [(('western','blot'),'lanes','lane'), (('pcr','pcr'),'samples','position')]:
            with self.subTest(stage=stage):
                g = board(slot(2,sample='A',row_id='a'),columns=4)
                g['gels'] += board(columns=4,gel_id='second')['gels']
                rec=self.save(stage=stage,gel_workbench=g)
                rows=deepcopy(rec['tables'])
                rows[table].append({'row_id':'b','sample':'B',position:'2'})
                matched=self.save(rec,tables=rows)
                self.assertEqual(matched['gel_workbench']['gels'][1]['lanes'][1]['row_id'],'b')
                rows[table].append({'row_id':'c','sample':'C',position:'4'})
                self.reject(matched,tables=rows)
                chosen=deepcopy(matched['gel_workbench'])
                chosen['gels'][1]['lanes'][3].update(role='sample',sample='C',row_id='c')
                saved=self.save(matched,tables=rows,gel_workbench=chosen)
                self.assertEqual(saved['gel_workbench']['gels'][1]['lanes'][3]['row_id'],'c')
                rows[table][-1][position]='手写 T/4'
                manual=self.save(saved,tables=rows)
                self.assertEqual(manual['tables'][table][-1][position],'手写 T/4')
                self.assertEqual(manual['gel_workbench']['gels'][1]['lanes'][3]['row_id'],'c')

    def test_batch_import_reserves_requested_positions_before_auto_filling(self):
        rec = self.save(gel_workbench=board(columns=2))
        rows={'samples':[{'row_id':'unplaced','sample':'A'}, {'row_id':'explicit','sample':'B','position':'1'}]}
        filled=self.save(rec,tables=rows)
        self.assertEqual([l['row_id'] for l in self.lanes(filled)],['explicit','unplaced'])
        taken=deepcopy(filled['tables'])
        taken['samples'].append({'sample':'C','row_id':'c','position':'1'})
        self.reject(filled,tables=taken)
        taken['samples'][-1]['position']='99'
        self.reject(filled,tables=taken)

    def test_native_reorder_and_location_edits_move_whole_rows_without_changing_prior(self):
        rec = self.save(gel_workbench=board(slot(1,'marker'),slot(2,sample='A',row_id='a'),
            slot(3,sample='B',row_id='b'),rows=2,columns=4))
        original = deepcopy(rec)
        raw = deepcopy(rec['tables'])
        raw['samples'].reverse()
        reordered = self.save(rec,tables=raw)
        self.assertEqual([(l['id'],l['row_id']) for l in self.lanes(reordered) if l['row_id']],
                         [('physical-2','a'),('physical-3','b')])
        # Both sides of the swap are submitted in one ordinary table save.
        raw['samples'][0].update(position='A2', band='B观察')
        raw['samples'][1].update(position='A3', band='A观察')
        swapped = self.save(reordered,tables=raw)
        self.assertEqual([(l['id'],l['row_id']) for l in self.lanes(swapped) if l['row_id']],
                         [('physical-2','b'),('physical-3','a')])
        self.assertEqual([(r['row_id'],r['band']) for r in swapped['tables']['samples']], [('b','B观察'),('a','A观察')])
        raw['samples'][1]['position'] = 'A1'
        self.reject(swapped,tables=raw)
        raw['samples'][1]['position'] = 'B 4'
        moved = self.save(swapped,tables=raw)
        self.assertEqual(self.lanes(moved)[7]['row_id'], 'a')
        raw['samples'][1]['position'] = ''
        cleared = self.save(moved,tables=raw)
        self.assertEqual(self.lanes(cleared)[7]['row_id'], 'a')
        self.assertEqual(cleared['tables']['samples'][1]['position'], '')
        self.assertEqual(self.save(cleared,notes='补注')['tables']['samples'][1]['position'], '')
        self.assertEqual(rec,original)

    def test_conflict_between_two_physical_destinations_is_atomic(self):
        rec = self.save(stage=('western','blot'),gel_workbench=board(slot(1,sample='A',row_id='a')))
        g = deepcopy(rec['gel_workbench'])
        slots = g['gels'][0]['lanes']
        slots[0].update(role='unused', sample='',row_id='')
        slots[1].update(role='sample',sample='A',row_id='a')
        raw = deepcopy(rec['tables'])
        raw['lanes'][0]['lane'] = '3'
        self.reject(rec,gel_workbench=g,tables=raw)

    def test_assigned_image_persists_on_old_client_save_and_rejects_stale_annotation(self):
        from gel_image_model import current_gel_images, default_alignment, image_signature
        rec = self.save(gel_workbench=board(slot(2, sample='old name', row_id='r')))
        layout = deepcopy(rec['gel_workbench'])
        gel = layout['gels'][0]
        alignment = default_alignment(gel)
        alignment['rows'][0].update(mode='subset', selected=[2,5])
        image = {'id':'img','original_id':'a'*64,'annotated_id':'b'*64,'filename':'合成.png',
                 'alignment':alignment}
        image['signature'] = image_signature(gel, image)
        gel['images'].append(image)
        photographed = self.save(rec, gel_workbench=layout)
        kept = self.save(photographed, notes='只补备注', files=[{'label':'文档索引','path':'本地索引名改了'}])
        self.assertTrue(current_gel_images(kept['gel_workbench']['gels'][0], 'physical-2'))
        layout = deepcopy(kept['gel_workbench'])
        del layout['gels'][0]['images']
        rows = deepcopy(kept['tables'])
        rows['samples'][0]['sample'] = '更新样本名'
        updated = self.save(kept, gel_workbench=layout, tables=rows)
        new_gel = updated['gel_workbench']['gels'][0]
        self.assertEqual(new_gel['images'], kept['gel_workbench']['gels'][0]['images'])
        self.assertEqual(current_gel_images(new_gel, 'physical-2'), [])
        self.assertTrue(current_gel_images(photographed['gel_workbench']['gels'][0], 'physical-2'))
        self.reject(updated, gel_workbench=board(gel_id='replacement'))

    def test_visual_swap_preserves_native_ids_measurements_and_source_despite_equal_names(self):
        native = {'samples': [{'row_id':'r1','sample':'repeat','band':'first','position':'1'},
                              {'row_id':'r2','sample':'repeat','band':'second','position':'2'}]}
        rec = self.save(tables=native, gel_workbench=board(slot(1, row_id='r1'), slot(2, row_id='r2')))
        layout = deepcopy(rec['gel_workbench'])
        a, b = layout['gels'][0]['lanes'][:2]
        a['row_id'], b['row_id'] = b['row_id'], a['row_id']
        saved = self.save(rec, gel_workbench=layout)
        self.assertEqual([(l['id'], l['row_id']) for l in self.lanes(saved)[:2]], [('physical-1','r2'),('physical-2','r1')])
        self.assertEqual({r['row_id']:(r['band'],r['position']) for r in saved['tables']['samples']},
                         {'r1':('first','2'), 'r2':('second','1')})
        self.reject(saved, tables={'samples':saved['tables']['samples'][1:]})
        self.reject(saved, gel_workbench=board(slot(1, id='relabeled-physical'), slot(2, row_id='r1')))

    def test_animal_sources_can_be_chosen_from_stock_and_enrolled_and_freeze_on_save(self):
        study = self.save(stage=('animal','study'), tables={'animals':[{'animal_id':'M','row_id':'study-row','ear_code':'A2'}]})
        stock = {'animal_id':'S','row_id':'stock-row','ear_code':'S1','cage_id':'cage-a'}
        self.state['animal_room'] = {'cages':{'cage-a':{'code':'A'}},'stock':{'stock-key':stock}}
        source = {'record_id':study['id'],'version':1,'table':'animals','row_id':'study-row'}
        saved = self.save(record_refs=[study['id']],gel_workbench=board(
            slot(1, animal_source={'key':'stock-key'}), slot(2, upstream=source)))
        a, b = self.lanes(saved)[:2]
        self.assertEqual((a['sample'], a['animal_source']['ear_code'], a['animal_source']['cage_id']), ('S1','S1','cage-a'))
        self.assertEqual((b['sample'], b['upstream']), ('M',source))
        stock['ear_code']='S2'
        stable = self.save(saved, title='保留来源捕获版本')
        self.assertEqual(self.lanes(stable)[0]['animal_source'], a['animal_source'])
        forged = deepcopy(stable['gel_workbench'])
        forged['gels'][0]['lanes'][0]['animal_source']['ear_code']='forged'
        self.reject(stable, gel_workbench=forged)
        forged['gels'][0]['lanes'][0]['animal_source']=None
        detached = self.save(stable, gel_workbench=forged)
        self.assertNotIn('animal_source', self.lanes(detached)[0])
        self.reject(stable, gel_workbench=board(slot(1, animal_source={'key':'missing'})))

    def test_two_explicit_individual_sources_must_refer_to_the_same_animal(self):
        study = self.save(stage=('animal','study'), tables={'animals':[
            {'animal_id':'A','row_id':'rA'}, {'animal_id':'B','row_id':'rB'}]})
        origin = {'animals':[{'key':study['id']+'|rA','animal_id':'A','ear_code':'E'}],'locus_ids':['loc']}
        binding = {'record_id':study['id'],'version':study['version'],'table':'animals','row_id':'rB'}
        layout = board(slot(1, row_id='stable',sample='A',animal_key=study['id']+'|rA',upstream=binding))
        self.reject(origin=origin, record_refs=[study['id']],gel_workbench=layout)
        layout['gels'][0]['lanes'][0].pop('animal_key')
        layout['gels'][0]['lanes'][0]['animal_source']={'key':study['id']+'|rA'}
        self.reject(record_refs=[study['id']],gel_workbench=layout)

    def test_extraction_animal_provenance_uses_frozen_study_roster_and_enrollment_alias(self):
        study = self.save(stage=('animal','study'),tables={
            'animals':[{'animal_id':'A','row_id':'a'}, {'animal_id':'B','row_id':'b'}],
            'specimens':[{'sample_id':'tube-A','animal_id':'A','row_id':'spec-a'},
                         {'sample_id':'tube-B','animal_id':'B','row_id':'spec-b'}]})
        animal_ref = 'ANIMAL|'+study['id']+'|'
        self.state['animal_room']={'enrolled_keys':{study['id']+'|a':'stable-stock-A'}}
        ext=self.save(stage=('pcr','extraction'),record_refs=[study['id']],tables={'samples':[
            {'sample':'same','row_id':'rna-a','source':animal_ref+'spec-a'},
            {'sample':'same','row_id':'rna-b','source':animal_ref+'spec-b'}]})
        # A live ledger correction must not replace the extraction's captured study version.
        changed=deepcopy(study['tables'])
        changed['specimens'][0]['animal_id']='B'
        changed['specimens'][1]['animal_id']='A'
        self.save(study,tables=changed)
        # Also cover prefeature extraction records whose own ref still contains the correct frozen roster.
        ext.pop('gel_animal_origins',None)
        source={'record_id':ext['id'],'version':1,'table':'samples','row_id':'rna-b'}
        orig={'animals':[{'key':'stable-stock-A','animal_id':'A','ear_code':'E'}],'locus_ids':['L']}
        wb=board(slot(1,sample='alias',row_id='n',animal_key='stable-stock-A',upstream=source))
        self.reject(origin=orig,gel_workbench=wb,record_refs=[ext['id']])
        source['row_id']='rna-a'
        accepted=self.save(origin=orig,gel_workbench=wb,record_refs=[ext['id']])
        self.assertEqual(self.lanes(accepted)[0]['upstream'],source)
        proof=accepted['record_refs'][0]['snapshot']['gel_animal_origins']['rna-a']
        self.assertEqual(proof,{'study_id':study['id'],'study_version':1,'specimen_row_id':'spec-a','animal_row_id':'a'})
        wb=board(slot(1,sample='free',row_id='n',animal_source={'key':'stable-stock-A'},upstream={**source,'row_id':'rna-b'}))
        self.reject(record_refs=[ext['id']],gel_workbench=wb)

    def test_unverifiable_old_extraction_snapshot_cannot_bind_an_animal(self):
        study=self.save(stage=('animal','study'),tables={'animals':[{'animal_id':'A','row_id':'a'}],
                        'specimens':[{'animal_id':'A','sample_id':'X','row_id':'sp'}]})
        ref='ANIMAL|'+study['id']+'|sp'
        ext=self.save(stage=('pcr','extraction'),record_refs=[study['id']],tables={'samples':[{'sample':'x','row_id':'e','source':ref}]})
        pcr=self.save(record_refs=[ext['id']])
        pcr['record_refs'][0]['snapshot'].pop('gel_animal_origins',None)
        self.save(ext,notes='上游已到另一版本')
        layout=board(slot(1,sample='A',animal_source={'key':study['id']+'|a'},
                          upstream={'record_id':ext['id'],'version':1,'table':'samples','row_id':'e'}))
        self.reject(pcr,gel_workbench=layout)

    def test_ambiguous_captured_specimen_cannot_authorize_animal_binding(self):
        study=self.save(stage=('animal','study'),tables={'animals':[{'animal_id':'A','row_id':'a'}, {'animal_id':'B','row_id':'b'}],
                        'specimens':[{'animal_id':'A','sample_id':'X','row_id':'sp'}]})
        ext=self.save(stage=('pcr','extraction'),record_refs=[study['id']],tables={'samples':[{
            'sample':'手写别名','row_id':'e','source':'ANIMAL|'+study['id']+'|sp'}]})
        ext.pop('gel_animal_origins',None)
        from record_evidence import reference_rows
        broken=reference_rows(ext['record_refs'][0]['snapshot'], 'specimens')
        broken.append(dict(broken[0],animal_id='B'))
        layout=board(slot(1,sample='A',animal_source={'key':study['id']+'|a'},
                          upstream={'record_id':ext['id'],'version':1,'table':'samples','row_id':'e'}))
        self.reject(gel_workbench=layout,record_refs=[ext['id']])

    def test_unrelated_save_keeps_old_extraction_reference_snapshot_unchanged(self):
        study=self.save(stage=('animal','study'),tables={'animals':[{'animal_id':'A','row_id':'a'}],
                        'specimens':[{'animal_id':'A','sample_id':'sp','row_id':'s'}]})
        ext=self.save(stage=('pcr','extraction'),record_refs=[study['id']],tables={'samples':[
            {'row_id':'e','sample':'X','source':'ANIMAL|'+study['id']+'|s'}]})
        generic=self.save(stage=('flow','assay'),record_refs=[ext['id']])
        generic['record_refs'][0]['snapshot'].pop('gel_animal_origins')
        ref=deepcopy(generic['record_refs'][0])
        changed=self.save(generic,title='普通记录补注')
        self.assertEqual(changed['record_refs'],[ref])

    def test_newly_selected_room_source_conflict_detects_changed_animal(self):
        from lab_records import diagnose_record_conflict
        self.state['animal_room'] = {'cages':{'cage-a':{'code':'A'}}, 'stock':{'animal':{
            'row_id':'s','animal_id':'鼠','ear_code':'202','cage_id':'cage-a'}}}
        old_state = deepcopy(self.state)
        self.state['revision'] = 2
        self.state['animal_room']['stock']['animal']['ear_code'] = '203'
        p = {'type':'pcr','variant':'pcr','gel_workbench':board(slot(1, animal_source={'key':'animal'}))}
        history = iter([('old',old_state),('new',self.state)])
        result = diagnose_record_conflict(self.state,p,1,1,history,lambda _:None)
        self.assertEqual(result['level'], 'dependency_changed')
        self.assertEqual(result['changed_dependencies'][0]['after']['耳号'], '203')

    def test_native_animal_specimen_can_change_or_detach_through_either_editor(self):
        study = self.save(stage=('animal','study'), tables={'animals':[{'animal_id':'M','row_id':'r'}],
            'specimens':[{'row_id':'s1','animal_id':'M','sample_id':'tube1'}, {'row_id':'s2','animal_id':'M','sample_id':'tube2'}]})
        prefix = 'ANIMAL|' + study['id'] + '|'
        rec = self.save(record_refs=[study['id']],tables={'samples':[{'row_id':'n','source':prefix+'s1','sample':'alias'}]},
                        gel_workbench=board(slot(1,row_id='n')))
        self.assertEqual(self.lanes(rec)[0]['upstream']['row_id'],'s1')
        updated = deepcopy(rec['tables'])
        updated['samples'][0]['source'] = prefix+'s2'
        switched = self.save(rec,tables=updated)
        self.assertEqual(self.lanes(switched)[0]['upstream']['row_id'],'s2')
        g=deepcopy(switched['gel_workbench'])
        g['gels'][0]['lanes'][0]['upstream']=None
        detached = self.save(switched,gel_workbench=g)
        self.assertNotIn('upstream', self.lanes(detached)[0])
        self.assertEqual(detached['tables']['samples'][0]['source'], '')

    def test_controlled_genotyping_binding_moves_with_native_row_and_needs_no_invented_call(self):
        import gel_records
        animals = [{'key':f'stock-{i}','animal_id':f'A{i}','ear_code':f'E{i}'} for i in range(25)]
        animals[0]['ear_code'] = animals[1]['ear_code'] = 'L1'
        origin = {'cage_id':'C','strain_id':'S','locus_ids':['l1','l2'],'animals':animals}
        layout = gel_records.make_genotyping_layout(animals, origin['locus_ids'])
        self.assertGreater(len(layout['gels']), 1)
        for g in layout['gels']:
            self.assertTrue({'marker','positive','negative'} <= {l['role'] for l in g['lanes']})
        rec = self.save(origin=origin, gel_workbench=layout)
        assigned = [s for g in rec['gel_workbench']['gels'] for s in g['lanes'] if s.get('animal_key')]
        self.assertEqual([s['animal_key'] for s in assigned], [a['key'] for a in animals])
        self.assertEqual([s['sample'] for s in assigned[:2]], ['A0 · L1', 'A1 · L1'])
        self.assertEqual([s.get('animal_label') for s in assigned[:2]], ['A0 · L1', 'A1 · L1'])
        self.assertIn('A1 · L1', [r['sample'] for r in rec['tables']['samples']])
        self.assertTrue(all(not any(s.get('locus_calls', {}).values()) for s in assigned))
        rec['colony_pcr_receipts'] = [{'accepted_version':1}]
        layout = deepcopy(rec['gel_workbench'])
        slots = layout['gels'][0]['lanes']
        assigned = [s for s in slots if s.get('animal_key')]
        assigned[0]['locus_calls'] = {'l1':'WT'}
        assigned[0]['sample'] = '人工样本别名'
        selected = self.save(rec, gel_workbench=layout)
        first_selected=next(s for s in self.lanes(selected) if s.get('animal_key')=='stock-0')
        self.assertEqual((first_selected['sample'],first_selected['animal_label']),('人工样本别名','A0 · L1'))
        false_label=deepcopy(selected['gel_workbench'])
        next(s for s in false_label['gels'][0]['lanes'] if s.get('animal_key')=='stock-0')['animal_label']='伪造个体'
        self.reject(selected,gel_workbench=false_label)
        self.assertEqual(selected['colony_pcr_receipts'], [{'accepted_version':1}])
        self.reject(selected, colony_pcr_receipts=[])
        changed = deepcopy(layout)
        first, second = [s for s in changed['gels'][0]['lanes'] if s.get('animal_key')][:2]
        first['animal_key'], second['animal_key'] = second['animal_key'], first['animal_key']
        self.reject(selected, gel_workbench=changed)
        first.update(id='physical-tamper')
        self.reject(selected, gel_workbench=changed)
        self.assertEqual(selected['colony_pcr'], origin)


if __name__ == '__main__':
    unittest.main()
