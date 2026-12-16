"""Course packaging, legacy profiles and progress stay separate from the lab database."""
import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import tempfile
import threading
import unittest
from urllib.request import build_opener, ProxyHandler

from practice_room import ASSETS, BUNDLES, TOPICS, STATIC, practice_document
from server import make_server
from workspace_preferences import Preferences


def lesson(at=0,done=0,skip=0,first=0,retry=0):
    return dict(at=at,done=done,skip=skip,first=first,retry=retry)


class PracticeRoom(unittest.TestCase):
    def setUp(self):
        scratch=tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root=Path(scratch.name)
        self.p=Preferences(self.root)

    def test_catalog_and_native_components_ship_together(self):
        page,policy=practice_document()
        self.assertIn("sandbox allow-scripts",policy)
        self.assertNotIn('allow-same-origin',policy)
        self.assertIn("default-src 'none'",policy)
        self.assertIn("connect-src 'none'",policy)
        self.assertIn("form-action 'none'",policy)
        self.assertIn("frame-ancestors 'self'",policy)
        self.assertNotIn('unsafe-eval',policy)
        self.assertNotIn('script src=',page)
        self.assertNotIn('X-Lab-Token',page)
        tokens=set(re.findall('<script nonce="([^"]+)"',page))
        self.assertEqual(len(tokens),1)
        self.assertIn("'nonce-"+tokens.pop()+"'",policy)
        self.assertNotEqual(policy,practice_document()[1])
        for filename in ASSETS:
            self.assertTrue((STATIC/filename[1:]).is_file(),filename)
        for filename in ('selection.js','well-groups.js','relocation.js','desk-language.js','cell-prep/engine.js'):
            self.assertIn((STATIC/filename).read_text(),page,filename)
        self.assertCountEqual(re.findall(r"""LabPractice\.register\(\s*['"]([a-z]+)['"]""",page),TOPICS)
        self.assertEqual(len(TOPICS),13)
        for name in BUNDLES:
            code=(STATIC/f'practice-{name}.js').read_text()
            self.assertFalse(re.search(r'\b(?:fetch|XMLHttpRequest|localStorage|sessionStorage|indexedDB|postMessage|sendBeacon|eval)\s*[(.]',code),name)

    def test_static_response_no_boot_or_user_data_even_for_legacy_notebooks(self):
        server=make_server(self.root,0,mobile_port=0)
        thread=threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        self.addCleanup(server.server_close);self.addCleanup(thread.join,4);self.addCleanup(server.shutdown)
        base=f'http://127.0.0.1:{server.server_port}'
        http=build_opener(ProxyHandler({}))
        initial=server.store.db.read_bytes()
        with http.open(base+'/practice-room?lesson=arbitrary') as r:
            self.assertEqual(r.headers.get_content_type(),'text/html')
            self.assertEqual(len(r.headers.get_all('Content-Security-Policy')),1)
            self.assertIn("connect-src 'none'",r.headers['Content-Security-Policy'])
            text=r.read().decode()
            self.assertNotIn(str(self.root),text)
            self.assertNotIn(server.api_token,text)
        with http.open(base+'/') as r:
            self.assertIn("frame-ancestors 'none'",r.headers['Content-Security-Policy'])
        self.assertFalse(self.p.path.exists())
        self.assertEqual(initial,server.store.db.read_bytes())

    def test_old_workspace_and_parallel_completion(self):
        self.p.path.write_text(json.dumps(dict(progress='completed',step=4,disabled=True)))
        old=self.p.get()
        self.assertTrue(old['disabled'])
        self.assertEqual(old['learning'],{})
        changes=[
            {'learning':{'work':lesson(2,1,2)}},
            {'learning':{'work':lesson(1,2,4,first=2)}},
            {'learning':{'files':lesson(1,4,retry=4)},'resume':'files'},
            {'progress':'paused','step':1}]
        with ThreadPoolExecutor(4) as pool:list(pool.map(self.p.update,changes))
        saved=Preferences(self.root).get()
        self.assertTrue(saved['disabled'])
        self.assertEqual((saved['progress'],saved['step']),('completed',4))
        self.assertEqual(saved['resume'],'files')
        self.assertEqual(saved['learning']['work']['done'],3)
        self.assertEqual(saved['learning']['work']['skip'],4)
        self.assertEqual(saved['learning']['files']['retry'],4)
        self.p.update({'learning':{'files':lesson(2,4,first=4)}})
        self.assertEqual(self.p.get()['learning']['files']['retry'],4)
        self.p.update({'learning':{key:lesson(15,65535,first=1) for key in TOPICS}})
        self.assertLess(self.p.path.stat().st_size,4096)
        self.assertFalse(self.p.get().get('unavailable'))

    def test_never_persist_inputs_or_accept_bad_masks(self):
        for value in [None,[],{'unknown':lesson()},{'culture':{}},{'work':lesson(at=16)},
                      {'work':lesson(at=True)},{'files':lesson(done=-1)},{'work':lesson(0,1,1)},
                      {'cryo':lesson(first=2)},{'backup':lesson(0,1,first=1,retry=1)},
                      {'prep':{**lesson(),'sampleName':'not allowed'}}]:
            with self.assertRaises(ValueError):self.p.update({'learning':value})
        with self.assertRaises(ValueError):self.p.update({'resume':'foreign'})
        self.assertFalse(self.p.path.exists())
