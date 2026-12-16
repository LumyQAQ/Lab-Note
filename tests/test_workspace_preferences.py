"""UI settings should never participate in journal transactions, undo or backups."""
import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, ProxyHandler, build_opener

from server import make_server
from workspace_preferences import Preferences, RELEASE_ID


class WorkspacePreferencesTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.prefs = Preferences(self.root)

    def test_first_read_no_write_and_permanent_choice_independent_of_news(self):
        p = self.prefs
        self.assertEqual(p.get()['progress'], 'new')
        self.assertFalse(p.path.exists())
        p.update({'progress':'paused','step':2})
        p.update({'disabled':True})
        p.update({'seen_release':RELEASE_ID})
        with patch('workspace_preferences.RELEASE_ID', 'next-feature'):
            saved = Preferences(self.root).get()
            self.assertTrue(saved['disabled'])
            self.assertEqual(saved['progress'],'paused')
            self.assertEqual(saved['step'],2)
            self.assertNotEqual(saved['seen_release'],saved['release_id'])
        p.update({'progress':'completed','step':4})
        p.update({'progress':'skipped','step':1})
        self.assertEqual(p.get()['progress'],'completed')
        self.assertTrue(p.get()['disabled'])

    def test_separate_profile_and_atomic_write_failure(self):
        with patch('workspace_preferences.Path.home',return_value=self.root/'profile'):
            p=Preferences(self.root/'profile')
            p.update({'disabled':True})
            self.assertEqual(p.path.parent,(self.root/'profile').resolve())
            self.assertFalse(self.prefs.get()['disabled'])
            if _sys.platform != 'win32':
                self.assertEqual(p.path.stat().st_mode & 0o777,0o600)
            with patch('workspace_preferences.os.replace',side_effect=OSError('fixture')):
                with self.assertRaisesRegex(ValueError,'未保存'):
                    p.update({'disabled':False})
            self.assertTrue(p.get()['disabled'])
            self.assertEqual(list(p.path.parent.iterdir()),[p.path])

    def test_bad_input_corrupt_file_and_independent_updates(self):
        for payload in (None,{}, {'disabled':1}, {'progress':'new','step':1}, {'step':True,'progress':'paused'},
                        {'progress':'paused','step':0}, {'step':5,'progress':'paused'},
                        {'step':1}, {'news_disabled':'false'}, {'seen_release':'not_this_release'},
                        {'progress':'completed'}, {'foreign':'value'}):
            with self.assertRaises(ValueError):self.prefs.update(payload)
        with ThreadPoolExecutor(2) as pool:
            list(pool.map(self.prefs.update,[{'disabled':True},{'news_disabled':True}]))
        self.assertTrue(self.prefs.get()['disabled'])
        self.assertTrue(self.prefs.get()['news_disabled'])
        self.prefs.path.write_text('{invalid')
        self.assertTrue(self.prefs.get()['unavailable'])
        with self.assertRaises(ValueError):self.prefs.update({'disabled':False})
        self.assertEqual(self.prefs.path.read_text(),'{invalid')

    def test_http_settings_authenticated_without_business_writes(self):
        server=make_server(self.root,0,mobile_port=0)
        thread=threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join,4)
        self.addCleanup(server.shutdown)
        op=build_opener(ProxyHandler({}))
        def request(path,body=None,token=None):
            req=Request(f'http://127.0.0.1:{server.server_port}/api/'+path,
                        None if body is None else json.dumps(body).encode(),
                        headers={'Content-Type':'application/json','X-Lab-Token':token or ''})
            with op.open(req,timeout=5) as result:return json.load(result)
        path='workspace-preferences'
        before=request('state')
        database=server.store.db
        original=hashlib.sha256(database.read_bytes()).digest()
        self.assertEqual(request(path),before['workspace_preferences'])
        with self.assertRaises(HTTPError) as e:request(path,{'disabled':True})
        self.assertEqual(e.exception.code,403)
        with self.assertRaises(HTTPError) as e:request(path,{'step':0},before['token'])
        self.assertEqual(e.exception.code,400)
        result=request(path,{'progress':'skipped','step':1},before['token'])
        self.assertEqual(result['progress'],'skipped')
        after=request('state?include_meta=0')
        self.assertEqual(after['workspace_preferences'],result)
        self.assertEqual(before['state'],after['state'])
        self.assertEqual(before['undo'],after['undo'])
        self.assertEqual(hashlib.sha256(database.read_bytes()).digest(),original)
