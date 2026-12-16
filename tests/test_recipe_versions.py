import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

import unittest
from copy import deepcopy

from medium import merge_medium
from recipe_versions import apply, preview
from record_evidence import compact_record_sources, direct_cell_sources


NOW = '2026-01-15T12:00:00+08:00'


def medium(**parts):
    return merge_medium(None, {'base': 'Fixture medium', **parts})


class RecipeVersionTests(unittest.TestCase):
    def setUp(self):
        self.original = medium(fbs='5')
        self.changed = medium(fbs='10')
        self.state = {'revision': 3, 'containers': [
            {'id': 'C1', 'name': 'Fixture plate', 'status': 'active', 'medium_defaults': deepcopy(self.original),
             'wells': {'A1': {'cell': 'Fixture', 'medium': deepcopy(self.original)},
                       'A2': {'cell': 'Fixture', 'medium': medium(fbs='5', ps='yes')},
                       'A3': {'cell': 'Fixture', 'medium': deepcopy(self.original), 'member_status': 'archived'}}},
            {'id': 'C2', 'name': 'Other vessel', 'status': 'active', 'wells': {'A1': {'cell': 'Fixture'}}},
        ]}

    def call(self, action, **payload):
        return apply(self.state, action, payload, NOW)

    def create(self):
        result = self.call('recipe_create', name='Fixture recipe', medium=self.original)
        return result['recipe_id']

    def plan(self, scopes):
        return {'revision': self.state['revision'], 'before': self.original, 'after': self.changed,
                'reason': 'Fixture source transcription', 'scopes': scopes}

    def test_saved_versions_are_immutable_and_applications_hold_actual_values(self):
        recipe_id = self.create()
        self.call('recipe_new_version', recipe_id=recipe_id, latest_version=1, medium=self.changed)
        self.call('recipe_apply', recipe_id=recipe_id, version=1, override={'ps': 'yes'},
                  targets=[{'id': 'C1', 'wells': ['A1']}, {'id': 'C2', 'wells': ['A1']}])
        recipe = self.state['medium_recipe_library'][0]
        self.assertEqual([v['medium'] for v in recipe['versions']], [self.original, self.changed])
        for container in self.state['containers']:
            well = container['wells']['A1']
            self.assertEqual(well['medium'], medium(fbs='5', ps='yes'))
            self.assertEqual(well['medium_recipe'], {'id': recipe_id, 'version': 1, 'applied_at': NOW})
        self.state['containers'][1]['wells']['A1']['medium']['base'] = 'Edited independently'
        self.assertEqual(recipe['versions'][0]['medium'], self.original)
        with self.assertRaisesRegex(ValueError, '版本已更新'):
            self.call('recipe_new_version', recipe_id=recipe_id, latest_version=1, medium=medium(fbs='7'))

    def test_copy_has_independent_id_and_source_version(self):
        recipe_id = self.create()
        origin = {'recipe_id': recipe_id, 'version': 1}
        copy = self.call('recipe_create', name='Copied fixture', medium=self.changed, based_on=origin)
        self.assertNotEqual(copy['recipe_id'], recipe_id)
        self.assertEqual(self.state['medium_recipe_library'][1]['versions'][0]['based_on'], origin)
        with self.assertRaisesRegex(ValueError, '同名配方'):
            self.call('recipe_create', name=' fixture recipe ', medium=self.changed)

    def test_application_is_all_or_nothing_for_ended_units(self):
        recipe_id = self.create()
        before = deepcopy(self.state)
        with self.assertRaisesRegex(ValueError, '无法登记'):
            self.call('recipe_apply', recipe_id=recipe_id, version=1,
                      targets=[{'id': 'C1', 'wells': ['A1', 'A3']}])
        self.assertEqual(self.state, before)

    def test_exact_scope_requires_fresh_preview_and_confirmation(self):
        self.create()
        request = self.plan(['current_wells'])
        before = deepcopy(self.state)
        result = preview(self.state, request)
        self.assertEqual(self.state, before)
        self.assertEqual(result['count'], 1)
        self.assertEqual(result['impacts'][0]['positions'], ['A1'])
        with self.assertRaisesRegex(ValueError, '预览并确认'):
            self.call('recipe_correct', **request, token=result['token'], confirm=False)
        with self.assertRaisesRegex(ValueError, '预览并确认'):
            self.call('recipe_correct', **{**request, 'scopes': ['current_wells', 'defaults']}, token=result['token'], confirm=True)
        self.state['revision'] += 1
        with self.assertRaisesRegex(ValueError, '预览并确认'):
            self.call('recipe_correct', **request, token=result['token'], confirm=True)
        request['revision'] = self.state['revision']
        result = preview(self.state, request)
        event = self.call('recipe_correct', **request, token=result['token'], confirm=True)
        wells = self.state['containers'][0]['wells']
        self.assertEqual([wells[key]['medium']['fbs'] for key in ('A1', 'A2', 'A3')], ['10', '5', '5'])
        self.assertEqual(self.state['containers'][0]['medium_defaults'], self.original)
        self.assertEqual(self.state['medium_recipe_library'][0]['versions'][0]['medium'], self.original)
        receipt = self.state['medium_recipe_corrections'][0]
        self.assertEqual(event['correction_id'], receipt['id'])
        self.assertEqual((receipt['before'], receipt['after'], receipt['counts']), (self.original, self.changed, {'current_wells': 1}))

    def test_frozen_and_packed_experiment_sources_are_scoped(self):
        snapshot = {'medium': self.original, 'note': 'Repeated evidence ' * 280}
        direct = [{'key': str(i), 'container_name': 'Fixture plate', 'well': f'A{i}', 'snapshot': deepcopy(snapshot)}
                  for i in range(20)]
        record = {'id': 'EXP1', 'title': 'Fixture record', 'version': 6, 'cell_sources': direct, 'source_evidence': []}
        compact_record_sources(record)
        self.assertIsInstance(record['source_evidence'], dict)
        self.state['lab_records'] = [record]
        self.state['frozen_batches'] = [{'id': 'FR1', 'name': 'Fixture batch', 'sources': [{'well': 'A1', 'snapshot': deepcopy(snapshot)}]}]
        request = self.plan(['lab_sources', 'frozen_sources'])
        result = preview(self.state, request)
        self.assertEqual(result['counts'], {'lab_sources': 20, 'frozen_sources': 1})
        self.call('recipe_correct', **request, token=result['token'], confirm=True)
        self.assertEqual(record['version'], 7)
        self.assertEqual([row['snapshot']['medium'] for row in direct_cell_sources(record)], [self.changed] * 20)
        self.assertEqual(self.state['frozen_batches'][0]['sources'][0]['snapshot']['medium'], self.changed)
        self.assertEqual(self.state['containers'][0]['wells']['A1']['medium'], self.original)


if __name__ == '__main__':
    unittest.main()
