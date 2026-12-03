"""Cached read models reflect committed commands from independent writers."""
import sys
import subprocess
import tempfile
import unittest
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

APP = Path(__file__).resolve().parents[1] / 'app'
sys.path.insert(0, str(APP))
import workday
from store import Store, current_time


class HistoryCacheTests(unittest.TestCase):
    def test_legacy_defaults_and_readiness_after_cache_reset(self):
        from store import HistoryPreparing, encode
        with tempfile.TemporaryDirectory() as directory:
            store = Store(directory)
            state = store.mutate('create', {'type': '6孔板', 'name': 'Old plate'}, 0)
            cid = state['containers'][0]['id']
            state = store.mutate('wells', {'id':cid, 'wells':['A1'], 'patch':{
                'cell':'Demo', 'batch':'A', 'kind':'细胞系', 'anchor':'传代',
                'day0':current_time().date().isoformat(), 'medium':{'base':'Demo medium'}}}, 1)
            del state['containers'][0]['well_defaults'], state['containers'][0]['medium_defaults']
            with store.connect() as conn:
                conn.execute('UPDATE current_state SET body=? WHERE id=1', (encode(state),))
            store.reset_caches()
            with patch.object(store, '_schedule_history_worker'):
                self.assertFalse(store.pulse()['history_ready'])
                self.assertFalse(store.workday(state=store.state(wait=False), wait=False)['history_ready'])
                with self.assertRaises(HistoryPreparing):
                    store.event_feed(wait=False)
                # Missing editor defaults are distinct from initialized empty templates.
                attached = store.state(wait=False)['containers'][0]
                self.assertNotIn('well_defaults', attached)
            restored = store.state()['containers'][0]
            self.assertEqual(restored['well_defaults']['batch'], 'A')
            self.assertEqual(restored['medium_defaults']['base'], 'Demo medium')
            self.assertTrue(store.pulse()['history_ready'])
            store.stop_history_warmup()

    def test_cached_undo_and_workday_do_not_fetch_state_blobs(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(directory)
            state = store.mutate('create', {'type':'6孔板', 'name':'A'}, 0)
            store.snapshot()
            store.workday(state=state)
            queries = []
            connect = store.connect
            @contextmanager
            def traced():
                with connect() as conn:
                    conn.set_trace_callback(queries.append)
                    yield conn
            with patch.object(store, 'connect', traced):
                self.assertEqual(store.undo_info()['event_id'], 1)
                self.assertEqual(store.workday()['revision'], 1)
                self.assertEqual(store.pulse()['revision'], 1)
            self.assertFalse(any('before_state' in sql or 'after_state' in sql or
                                 'SELECT body FROM current_state' in sql or 'SELECT state FROM snapshots' in sql
                                 for sql in queries), queries)

    def test_experiment_number_search_uses_the_saved_record_version(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(directory)
            record = {'type': 'flow', 'variant': 'assay', 'title': 'Assay without identifier in title',
                      'status': 'draft', 'record_date': current_time().date().isoformat()}
            state = store.mutate('lab_record_save', {**record, 'experiment': 'RUN-ORIGINAL'}, 0)
            record_id = state['lab_records'][0]['id']
            store.mutate('lab_record_save', {**record, 'id': record_id, 'base_version': 1,
                                             'experiment': 'RUN-UPDATED'}, 1)
            store.mutate('undo', {'target_event_id': 2}, 2)
            store.mutate('lab_record_save', {**record, 'id': record_id, 'base_version': 1,
                                             'experiment': 'RUN-REPLACEMENT'}, 3)
            for number, event_id in [('run-original', 1), ('run-updated', 2), ('run-replacement', 4)]:
                with self.subTest(number=number):
                    feed = store.event_feed(q=number, domain='labs')
                    self.assertEqual([event['id'] for event in feed['items']], [event_id])
                    self.assertNotIn('experiment', feed['items'][0]['entry'])
                    self.assertNotIn('experiment', feed['items'][0]['payload'])

    def test_lab_record_domain_distinguishes_animal_studies(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(directory)
            day = current_time().date().isoformat()
            for revision, (record_type, variant) in enumerate([('animal', 'study'), ('flow', 'assay')]):
                store.mutate('lab_record_save', {'type': record_type, 'variant': variant, 'status': 'draft',
                                                 'title': 'Shared title', 'record_date': day}, revision)
            for domain, event_id in [('animals', 1), ('labs', 2)]:
                with self.subTest(domain=domain):
                    feed = store.event_feed(q='shared title', domain=domain)
                    self.assertEqual([(event['id'], event['domain']) for event in feed['items']], [(event_id, domain)])
                    self.assertEqual(feed['domain_counts']['animals'], 1)
                    self.assertEqual(feed['domain_counts']['labs'], 1)

    def test_event_feed_searches_past_legacy_cap_and_counts_before_paging(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(directory)
            store.mutate('create', {'type': '6孔板', 'name': 'Old searchable plate'}, 0)
            with store.connect() as conn:
                conn.execute('''WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<201)
                    INSERT INTO events(at, action, payload, before_state, after_state, after_rev)
                    SELECT at, 'cryo_template_delete', '{"label":"New template"}', before_state, after_state, after_rev
                    FROM events, n WHERE id=1''')
            self.assertEqual(len(store.events()), 200)
            first = store.event_feed(limit=1)
            self.assertEqual(first['total'], 202)
            self.assertEqual(first['filtered_total'], 202)
            self.assertEqual(first['items'][0]['id'], 202)
            self.assertTrue(first['has_more'])
            second = store.event_feed(limit=1, before_id=first['next_before_id'])
            self.assertEqual(second['items'][0]['id'], 201)
            self.assertEqual(second['domain_counts']['cryo'], 201)
            old = store.event_feed(q='OLD plate', domain='culture', ops_only=True)
            self.assertEqual(old['filtered_total'], 1)
            self.assertEqual(old['items'][0]['entry']['containers'][0]['name'], 'Old searchable plate')
            self.assertEqual(old['items'][0]['domain'], 'culture')
            self.assertFalse(old['has_more'])
            day = old['items'][0]['entry']['occurred_at'][:10]
            filtered = store.event_feed(domain='culture', date_from=day, date_to=day)
            self.assertEqual(filtered['domain_counts']['cryo'], 201)
            self.assertEqual(filtered['day_counts'], {day: {'total': 1, 'domain_counts': {'culture': 1}}})

    def test_events_cache_retains_original_names_and_reflects_undo(self):
        with tempfile.TemporaryDirectory() as directory:
            reader, writer = Store(directory), Store(directory)
            state = writer.mutate('create', {'type': '6孔板', 'name': 'Before rename'}, 0)
            cid = state['containers'][0]['id']
            reader.events(cid)[0]['entry']['containers'][0]['name'] = 'Mutated response'
            writer.mutate('rename', {'id': cid, 'name': 'After rename'}, 1)
            writer.mutate('wells', {'id': cid, 'wells': ['A1'], 'patch': {
                'cell': 'Test cell', 'batch': 'test', 'kind': '细胞系', 'anchor': '传代',
                'day0': current_time().date().isoformat()}}, 2)
            writer.mutate('check', {'id': cid}, 3)
            writer.mutate('undo', {'target_event_id': 4}, 4)
            legacy = reader.events(cid)
            self.assertEqual(set(legacy[0]), {'id', 'at', 'action', 'payload', 'undone', 'undone_at', 'entry'})
            self.assertEqual(legacy[-1]['entry']['containers'][0]['name'], 'Before rename')
            self.assertEqual(legacy[-2]['entry']['containers'][0]['name'], 'After rename')
            self.assertTrue(legacy[1]['undone'])
            feed = reader.event_feed(undone_only=True)
            self.assertEqual(feed['undone_count'], 1)
            self.assertEqual(feed['filtered_total'], 1)
            self.assertEqual(feed['items'][0]['id'], 4)
            self.assertNotIn('check', [item['action'] for item in reader.event_feed(ops_only=True)['items']])
            self.assertEqual(reader.events(cid), legacy)

    def test_event_group_names_are_historical_after_rename_and_unmerge(self):
        with tempfile.TemporaryDirectory() as directory:
            writer = Store(directory)
            state = writer.state()

            def command(action, **payload):
                nonlocal state
                state = writer.mutate(action, payload, state['revision'])

            day = (current_time().date() - timedelta(days=1)).isoformat()
            for name in ('Bottle 1', 'Bottle 2'):
                command('create', type='T25', name=name)
                command('wells', id=state['containers'][-1]['id'], wells=['培养瓶'], patch={
                    'cell': 'Test cell', 'batch': 'test', 'kind': '细胞系', 'anchor': '传代', 'day0': day})
            ids = [container['id'] for container in state['containers']]
            command('merge_groups', name='Original group', container_ids=ids)
            gid = state['display_groups'][0]['id']
            command('merge_groups', id=gid, name='Renamed group', container_ids=ids)
            reader = Store(directory)
            self.assertEqual([event['entry']['containers'][0]['name'] for event in reader.events(gid)],
                             ['Renamed group', 'Original group', 'Bottle 2', 'Bottle 2', 'Bottle 1', 'Bottle 1'])
            command('unmerge_groups', id=gid)
            self.assertEqual([event['entry']['containers'][0]['name'] for event in reader.events(gid)],
                             ['Renamed group', 'Renamed group', 'Original group'])

    def test_warm_event_page_only_selects_payload_for_matched_ids(self):
        with tempfile.TemporaryDirectory() as directory:
            reader = Store(directory)
            reader.mutate('create', {'type': '6孔板', 'name': 'First searchable plate'}, 0)
            reader.mutate('create', {'type': '6孔板', 'name': 'Second searchable plate'}, 1)
            reader.events()
            queries = []
            connect = reader.connect

            @contextmanager
            def trace_queries():
                with connect() as conn:
                    conn.set_trace_callback(queries.append)
                    yield conn

            with patch.object(reader, 'connect', trace_queries):
                filtered = reader.event_feed(q='First searchable')
            self.assertEqual([event['id'] for event in filtered['items']], [1])
            self.assertEqual([query.strip() for query in queries if 'payload' in query.lower()],
                             ['SELECT id, payload FROM events WHERE id IN (1)'])
            self.assertFalse(any('before_state' in query or 'after_state' in query for query in queries))

    def test_incremental_reads_undo_and_snapshot_revisions(self):
        with tempfile.TemporaryDirectory() as directory:
            reader = Store(directory)
            writer = Store(directory)
            self.assertEqual(reader.medium_recipes(), [])
            self.assertEqual(reader.workday()['timeline'], [])
            state = writer.mutate('create', {'type': '6孔板', 'name': 'Test plate'}, 0)
            cid = state['containers'][0]['id']
            with patch.object(workday, 'event_entry', wraps=workday.event_entry) as project:
                entry = reader.workday()['timeline'][0]
                entry['containers'][0]['name'] = 'changed locally'
                self.assertEqual(reader.workday()['timeline'][0]['containers'][0]['name'], 'Test plate')
                self.assertEqual(project.call_count, 1)
                writer.mutate('wells', {'id': cid, 'wells': ['A1'], 'patch': {
                    'cell': 'Test cell', 'batch': 'test', 'kind': '细胞系', 'anchor': '传代',
                    'day0': current_time().date().isoformat(), 'medium': {'base': 'Test base'}}}, 1)
                writer.mutate('check', {'id': cid}, 2)
                # Each Store owns its projection. The writer also prepares new events at commit.
                writer_calls = project.call_count
                activities = reader.activities(cid)
                activities[0]['container_ids'].clear()
                self.assertEqual(reader.activities(cid)[0]['container_ids'], [cid])
                self.assertEqual(project.call_count - writer_calls, 2)

            catalogue = reader.medium_recipes()
            catalogue[0]['base'] = 'changed locally'
            self.assertEqual(reader.medium_recipes()[0]['base'], 'Test base')
            subprocess.run([sys.executable, '-c',
                            "from store import Store; import sys; s=Store(sys.argv[1]); "
                            "s.mutate('undo', {'target_event_id': 3}, 3); "
                            "s.mutate('undo', {'target_event_id': 2}, 4)",
                            directory], cwd=APP, check=True)
            self.assertEqual(reader.medium_recipes(), [])
            self.assertTrue(reader.activities(cid)[0]['undone'])
            old = reader.activities(cid, max_revision=3)[0]
            self.assertFalse(old['undone'])
            self.assertIsNone(old['undone_at'])
            self.assertEqual(reader.activities(cid, max_revision=1), [])
