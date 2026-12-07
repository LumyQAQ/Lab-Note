"""Test desktop in-app signed updater bridge endpoints and security boundaries."""
import http.client
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
from server import make_server


class DesktopUpdaterBridgeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.server = make_server(Path(self.temp.name) / 'data', 0)
        self.addCleanup(self.server.server_close)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.shutdown)
        self.boot = self.req('GET', '/api/state')[1]

    def req(self, method, path, body=None, token=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=10)
        headers = {'Content-Type': 'application/json'}
        tok = self.boot['token'] if token is None and hasattr(self, 'boot') else token
        if tok:
            headers['X-Lab-Token'] = tok
        try:
            conn.request(method, path, None if body is None else json.dumps(body), headers)
            res = conn.getresponse()
            raw = res.read()
            return res.status, json.loads(raw) if raw else {}
        finally:
            conn.close()

    def test_portable_mode_reports_unsupported(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop('LAB_NOTE_UPDATER_PORT', None)
            status, boot = self.req('GET', '/api/state')
            self.assertEqual(status, 200)
            self.assertFalse(boot['desktop_updater'])
            code, body = self.req('GET', '/api/desktop-updater/status')
            self.assertEqual(code, 501)
            self.assertFalse(body['supported'])
            code, body = self.req('POST', '/api/desktop-updater/check', {})
            self.assertEqual(code, 501)
            self.assertFalse(body['supported'])

    def test_desktop_bridge_forwards_status_check_and_install_with_token_auth(self):
        expected_token = self.server.api_token
        seen = []
        state = {'supported': True, 'phase': 'idle', 'current_version': '1.9.0-beta.2', 'version': None}

        class MockControl(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def _auth(self):
                if self.headers.get('X-Lab-Token') != expected_token:
                    self.send_response(401)
                    self.end_headers()
                    self.wfile.write(b'{"error":"unauthorized"}')
                    return False
                return True

            def _send(self, code, obj):
                data = json.dumps(obj).encode('utf-8')
                self.send_response(code)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                if not self._auth():
                    return
                seen.append(('GET', self.path))
                self._send(200, state)

            def do_POST(self):
                if not self._auth():
                    return
                seen.append(('POST', self.path))
                if self.path == '/check':
                    state.update(phase='available', version='1.9.0-beta.3', notes='Signed beta update')
                    self._send(200, state)
                elif self.path == '/install':
                    state.update(phase='downloading', progress_pct=10)
                    self._send(202, state)
                else:
                    self._send(404, {'error': 'not found'})

        ctrl = HTTPServer(('127.0.0.1', 0), MockControl)
        self.addCleanup(ctrl.server_close)
        threading.Thread(target=ctrl.serve_forever, daemon=True).start()
        self.addCleanup(ctrl.shutdown)

        with patch.dict(os.environ, {'LAB_NOTE_UPDATER_PORT': str(ctrl.server_port)}):
            code, boot = self.req('GET', '/api/state')
            self.assertEqual(code, 200)
            self.assertTrue(boot['desktop_updater'])

            code, body = self.req('GET', '/api/desktop-updater/status')
            self.assertEqual(code, 200)
            self.assertEqual(body['phase'], 'idle')

            # Reject missing or invalid CSRF token on POST control routes.
            code, _ = self.req('POST', '/api/desktop-updater/check', {}, token='wrong-token')
            self.assertEqual(code, 403)
            code, _ = self.req('POST', '/api/desktop-updater/install', {}, token='')
            self.assertEqual(code, 403)

            code, body = self.req('POST', '/api/desktop-updater/check', {})
            self.assertEqual(code, 200)
            self.assertEqual(body['phase'], 'available')
            self.assertEqual(body['version'], '1.9.0-beta.3')

            code, body = self.req('POST', '/api/desktop-updater/install', {})
            self.assertEqual(code, 202)
            self.assertEqual(body['phase'], 'downloading')

        self.assertEqual(seen, [('GET', '/status'), ('POST', '/check'), ('POST', '/install')])


if __name__ == '__main__':
    unittest.main()
