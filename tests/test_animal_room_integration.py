"""Exercise the room through the same revision and undo boundary as the desktop UI."""
import sys as _sys
from pathlib import Path as _Path
_TESTS_DIR = str(_Path(__file__).resolve().parent)
_APP_DIR = str(_Path(__file__).resolve().parents[1] / 'app')
for _dir in (_TESTS_DIR, _APP_DIR):
    if _dir not in _sys.path:
        _sys.path.insert(0, _dir)

import copy
import json
import threading
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import tempfile
import unittest
from pathlib import Path

from lab_records import apply_lab_record
from store import Conflict, Store
from server import make_server
from test_animal_records import study_form


class RoomIntegrationTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Store(Path(tmp.name))

    def test_room_command_idempotence_stale_rollback_and_undo(self):
        store = self.store
        original = store.state()
        rev = original['revision']
        command = {'op': 'cage_save', 'code': 'TEST-1', 'species': '小鼠', 'strain': 'ICR',
                   'stage': 'acclimation'}
        store.mutate('animal_room', command, rev, 'synthetic-room-request')
        replay = store.mutate('animal_room', command, rev, 'synthetic-room-request')
        self.assertEqual(replay['revision'], rev + 1)
        with self.assertRaises(Conflict):
            store.mutate('animal_room', {**command, 'code': 'TEST-2'}, rev)
        with self.assertRaises(ValueError):
            store.mutate('animal_room', {'op': 'invalid'}, rev + 1)
        self.assertEqual(store.state()['revision'], rev + 1)
        event = store.undo_info()
        self.assertIn('笼', event['title'])
        restored = store.mutate('undo', {'target_event_id': event['event_id']}, rev + 1)
        for key in ('animal_room', 'lab_records', 'containers'):
            self.assertEqual(restored.get(key), original.get(key))
        self.assertTrue(store.command_status('synthetic-room-request')['undone'])

    def test_legacy_editor_retains_room_fields_by_row_identity(self):
        state = {'revision': 0, 'containers': []}
        form = study_form()
        form['tables']['animals'][0]['birth_date'] = '2024-12-01'
        apply_lab_record(state, form, lambda _: None)
        record = state['lab_records'][0]
        old_client = {**form, 'id': record['id'], 'title': '已核对',
                      'tables': copy.deepcopy(record['tables'])}
        old_client['tables']['animals'][0].pop('birth_date')
        old_client['tables']['animals'].reverse()
        apply_lab_record(state, old_client, lambda _: None)
        by_id = {row['row_id']: row for row in state['lab_records'][0]['tables']['animals']}
        self.assertEqual(by_id[record['tables']['animals'][0]['row_id']]['birth_date'], '2024-12-01')

    def test_ordinary_ledger_cannot_invent_or_break_a_native_freezer_link(self):
        state = {'revision': 0, 'containers': []}
        form = study_form()
        apply_lab_record(state, form, lambda _: None)
        record = state['lab_records'][0]
        submitted = {**form, 'id': record['id'], 'tables': copy.deepcopy(record['tables'])}
        row = submitted['tables']['specimens'][0]
        row['frozen_batch_id'] = 'FRZ-SYNTHETIC'
        with self.assertRaisesRegex(ValueError, '冻存'):
            apply_lab_record(state, submitted, lambda _: None)
        state['frozen_batches'] = [{'id': 'FRZ-SYNTHETIC', 'animal_specimen': {
            'study_id': record['id'], 'specimen_row_id': row['row_id']}}]
        record['tables']['specimens'][0]['frozen_batch_id'] = 'FRZ-SYNTHETIC'
        row['notes'] = '更正样本备注'
        apply_lab_record(state, submitted, lambda _: None)
        original_id = row['animal_id']
        row['animal_id'] = 'M-02'
        with self.assertRaisesRegex(ValueError, '冻存'):
            apply_lab_record(state, submitted, lambda _: None)
        row['animal_id'] = original_id
        for linked_id in ['', 'FRZ-OTHER']:
            row['frozen_batch_id'] = linked_id
            with self.assertRaisesRegex(ValueError, '冻存'):
                apply_lab_record(state, submitted, lambda _: None)
        submitted['tables']['specimens'] = []
        with self.assertRaisesRegex(ValueError, '冻存'):
            apply_lab_record(state, submitted, lambda _: None)

    def test_http_room_read_preview_and_token_do_not_write(self):
        with tempfile.TemporaryDirectory() as temp:
            server = make_server(Path(temp), port=0, mobile_port=0)
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            url = f'http://127.0.0.1:{server.server_port}/api/animal-room'
            try:
                before = server.store.state()
                with urlopen(url, timeout=5) as response:
                    view = json.load(response)
                self.assertEqual((view['revision'], view['cages']), (before['revision'], []))
                for revision, token, status in [(True, server.api_token, 409), (-1, server.api_token, 409),
                                                (before['revision'], 'invalid', 403)]:
                    body = json.dumps({'revision': revision, 'op': 'allocation'}).encode()
                    request = Request(url+'/preview', data=body, headers={
                        'Content-Type':'application/json', 'X-Lab-Token':token})
                    with self.assertRaises(HTTPError) as failure:
                        urlopen(request, timeout=5)
                    self.assertEqual(failure.exception.code, status)
                self.assertEqual(server.store.state(), before)
                self.assertIsNone(server.store.undo_info())
            finally:
                server.shutdown()
                worker.join()
                server.server_close()


if __name__ == '__main__':
    unittest.main()
