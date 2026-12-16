"""Only synthetic, temporary workspaces are used here."""
import hashlib
import io
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile
import warnings
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
from store import Store, Conflict


def bundle(store, extra=None, templates=True):
    backup = store.backup()
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        data = backup.read_bytes()
        z.writestr('culture.sqlite3', data)
        z.writestr('original-file.sha256', hashlib.sha256(data).hexdigest() + '  culture.sqlite3\n')
        if templates:
            with zipfile.ZipFile(backup.with_suffix('.templates.zip')) as t:
                for name in t.namelist(): z.writestr(name, t.read(name))
        with warnings.catch_warnings():
            warnings.simplefilter('ignore', UserWarning)
            for name, data in (extra or {}).items(): z.writestr(name, data)
    return out.getvalue()


class BackupImportTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.source = Store(Path(self.tmp.name) / 'source')
        self.target = Store(Path(self.tmp.name) / 'target')

    def manager(self):
        import backup_import
        return backup_import.BackupImporter(self.target)

    def test_import_preserves_history_and_increments_revision(self):
        self.source.mutate('create', {'type':'T25','name':'来源'}, 0)
        self.source.snapshot()
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        self.assertEqual(preview['summary']['events'], 1)
        self.assertEqual(self.target.state()['revision'], 0)
        result = manager.commit(preview['import_id'], preview['current_revision'], True)
        self.assertEqual(result['state']['containers'][0]['name'], '来源')
        self.assertGreater(result['state']['revision'], 1)
        self.assertEqual(len(self.target.events()), 1)
        self.assertEqual(len(self.target.snapshots()), 1)
        self.assertTrue(self.target.resolve_backup_file(result['recovery_backup']).is_file())
        with self.assertRaises(ValueError): manager.commit(preview['import_id'], 0, True)

    def test_legacy_editor_defaults_do_not_release_import_lock(self):
        from store import encode
        state = self.source.mutate('create', {'type':'6孔板', 'name':'Legacy plate'}, 0)
        plate = state['containers'][0]
        del plate['well_defaults'], plate['medium_defaults']
        with self.source.connect() as conn:
            conn.execute('UPDATE current_state SET body=? WHERE id=1', (encode(state),))
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        with patch.object(self.target._history_condition, 'wait',
                          side_effect=AssertionError('must not release lock before journal removal')):
            result = manager.commit(preview['import_id'], 0, True)
        self.assertTrue(result['imported'])
        self.assertEqual(self.target.state()['containers'][0]['well_defaults'], {})
        self.target.stop_history_warmup()

    def test_stale_and_unconfirmed_do_not_replace(self):
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        with self.assertRaises(ValueError): manager.commit(preview['import_id'], 0, False)
        self.target.mutate('create', {'type':'T25','name':'保留'}, 0)
        with self.assertRaises(Conflict): manager.commit(preview['import_id'], 0, True)
        self.assertEqual(self.target.state()['containers'][0]['name'], '保留')

    def test_invalid_archive_members_and_hash(self):
        manager = self.manager()
        for extra in ({'../outside':'x'}, {'pairing.json':'secret'}, {'original-file.sha256':'bad'}):
            with self.subTest(extra=extra), self.assertRaises(ValueError): manager.preview(bundle(self.source, extra))
        self.assertEqual(self.target.state()['revision'], 0)

    def test_trigger_and_invalid_state_rejected(self):
        manager = self.manager()
        with self.source.connect() as conn:
            conn.execute('CREATE TRIGGER evil AFTER UPDATE ON current_state BEGIN DELETE FROM events; END')
        with self.assertRaises(ValueError): manager.preview(bundle(self.source))
        with self.source.connect() as conn:
            conn.execute('DROP TRIGGER evil')
            conn.execute("UPDATE current_state SET body='{}'")
        with self.assertRaises(ValueError): manager.preview(bundle(self.source))

    def test_backup_failure_preserves_destination(self):
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        with patch.object(self.target, 'backup', side_effect=OSError('disk full')):
            with self.assertRaises(ValueError): manager.commit(preview['import_id'], 0, True)
        self.assertEqual(self.target.state()['revision'], 0)

    def test_blank_legacy_without_templates(self):
        manager = self.manager()
        preview = manager.preview(bundle(self.source, templates=False))
        self.assertEqual(preview['summary']['templates'], 0)
        self.assertTrue(manager.commit(preview['import_id'], 0, True)['imported'])

    def test_template_restore_and_runtime_settings_preserved(self):
        import word_templates as wt
        from word_export import make_blank_standard_template
        entry = wt.import_template(self.source.directory, name='合成模板', filename='synthetic.docx',
                                   content_bytes=make_blank_standard_template('合成模板'), set_as_default=True)
        settings = self.target.directory / 'sharing.json'
        settings.write_text('local-only')
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        self.assertEqual(preview['summary']['templates'], 1)
        manager.commit(preview['import_id'], 0, True)
        self.assertEqual(wt.list_templates(self.target.directory)['default_template_id'], entry['id'])
        self.assertEqual(settings.read_text(), 'local-only')
        self.assertEqual(wt.read_template_bytes(self.target.directory, entry['id'])[0],
                         wt.read_template_bytes(self.source.directory, entry['id'])[0])

    def test_template_change_since_preview_conflicts(self):
        import word_templates as wt
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        wt.set_default_template(self.target.directory, 'builtin-transwell-v1')
        with self.assertRaises(Conflict): manager.commit(preview['import_id'], 0, True)
        self.assertEqual(wt.list_templates(self.target.directory)['default_template_id'], 'builtin-transwell-v1')

    def test_failure_after_db_replace_rolls_back_both_resources(self):
        import backup_import as bi
        import word_templates as wt
        self.source.mutate('create', {'type':'T25','name':'来源'}, 0)
        wt.set_default_template(self.target.directory, 'builtin-organoid-v1')
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        original = bi._replace_templates
        calls = []
        def fail_once(source, directory):
            calls.append(1)
            if len(calls) == 1: raise OSError('simulated full disk')
            return original(source, directory)
        with patch.object(bi, '_replace_templates', side_effect=fail_once):
            with self.assertRaises(ValueError): manager.commit(preview['import_id'], 0, True)
        self.assertEqual(self.target.state()['revision'], 0)
        self.assertEqual(wt.list_templates(self.target.directory)['default_template_id'], 'builtin-organoid-v1')

    def test_interruption_recovers_before_store_startup(self):
        import backup_import as bi
        import word_templates as wt
        class SimulatedPowerLoss(BaseException): pass
        self.source.mutate('create', {'type':'T25','name':'来源'}, 0)
        wt.set_default_template(self.target.directory, 'builtin-organoid-v1')
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        with patch.object(bi, '_replace_templates', side_effect=SimulatedPowerLoss):
            with self.assertRaises(SimulatedPowerLoss): manager.commit(preview['import_id'], 0, True)
        reopened = Store(self.target.directory)
        self.assertEqual(reopened.state()['revision'], 0)
        self.assertEqual(wt.list_templates(reopened.directory)['default_template_id'], 'builtin-organoid-v1')
        self.assertFalse((reopened.directory / bi.JOURNAL / 'ready').exists())

    def test_limits_expiration_symlink_and_bad_checksum(self):
        import backup_import as bi
        manager = self.manager()
        original = bundle(self.source)
        with patch.object(bi, 'MAX_ARCHIVE_BYTES', len(original)-1):
            with self.assertRaises(ValueError): manager.preview(original)
        with patch.object(bi, 'MAX_EXPANDED_BYTES', 1):
            with self.assertRaises(ValueError): manager.preview(original)
        for kind in ('symlink', 'bad_checksum'):
            output = io.BytesIO()
            with zipfile.ZipFile(io.BytesIO(original)) as source, zipfile.ZipFile(output, 'w') as target:
                for name in source.namelist():
                    entry = zipfile.ZipInfo(name)
                    if kind == 'symlink' and name == 'culture.sqlite3':
                        entry.create_system = 3
                        entry.external_attr = 0o120777 << 16
                    body = source.read(name)
                    if kind == 'bad_checksum' and name == 'original-file.sha256': body = b'0'*64+b'  culture.sqlite3'
                    target.writestr(entry, body)
            with self.subTest(kind=kind), self.assertRaises(ValueError): manager.preview(output.getvalue())
        preview = manager.preview(original)
        with patch.object(bi.time, 'monotonic', return_value=10**15):
            with self.assertRaises(ValueError): manager.commit(preview['import_id'], 0, True)

    def test_missing_template_and_invalid_registry_are_rejected(self):
        manager = self.manager()
        for data in ({'templates': [], 'default_template_id':'unknown'},
                     {'templates':[{'id':'TPL-123456ABCDEF'}], 'default_template_id':'builtin-standard-v1'}):
            with self.subTest(data=data), self.assertRaises(ValueError):
                manager.preview(bundle(self.source, {'word_templates/registry.json':json.dumps(data)}, templates=False))

    def test_unknown_schema_and_invalid_history_rejected(self):
        manager = self.manager()
        self.source.mutate('create', {'type':'T25','name':'来源'}, 0)
        with self.source.connect() as conn: conn.execute("UPDATE events SET before_state='{}'")
        with self.assertRaises(ValueError): manager.preview(bundle(self.source))
        with self.source.connect() as conn: conn.execute('CREATE TABLE extra(data TEXT)')
        with self.assertRaises(ValueError): manager.preview(bundle(self.source))

    def test_compressed_history_roundtrip_and_maximum_history_revision(self):
        self.source.mutate('create', {'type':'T25','name':'source'}, 0)
        cid = self.source.state()['containers'][0]['id']
        for revision in range(1, 13):
            self.source.mutate('rename', {'id':cid,'name':'synthetic '+str(revision)}, revision)
        self.source.snapshot()
        self.source.compact_storage(keep_recent=0)
        self.assertGreater(self.source.storage_stats()['compressed_events'], 0)
        with self.source.connect() as conn:
            original = conn.execute('SELECT before_state,after_state FROM events ORDER BY id').fetchall()
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        manager.commit(preview['import_id'], 0, True)
        with self.target.connect() as conn:
            restored = conn.execute('SELECT before_state,after_state FROM events ORDER BY id').fetchall()
        self.assertEqual([tuple(r) for r in original], [tuple(r) for r in restored])
        self.assertGreater(self.target.state()['revision'], 13)
        self.assertEqual(len(self.target.events()), 13)

    def test_snapshot_created_after_preview_conflicts(self):
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        self.target.snapshot()
        with self.assertRaises(Conflict): manager.commit(preview['import_id'], 0, True)
        self.assertEqual(len(self.target.snapshots()), 1)

    def test_reader_finishes_before_replacement(self):
        import threading
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        started, completed = threading.Event(), threading.Event()
        results = []
        def commit():
            started.set()
            results.append(manager.commit(preview['import_id'], 0, True))
            completed.set()
        with self.target.connect() as conn:
            worker = threading.Thread(target=commit)
            worker.start()
            self.assertTrue(started.wait(2))
            self.assertFalse(completed.wait(0.05))
            self.assertEqual(json.loads(conn.execute('SELECT body FROM current_state').fetchone()[0])['revision'], 0)
        worker.join(5)
        self.assertTrue(completed.is_set())
        self.assertTrue(results[0]['imported'])

    def test_failed_rollback_pauses_reads_and_recovers_on_restart(self):
        import backup_import as bi
        self.source.mutate('create', {'type':'T25','name':'source'}, 0)
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        with patch.object(bi, '_replace_templates', side_effect=OSError('disk unavailable')):
            with self.assertRaises(ValueError): manager.commit(preview['import_id'], 0, True)
        with self.assertRaises(ValueError): self.target.state()
        with self.assertRaises(ValueError): self.target.mutate('create', {'type':'T25','name':'unsafe'}, 0)
        reopened = Store(self.target.directory)
        self.assertEqual(reopened.state()['revision'], 0)

    def test_archive_count_special_compression_and_inner_state_bomb(self):
        import backup_import as bi
        import zlib
        manager = self.manager()
        archive = bundle(self.source)
        with patch.object(bi, 'MAX_MEMBERS', 1):
            with self.assertRaises(ValueError): manager.preview(archive)
        output = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(archive)) as source, zipfile.ZipFile(output, 'w', zipfile.ZIP_BZIP2) as target:
            for name in source.namelist(): target.writestr(name, source.read(name))
        with self.assertRaises(ValueError): manager.preview(output.getvalue())
        self.source.mutate('create', {'type':'T25','name':'source'}, 0)
        with self.source.connect() as conn:
            raw = json.dumps({'revision':0,'containers':[],'padding':'x'*4096}).encode()
            conn.execute('UPDATE events SET before_state=?', (b'ZLIB1:'+zlib.compress(raw),))
        with patch.object(bi, 'MAX_STATE_BYTES', 2048):
            with self.assertRaises(ValueError): manager.preview(bundle(self.source))

    def test_snapshot_holds_lock_until_backup_receipt_finishes(self):
        import threading
        completed = threading.Event()
        workers = []
        original = self.target.ensure_snapshot_backup
        def check_receipt(snapshot_id):
            worker = threading.Thread(target=lambda: (self.target.state(), completed.set()))
            workers.append(worker)
            worker.start()
            self.assertFalse(completed.wait(0.05))
            original(snapshot_id)
        try:
            with patch.object(self.target, 'ensure_snapshot_backup', side_effect=check_receipt):
                self.target.snapshot()
        finally:
            for worker in workers: worker.join(3)
        self.assertTrue(completed.is_set())

    def test_known_v100_and_v140_database_schemas_are_migrated_in_staging(self):
        # These DDL forms are from released v1.0.0/v1.4.0; do not reopen
        # the fixtures with Store before preview (that would hide migration bugs).
        for version in ('v1.0.0', 'v1.4.0'):
            with self.subTest(version=version):
                source = Store(Path(self.tmp.name) / version)
                source.mutate('create', {'type':'T25','name':version}, 0)
                with source.connect() as conn:
                    conn.executescript("""
                        ALTER TABLE events RENAME TO recent_events;
                        CREATE TABLE events (
                            id INTEGER PRIMARY KEY, at TEXT NOT NULL, action TEXT NOT NULL,
                            payload TEXT NOT NULL, before_state TEXT NOT NULL, after_state TEXT NOT NULL);
                        INSERT INTO events SELECT id,at,action,payload,before_state,after_state FROM recent_events;
                        DROP TABLE recent_events;
                    """)
                    if version == 'v1.0.0': conn.execute('DROP TABLE command_requests')
                manager = self.manager()
                preview = manager.preview(bundle(source, templates=False))
                result = manager.commit(preview['import_id'], preview['current_revision'], True)
                self.assertEqual(result['state']['containers'][0]['name'], version)
                self.assertEqual(len(self.target.events()), 1)
                with self.target.connect() as conn:
                    self.assertIn('after_rev', [row[1] for row in conn.execute('PRAGMA table_info(events)')])
                    self.assertEqual(conn.execute('SELECT COUNT(*) FROM command_requests').fetchone()[0], 0)

    def test_incomplete_nested_records_are_rejected(self):
        manager = self.manager()
        for field in ('lab_records', 'frozen_batches', 'word_editions', 'display_groups'):
            with self.subTest(field=field):
                with self.source.connect() as conn:
                    value = {'revision':0, 'containers':[], field:[{}]}
                    conn.execute('UPDATE current_state SET body=?', (json.dumps(value),))
                with self.assertRaises(ValueError): manager.preview(bundle(self.source))

    def test_valid_lab_record_word_edition_and_cryo_inventory_roundtrip(self):
        from store import current_time
        from word_export import edition_meta, make_word
        from lab_records import load_schema
        state = self.source.mutate('lab_record_save', {'type':'flow', 'variant':'assay', 'title':'Synthetic assay',
            'record_date':current_time().date().isoformat(), 'status':'draft', 'data':{},
            'tables':{}, 'files':[], 'cell_sources':[], 'record_refs':[]}, 0)
        record = state['lab_records'][0]
        edition = edition_meta(record, make_word(record, load_schema()))
        self.source.mutate('word_issue', {'edition':edition}, 1)
        self.source.mutate('cryo_stock_create', {'name':'Synthetic cell','at':'2020-01-01',
            'vials':2,'storage_stage':'gradient'}, 2)
        manager = self.manager()
        preview = manager.preview(bundle(self.source))
        self.assertEqual(preview['summary']['lab_records'], 1)
        self.assertEqual(preview['summary']['frozen_batches'], 1)
        result = manager.commit(preview['import_id'], 0, True)
        self.assertEqual(self.target.get_lab_record(record['id']), record)
        self.assertEqual(result['state']['word_editions'][0]['id'], edition['id'])
        self.assertEqual(result['state']['frozen_batches'][0]['name'], 'Synthetic cell')


class BackupImportHttpTests(unittest.TestCase):
    def setUp(self):
        from server import make_server
        import threading
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.server = make_server(Path(self.tmp.name) / 'target', 0)
        self.addCleanup(self.server.server_close)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.shutdown)
        self.token = self.request('GET', '/api/state')[1]['token']

    def request(self, method, path, body=None, token=True, content_type='application/json', extra=None):
        from http.client import HTTPConnection
        connection = HTTPConnection('127.0.0.1', self.server.server_port, timeout=10)
        headers = {'Content-Type':content_type}
        if token and hasattr(self, 'token'): headers['X-Lab-Token'] = self.token
        headers.update(extra or {})
        if isinstance(body, dict): body = json.dumps(body)
        try:
            connection.request(method, path, body, headers)
            response = connection.getresponse()
            data = response.read()
            return response.status, json.loads(data) if response.headers.get_content_type() == 'application/json' else data
        finally: connection.close()

    def assert_stalled_response_allows_state_read(self, method):
        from http.client import HTTPResponse
        import socket
        import threading
        import word_templates as wt
        store = self.server.store
        store.mutate('create', {'type':'T25', 'name':'before'}, 0)
        state = store.state()
        cid = state['containers'][0]['id']
        state['synthetic_padding'] = 'x' * (12 * 1024 * 1024)
        with store.connect() as conn:
            conn.execute('UPDATE current_state SET body=?', (json.dumps(state),))
        path = '/api/state' if method == 'GET' else '/api/command'
        payload = b'' if method == 'GET' else json.dumps({
            'action':'rename', 'payload':{'id':cid, 'name':'after'}, 'revision':1}).encode()
        expected_revision = 1 if method == 'GET' else 2
        finished, state_ready = threading.Event(), threading.Event()
        body_entered, release_body = threading.Event(), threading.Event()
        results = []
        handler = self.server.RequestHandlerClass
        original = getattr(handler, 'do_' + method)
        def observe_response(request):
            original_write = request.wfile.write
            def write(data):
                if len(data) > 1024 * 1024:
                    # Pause the real body-write boundary after real headers,
                    # independently of each operating system's TCP buffers.
                    body_entered.set()
                    if not release_body.wait(15):
                        raise RuntimeError('test response body was not released')
                return original_write(data)
            try:
                with patch.object(request.wfile, 'write', side_effect=write):
                    return original(request)
            finally:
                finished.set()
        def read_state():
            results.append(store.state()['revision'])
            with wt._registry_lock:
                results.append(wt.list_templates(store.directory)['default_template_id'])
            state_ready.set()
        reader = threading.Thread(target=read_state)
        connection = socket.socket()
        connection.settimeout(15)
        response = None
        try:
            with patch.object(handler, 'do_' + method, observe_response):
                connection.connect(('127.0.0.1', self.server.server_port))
                request = (f'{method} {path} HTTP/1.1\r\n'
                           f'Host: 127.0.0.1:{self.server.server_port}\r\n'
                           f'X-Lab-Token: {self.token}\r\n'
                           'Content-Type: application/json\r\n'
                           f'Content-Length: {len(payload)}\r\n\r\n').encode() + payload
                connection.sendall(request)
                response = HTTPResponse(connection)
                response.begin()
                self.assertEqual(response.status, 200)
                self.assertTrue(body_entered.wait(5), 'response body write was not reached')
                self.assertFalse(finished.is_set(), 'response must wait for the body release')
                reader.start()
                try:
                    responsive = state_ready.wait(5)
                finally:
                    release_body.set()
                # Complete the real socket write even on a failing implementation
                # and validate the full JSON response after the pause.
                data = json.loads(response.read())
                self.assertTrue(finished.wait(5))
        finally:
            release_body.set()
            if response is not None:
                response.close()
            connection.close()
            if reader.ident is not None:
                reader.join(5)
        self.assertTrue(responsive, f'stalled {method} response held a data or template lock')
        self.assertEqual(results, [expected_revision, 'builtin-standard-v1'])
        self.assertEqual(data['state']['revision'], expected_revision)
        self.assertEqual(data['state']['synthetic_padding'], state['synthetic_padding'])

    def test_stalled_get_response_does_not_block_state_read(self):
        self.assert_stalled_response_allows_state_read('GET')

    def test_stalled_post_response_does_not_block_state_read(self):
        self.assert_stalled_response_allows_state_read('POST')

    def test_partial_upload_does_not_block_state_read(self):
        from http.client import HTTPConnection
        import threading
        archive = bundle(Store(Path(self.tmp.name) / 'source'))
        reading, finished = threading.Event(), threading.Event()
        results = []
        handler = self.server.RequestHandlerClass
        original_post = handler.do_POST

        def observe_read(request):
            original_read = request.rfile.read
            def read(size):
                reading.set()
                return original_read(size)
            with patch.object(request.rfile, 'read', side_effect=read):
                return original_post(request)

        def get_state():
            results.append(self.request('GET', '/api/state'))
            finished.set()

        upload = HTTPConnection('127.0.0.1', self.server.server_port, timeout=5)
        worker = threading.Thread(target=get_state)
        try:
            with patch.object(handler, 'do_POST', observe_read):
                upload.putrequest('POST', '/api/backup-import/preview')
                upload.putheader('X-Lab-Token', self.token)
                upload.putheader('Content-Type', 'application/zip')
                upload.putheader('Content-Length', str(len(archive)))
                upload.endheaders(archive[:1])
                self.assertTrue(reading.wait(2))
                worker.start()
                responsive = finished.wait(1)
                # Finish the upload before asserting so a failing implementation
                # also releases the blocked reader and closes both connections.
                upload.send(archive[1:])
                response = upload.getresponse()
                response.read()
                self.assertEqual(response.status, 200)
        finally:
            upload.close()
            if worker.ident is not None:
                worker.join(5)
        self.assertTrue(responsive, 'partial ZIP upload blocked GET /api/state')
        self.assertEqual(results[0][0], 200)
        self.assertEqual(results[0][1]['state']['revision'], 0)

    def test_native_directory_picker_does_not_block_state_read(self):
        import threading
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        results, state_results = [], []
        def pick(initial_dir):
            entered.set()
            if not release.wait(5):
                raise RuntimeError('test picker was not released')
            return None
        def get_state():
            state_results.append(self.request('GET', '/api/state'))
            finished.set()
        picker = threading.Thread(target=lambda: results.append(
            self.request('POST', '/api/backup-dir/pick', {'apply':True})))
        reader = threading.Thread(target=get_state)
        with patch('server.pick_local_directory', side_effect=pick):
            picker.start()
            try:
                self.assertTrue(entered.wait(2))
                reader.start()
                responsive = finished.wait(1)
            finally:
                release.set()
                picker.join(5)
                if reader.ident is not None:
                    reader.join(5)
        self.assertTrue(responsive, 'native directory picker blocked GET /api/state')
        self.assertEqual(state_results[0][0], 200)
        self.assertEqual(results, [(200, {'cancelled':True})])

    def test_restore_keeps_new_record_types_and_discards_old_drafts(self):
        store = self.server.store
        state = store.mutate('create', {'type':'T25', 'name':'Test'}, 0)
        state = store.mutate('recipe_create', {'name':'Fixture', 'medium':{'base':'Synthetic'}}, state['revision'])
        state = store.mutate('provenance_identity_save', {'name':'Sample', 'status':'unknown'}, state['revision'])
        item = {'action':'rename', 'payload':{'id':state['containers'][0]['id'], 'name':'New name'}}
        draft = {'revision':state['revision'], 'items':[item]}
        self.assertEqual(self.request('POST','/api/v1/actions/batch-offer',draft)[0], 200)
        self.assertEqual(len(self.request('POST','/api/batch-inbox',{})[1]['offers']), 1)
        backup = self.request('POST','/api/backup',{})[1]
        data = self.request('GET',backup['url'])[1]
        status, preview = self.request('POST','/api/backup-import/preview',data,content_type='application/zip')
        self.assertEqual(status, 200, preview)
        status, result = self.request('POST','/api/backup-import/commit',{
            'import_id':preview['import_id'], 'revision':preview['current_revision'], 'confirm_replace':True})
        self.assertEqual(status, 200, result)
        for key in ('medium_recipe_library','provenance'):
            self.assertEqual(result['state'][key], state[key])
        self.assertEqual(self.request('POST','/api/batch-inbox',{})[1]['offers'], [])

    def test_authentic_export_http_round_trip_and_conflict(self):
        self.server.store.mutate('create', {'type':'T25','name':'HTTP synthetic'}, 0)
        status, backup = self.request('POST', '/api/backup', {})
        self.assertEqual(status, 200)
        status, data = self.request('GET', backup['url'])
        self.assertEqual(status, 200)
        status, preview = self.request('POST', '/api/backup-import/preview', data, content_type='application/zip')
        self.assertEqual(status, 200, preview)
        self.assertEqual(preview['summary']['containers'], 1)
        request = {'import_id':preview['import_id'], 'revision':preview['current_revision'], 'confirm_replace':True}
        status, result = self.request('POST', '/api/backup-import/commit', request)
        self.assertEqual(status, 200, result)
        self.assertGreater(result['state']['revision'], 1)
        self.assertEqual(self.request('POST', '/api/backup-import/commit', request)[0], 400)
        self.assertEqual(self.request('POST', '/api/command', {'action':'create', 'payload':{'type':'T25','name':'stale'}, 'revision':1})[0], 409)

    def test_requires_local_browser_token_origin_and_zip(self):
        for path, body, kind in (('/api/backup-import/preview', b'notzip', 'application/zip'),
                                 ('/api/backup-import/commit', {}, 'application/json')):
            self.assertEqual(self.request('POST', path, body, token=False, content_type=kind)[0], 403)
            self.assertEqual(self.request('POST', path, body, content_type=kind, extra={'Origin':'http://evil.invalid'})[0], 403)
            self.assertEqual(self.request('POST', path, body, token=False, content_type=kind,
                                          extra={'Authorization':'Bearer '+self.token})[0], 403)
        self.assertEqual(self.request('POST', '/api/backup-import/preview', {})[0], 415)
        self.assertEqual(self.request('POST', '/api/v1/backup-import/commit', {})[0], 404)

    def test_mobile_and_nonloopback_routes_are_blocked(self):
        from types import SimpleNamespace
        import server
        self.server.origin = 'https://127.0.0.1:' + str(self.server.server_port)
        with patch.object(server, 'MobileListener', type(self.server)):
            status, _ = self.request('POST', '/api/backup-import/preview', b'bad', content_type='application/zip',
                                     extra={'Origin':self.server.origin})
            self.assertEqual(status, 403)
        with patch('ipaddress.ip_address', return_value=SimpleNamespace(is_loopback=False)):
            self.assertEqual(self.request('POST', '/api/backup-import/preview', b'bad', content_type='application/zip')[0], 403)

    def test_unavailable_recovery_blocks_template_operations(self):
        import word_templates as wt
        self.server.store._import_unavailable = True
        for path, payload in (('/api/word-templates/default', {'template_id':'builtin-transwell-v1'}),
                              ('/api/word-templates/delete', {'template_id':'missing'}),
                              ('/api/word-templates/import', {})):
            status, result = self.request('POST', path, payload)
            self.assertEqual(status, 503, result)
        self.assertEqual(self.request('GET', '/api/word-templates')[0], 503)
        self.assertEqual(self.request('POST', '/api/backup-import/preview', b'PK\x05\x06' + b'\x00'*18,
                                      content_type='application/zip')[0], 503)
        self.assertEqual(wt.list_templates(self.server.store.directory)['default_template_id'], 'builtin-standard-v1')

    def test_preview_validation_does_not_block_state_reads(self):
        import threading
        import backup_import as bi
        source_dir = tempfile.TemporaryDirectory()
        self.addCleanup(source_dir.cleanup)
        source_store = Store(source_dir.name)
        source_store.mutate('create', {'name': 'Preview Source', 'type': 'T25'}, 0)
        blob = bundle(source_store)
        entered, release = threading.Event(), threading.Event()
        real_validate = bi._validate_database

        def slow_validate(directory):
            entered.set()
            release.wait(5)
            return real_validate(directory)

        preview_result = []
        def run_preview():
            preview_result.append(self.request('POST', '/api/backup-import/preview', blob, content_type='application/zip'))

        with patch.object(bi, '_validate_database', side_effect=slow_validate):
            worker = threading.Thread(target=run_preview, daemon=True)
            worker.start()
            self.assertTrue(entered.wait(3))
            try:
                status, body = self.request('GET', '/api/state')
                self.assertEqual(status, 200)
                self.assertIn('state', body)
            finally:
                release.set()
                worker.join(5)
        self.assertEqual(preview_result[0][0], 200)

    def test_gel_attachment_backup_import_roundtrip(self):
        import struct, zlib
        from lab_attachments import put_attachment

        def valid_png(w=8, h=8):
            def chunk(kind, data):
                return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
            ihdr = struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)
            raw_rows = b''.join(b'\x00' + b'\x90\xa0\xb0' * w for _ in range(h))
            return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(raw_rows)) + chunk(b'IEND', b'')

        source_dir = tempfile.TemporaryDirectory()
        self.addCleanup(source_dir.cleanup)
        source_store = Store(source_dir.name)
        png = valid_png()
        uploaded = put_attachment(source_store.directory, png, 'image/png')
        digest = uploaded['id']
        from gel_image_model import default_alignment
        gel_spec = {'id': 'gel-1', 'name': '10孔胶', 'rows': 1, 'columns': 10}
        source_store.mutate('lab_record_save', {
            'type': 'western', 'variant': 'blot', 'title': 'WB 备份附件测试',
            'record_date': '2026-12-01', 'status': 'draft',
            'gel_workbench': {
                'version': 1,
                'gels': [{
                    **gel_spec,
                    'lanes': [
                        {'id': 'physical-1', 'row': 1, 'column': 1, 'role': 'marker', 'sample': 'Marker'},
                        {'id': 'physical-2', 'row': 1, 'column': 2, 'role': 'sample', 'sample': 'Ctrl'},
                    ],
                    'images': [{
                        'id': 'img-1', 'original_id': digest, 'filename': 'actin.png',
                        'label': 'Beta-Actin', 'antibody': 'ACTB',
                        'alignment': default_alignment(gel_spec),
                    }],
                }],
            },
        }, 0)
        blob = bundle(source_store)
        status, preview = self.request('POST', '/api/backup-import/preview', blob, content_type='application/zip')
        self.assertEqual(status, 200, preview)
        status, committed = self.request('POST', '/api/backup-import/commit', {
            'import_id': preview['import_id'],
            'revision': preview['current_revision'],
            'confirm_replace': True,
        })
        self.assertEqual(status, 200, committed)
        self.assertEqual(self.server.store.word_attachment(digest), png)
