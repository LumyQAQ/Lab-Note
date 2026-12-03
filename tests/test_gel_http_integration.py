"""Exercise the attachment API through a real temporary loopback server."""
import sys as _sys
from pathlib import Path as _Path
_APP_DIR = str(_Path(__file__).resolve().parents[1] / 'app')
if _APP_DIR not in _sys.path:
    _sys.path.insert(0, _APP_DIR)

from contextlib import closing
import hashlib
import json
from pathlib import Path
import struct
import tempfile
import threading
import unittest
import zlib
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

from server import make_server


def png_pixel():
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    header = struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(b'\x00\x52\x88\x70')) + chunk(b'IEND', b'')


class GelHTTPTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.server = make_server(Path(self.folder.name), 0, mobile_port=0)
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)
        self.net = build_opener(ProxyHandler({}))
        self.url = f'http://127.0.0.1:{self.server.server_port}/api/lab-attachments'

    def post(self, body, mime='image/png', token=None):
        req = Request(self.url, data=body, headers={'Content-Type': mime,
                      'X-Lab-Token': self.server.api_token if token is None else token})
        with self.net.open(req, timeout=5) as reply:
            return json.load(reply)

    def test_original_roundtrip_is_immutable_and_no_scientific_write(self):
        before = self.server.store.state()['revision']
        blob = png_pixel()
        receipt = self.post(blob)
        self.assertEqual(receipt['id'], hashlib.sha256(blob).hexdigest())
        self.assertEqual(receipt['width'], 1)
        self.assertEqual(self.post(blob)['id'], receipt['id'])
        with self.net.open(self.url + '/' + receipt['id']) as reply:
            self.assertEqual(reply.headers.get_content_type(), 'image/png')
            self.assertEqual(reply.headers['X-Content-Type-Options'], 'nosniff')
            self.assertEqual(reply.read(), blob)
        self.assertEqual(self.server.store.state()['revision'], before)
        self.assertIsNone(self.server.store.undo_info())

    def test_invalid_and_missing_attachments_are_explicit(self):
        for blob,mime,token,expected in ((b'bad', 'image/png', None, 400),
                    (png_pixel(), 'image/jpeg', None, 400), (png_pixel(), 'image/png', 'wrong', 403)):
            with self.assertRaises(HTTPError) as failure:
                self.post(blob, mime, token)
            self.assertEqual(failure.exception.code, expected)
            failure.exception.close()
        with self.assertRaises(HTTPError) as failure:
            self.net.open(self.url + '/' + 'a' * 64)
        self.assertEqual(failure.exception.code, 404)
        failure.exception.close()

    def test_multiple_full_comb_layouts_use_the_gel_command_size_limit(self):
        from gel_records import added_gel
        gels = [added_gel(i+1, 2, 96) for i in range(32)]
        form = {'type':'pcr','variant':'pcr','status':'draft','title':'多胶压力测试','record_date':'2025-01-02',
                'gel_workbench':{'version':1,'gels':gels}}
        body = json.dumps({'action':'lab_record_save','revision':self.server.store.state()['revision'],
                           'payload':form},separators=(',',':')).encode()
        self.assertGreater(len(body),1000000)
        req=Request(self.url.rsplit('/',1)[0]+'/command',data=body,headers={
            'X-Lab-Token':self.server.api_token,'Content-Type':'application/json'})
        with self.net.open(req,timeout=15) as reply:
            record=json.load(reply)['state']['lab_records'][0]
        self.assertEqual(len(record['gel_workbench']['gels']),32)
        self.assertTrue(all(len(g['lanes'])==192 for g in record['gel_workbench']['gels']))


if __name__ == '__main__':
    unittest.main()
