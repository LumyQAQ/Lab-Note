"""Usage API black-box tests. All listeners and stores use temporary directories."""
import http.client
import json
import ssl
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

from server import make_server


class UsageHttpTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.server = make_server(self.tmp.name, 0, mobile_port=0)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.port = self.server.server_port
        self.token = self.call('/api/state')[1]['token']

    def call(self, path, body=None, headers=None, mobile=False):
        if mobile:
            conn = http.client.HTTPSConnection('127.0.0.1', self.mobile_port,
                                               context=self.trust, timeout=30 if path == '/api/sharing' else 10)
        else:
            conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=30 if path == '/api/sharing' else 10)
        hdr = {'Content-Type': 'application/json', **(headers or {})}
        try:
            content = None if body is None else body if isinstance(body, str) else json.dumps(body)
            conn.request('GET' if body is None else 'POST', path, content, hdr)
            response = conn.getresponse()
            raw = response.read()
            return response.status, json.loads(raw) if 'application/json' in response.getheader('Content-Type', '') else raw, dict(response.getheaders())
        finally:
            conn.close()

    def post(self, path, body, **headers):
        return self.call(path, body, {'X-Lab-Token': self.token, **headers})

    def ok(self, result):
        self.assertEqual(result[0], 200, result[1])
        return result[1]

    def enable(self):
        return self.ok(self.post('/api/usage/settings', {'enabled': True, 'weekly': True}))

    def status(self):
        return self.ok(self.call('/api/usage/status'))

    def summary(self):
        return self.ok(self.call('/api/usage/summary?days=7'))

    def event(self, epoch, **changes):
        event = {'kind': 'view', 'area': 'today', 'action': 'view',
                 'previous': 'home', 'ms': 2500, 'n': 1, **changes}
        return self.post('/api/usage/events', {'epoch': epoch, 'events': [event]})

    def command(self, action, payload, revision, request_id, actor='codex'):
        return self.post('/api/command', {'action': action, 'payload': payload,
                         'revision': revision, 'client_request_id': request_id},
                         **{'X-Lab-Actor': actor})

    def test_default_off_and_csrf(self):
        status = self.status()
        self.assertFalse(status['enabled'])
        self.assertIn('weekly', status)
        self.assertIn('epoch', status)
        self.assertTrue(status['available'])
        self.assertEqual(self.call('/api/usage/settings', {'enabled': True, 'weekly': True})[0], 403)
        self.assertEqual(self.post('/api/usage/settings', {'enabled': True, 'weekly': True},
                                   Origin='https://example.invalid')[0], 403)
        self.assertEqual(self.call('/api/usage/clear', {'confirm': True})[0], 403)
        for headers in ({'Origin': 'https://example.invalid'}, {'Sec-Fetch-Site': 'cross-site'}):
            self.assertEqual(self.call('/api/usage/status', headers=headers)[0], 403)
        self.assertFalse(self.status()['enabled'])
        self.assertEqual(self.summary()['views'], 0)
        self.assertEqual(self.ok(self.call('/api/usage/reports'))['reports'], [])
        self.assertFalse((_Path(self.tmp.name) / 'Usage').exists())

    def test_collect_allowlist_and_no_experiment_revision_changes(self):
        revision = self.call('/api/pulse')[1]['revision']
        status = self.enable()
        self.assertTrue(status['enabled'] and status['weekly'])
        self.ok(self.event(status['epoch']))
        report = self.summary()
        self.assertEqual(report['views'], 1)
        self.assertEqual(report['active_ms'], 2500)
        for bad in ({'area': 'donor-secret'}, {'action': 'path/to/file'},
                    {'previous': 'secret'}, {'kind': 'keydown'}, {'ms': -1},
                    {'n': 0}, {'value': 'private text'}, {'id': 'C-secret'},
                    {'url': '/invalid/test'}, {'key': 'A'}):
            with self.subTest(bad=bad):
                self.assertEqual(self.event(status['epoch'], **bad)[0], 400)
        self.assertEqual(self.summary()['views'], 1)
        self.assertEqual(self.call('/api/pulse')[1]['revision'], revision)
        self.assertEqual(self.call('/api/usage/summary?days=bad')[0], 400)

    def test_command_success_deduplicates_and_failure_and_undo_have_sources(self):
        self.enable()
        rev = self.call('/api/pulse')[1]['revision']
        payload = {'name': 'Temporary fixture', 'type': 'T25'}
        result = self.ok(self.command('create', payload, rev, 'fixture-once'))
        self.assertEqual(result['state']['revision'], rev + 1)
        self.ok(self.command('create', payload, rev, 'fixture-once'))
        self.assertEqual(self.call('/api/pulse')[1]['revision'], rev + 1)
        bad = self.command('rename', {'id': 'missing-fixture', 'name': 'fixture'},
                           rev + 1, 'fixture-failure')
        self.assertGreaterEqual(bad[0], 400)
        undo = self.call('/api/state')[1]['undo']
        self.assertTrue(undo['event_id'])
        self.ok(self.command('undo', {'target_event_id': undo['event_id']},
                             rev + 1, 'fixture-undo', actor='manual'))
        report = self.summary()
        self.assertEqual(report['saves'], 1)
        self.assertGreaterEqual(report['errors'], 1)
        self.assertEqual(report['undos'], 1)
        sources = {s['actor']: s for s in report['sources']}
        self.assertEqual(sources['codex']['saves'], 1)
        self.assertEqual(sources['manual']['undos'], 1)
        self.assertNotIn('Temporary fixture', json.dumps(report))

    def test_clear_pauses_rotates_epoch_and_rejects_old_tabs(self):
        first = self.enable()
        self.ok(self.event(first['epoch']))
        self.assertEqual(self.post('/api/usage/clear', {'confirm': False})[0], 400)
        self.assertEqual(self.summary()['views'], 1)
        cleared = self.ok(self.post('/api/usage/clear', {'confirm': True}))
        self.assertFalse(cleared['enabled'])
        self.assertNotEqual(first['epoch'], cleared['epoch'])
        self.assertEqual(self.ok(self.event(first['epoch']))['accepted'], 0)
        self.assertEqual(self.summary()['views'], 0)
        self.assertEqual(self.ok(self.call('/api/usage/reports'))['reports'], [])
        second = self.enable()
        self.assertNotEqual(first['epoch'], second['epoch'])
        self.assertEqual(self.ok(self.event(first['epoch']))['accepted'], 0)
        self.ok(self.event(second['epoch']))
        self.assertEqual(self.summary()['views'], 1)
        paused = self.ok(self.post('/api/usage/settings', {'enabled': False, 'weekly': False}))
        self.assertFalse(paused['enabled'])
        self.assertEqual(self.ok(self.event(second['epoch']))['accepted'], 0)
        self.assertEqual(self.summary()['views'], 1)

    def test_paired_device_cannot_read_or_change_usage(self):
        from ipaddress import ip_network
        net = ip_network('127.0.0.1/32')
        with patch('mobile_access.lan_interfaces', return_value={
            '127.0.0.1': {'interface': 'test', 'subnet': str(net), 'kind': 'lan', 'label': 'Test'}
        }), patch('mobile_access.tailscale_status', return_value={}), patch('mobile_tls.NETWORKS', (net,)):
            settings = self.ok(self.post('/api/sharing', {'action': 'start', 'address': '127.0.0.1'}))
        self.mobile_port = int(settings['url'].rsplit(':', 1)[1])
        self.trust = ssl.create_default_context(cadata=self.call('/devices/ca.cer')[1])
        form = urlencode({'name': 'Test device', 'code': settings['code']})
        paired = self.call('/pair', form, {'Content-Type': 'application/x-www-form-urlencoded',
                          'Origin': settings['url']}, mobile=True)
        self.assertEqual(paired[0], 303)
        cookie = paired[2]['Set-Cookie'].split(';')[0]
        boot = self.call('/api/state', headers={'Cookie': cookie}, mobile=True)[1]
        hdr = {'Cookie': cookie, 'Origin': settings['url'], 'X-Lab-Token': boot['token']}
        for path in ('/api/usage/status', '/api/usage/summary?days=7', '/api/usage/reports'):
            with self.subTest(path=path):
                self.assertEqual(self.call(path, headers=hdr, mobile=True)[0], 403)
        for path, body in (('/api/usage/settings', {'enabled': True, 'weekly': True}),
                           ('/api/usage/clear', {'confirm': True}),
                           ('/api/usage/events', {'epoch': 'old', 'events': []})):
            with self.subTest(path=path):
                self.assertEqual(self.call(path, body, hdr, mobile=True)[0], 403)
        self.assertFalse(self.status()['enabled'])


if __name__ == '__main__':
    unittest.main()
