import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

import http.client
import json
import ssl
import struct
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.parse import urlencode
from unittest.mock import patch

from server import make_server
from store import current_time


class CellPrepHttpTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.server = make_server(self.temp.name, 0, mobile_port=0)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.store = self.server.store

    def call(self, path, *, data=None, headers=None, mobile=False):
        if mobile:
            connection = http.client.HTTPSConnection('127.0.0.1', self.mobile_port,
                                                     context=self.trust, timeout=5)
        else:
            # Starting sharing generates a fresh certificate chain on the CI host.
            starting = path == '/api/sharing' and isinstance(data, dict) and data.get('action') == 'start'
            connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port,
                                                    timeout=30 if starting else 5)
        try:
            method = 'GET' if data is None else 'POST'
            body = json.dumps(data) if isinstance(data, dict) else data
            connection.request(method, path, body, {'Content-Type': 'application/json', **(headers or {})})
            response = connection.getresponse()
            raw = response.read()
            if response.getheader('Content-Type', '').startswith('application/json'):
                raw = json.loads(raw)
            return response.status, dict(response.getheaders()), raw
        finally:
            connection.close()

    def start_mobile(self):
        from ipaddress import ip_network
        address = '127.0.0.1'
        network = ip_network(address+'/32')
        interface = {'subnet':str(network), 'kind':'lan', 'label':'Test', 'interface':'loopback'}
        for fixture in (patch('mobile_access.lan_interfaces', return_value={address:interface}),
                        patch('mobile_access.tailscale_status', return_value={}),
                        patch('mobile_tls.NETWORKS', (network,))):
            fixture.start()
            self.addCleanup(fixture.stop)
        token = self.call('/api/sharing')[2]['token']
        status, _, sharing = self.call('/api/sharing', data={'action': 'start', 'address': address},
                                       headers={'X-Lab-Token': token})
        self.assertEqual(status, 200, sharing)
        self.mobile_origin = sharing['url']
        self.mobile_port = int(self.mobile_origin.rsplit(':', 1)[1])
        self.trust = ssl.create_default_context(cadata=self.call('/devices/ca.cer')[2])
        return sharing['code']

    def active_well(self):
        state = self.store.mutate('create', {'type': '24孔板', 'name': 'Cell Prep Fixture'}, 0)
        cid = state['containers'][0]['id']
        now = current_time().replace(tzinfo=None).isoformat(timespec='minutes')
        state = self.store.mutate('wells', {'id': cid, 'wells': ['A1'], 'patch': {
            'cell': 'Fixture Cells', 'kind': '细胞系', 'anchor': '传代', 'day0': now[:10],
        }}, state['revision'])
        return cid, now, state['revision']

    def test_portable_assets_mobile_and_desktop_without_database_access(self):
        self.start_mobile()
        self.store.state()
        types = {
            'index.html': 'text/html', 'style.css': 'text/css', 'engine.js': 'text/javascript',
            'presets.js': 'text/javascript', 'xlsx-writer.js': 'text/javascript',
            'qrcodegen.js': 'text/javascript', 'app.js': 'text/javascript',
            'bridge.js': 'text/javascript', 'manifest.webmanifest': 'application/manifest+json',
            'sw.js': 'text/javascript',
        }
        fixture = Path(self.temp.name, 'bundle')
        assets = fixture / 'static' / 'cell-prep'
        assets.mkdir(parents=True)
        for name in (*types, 'private.txt'):
            (assets / name).write_bytes(name.encode())
        with patch('server.ROOT', fixture), patch.object(self.store, 'connect', side_effect=AssertionError('database access')):
            for mobile in (False, True):
                with self.subTest(mobile=mobile):
                    status, headers, _ = self.call('/cell-prep', mobile=mobile)
                    self.assertIn(status, (301, 302, 307, 308))
                    self.assertEqual(headers['Location'], '/cell-prep/')
                    for route, name in [('/cell-prep/', 'index.html'), *(('/cell-prep/' + n, n) for n in types)]:
                        status, headers, body = self.call(route, mobile=mobile)
                        self.assertEqual(status, 200, route)
                        self.assertEqual(headers['Content-Type'].split(';')[0], types[name], route)
                        self.assertEqual(body, name.encode(), route)
                        self.assertEqual(headers.get('Service-Worker-Allowed'), '/cell-prep/' if name == 'sw.js' else None)
                    for route in ('private.txt', '../index.html', '%2e%2e%2findex.html', 'nested/app.js'):
                        self.assertEqual(self.call('/cell-prep/' + route, mobile=mobile)[0], 404)
        with patch.object(self.store, 'connect', side_effect=AssertionError('database access')):
            for mobile in (False, True):
                for size in (192, 512):
                    route = f'/cell-prep/icon-{size}.png'
                    with self.subTest(mobile=mobile, route=route):
                        status, headers, body = self.call(route, mobile=mobile)
                        self.assertEqual(status, 200)
                        self.assertEqual(headers['Content-Type'], 'image/png')
                        self.assertEqual(body[:8], b'\x89PNG\r\n\x1a\n')
                        self.assertEqual(body[12:16], b'IHDR')
                        self.assertEqual(struct.unpack('>II', body[16:24]), (size, size))
        self.assertIn(b'class="nav" href="/cell-prep/"', self.call('/')[2])
        self.assertIn(b'class="m-sheet-item" href="/cell-prep/"', self.call('/')[2])

    def test_count_activity_validates_target_revision_and_carries_details(self):
        cid, now, revision = self.active_well()
        status, _, source = self.call('/api/cell-prep/sources')
        self.assertEqual(status, 200, source)
        self.assertEqual(source['revision'], revision)
        self.assertEqual(source['containers'], [{'id': cid, 'name': 'Cell Prep Fixture', 'type': '24孔板',
                                                 'wells': [{'well': 'A1', 'cell': 'Fixture Cells'}]}])
        count = {'mode': 'concentration', 'coefficient': '1.25', 'exponent': '6', 'unit': 'cells/mL',
                 'volume_value': '2.5', 'volume_unit': 'mL', 'measured_at': now}
        payload = {'id': cid, 'wells': ['A1'], 'occurred_at': now, 'details': 'Cell Prep fixture', 'cell_count': count}
        request = {'action': 'activity', 'revision': revision, 'client_request_id': 'cell-prep-fixture',
                   'payload': {**payload, 'kind': 'count'}}
        token = {'X-Lab-Token': source['token'], 'X-Lab-Response': 'receipt'}
        self.assertEqual(self.call('/api/command', data=request)[0], 403)
        self.assertEqual(self.call('/api/command', data={**request, 'revision': revision - 1}, headers=token)[0], 409)
        bad_target = {**request, 'payload': {**request['payload'], 'wells': ['A2']}}
        self.assertEqual(self.call('/api/command', data=bad_target, headers=token)[0], 400)
        self.assertEqual(self.store.revision(), revision)
        status, _, receipt = self.call('/api/command', data=request, headers=token)
        self.assertEqual(status, 200, receipt)
        self.assertEqual(receipt, {'saved': True, 'revision': revision + 1, 'client_request_id': 'cell-prep-fixture'})
        self.assertEqual(self.call('/api/command', data=request, headers=token)[2], receipt)
        state = self.store.state()
        self.assertEqual(state['containers'][0]['wells']['A1']['cell_count'], count)
        self.assertEqual(state['revision'], revision + 1)
        activities = self.call('/api/activities?container=' + cid)[2]
        saved = [a for a in activities if a['title'] == '细胞计数']
        self.assertEqual(len(saved), 1)
        self.assertIn('Cell Prep fixture', saved[0]['summary'])
        self.assertEqual(saved[0]['occurred_at'], now)

    def test_flow_projection_preserves_observed_percentages_and_filters_other_metrics(self):
        state = self.store.mutate('lab_record_save', {
            'type': 'flow', 'variant': 'assay', 'title': 'Fixture Flow', 'record_date': current_time().date().isoformat(),
            'tables': {'results': [
                {'sample': 'sample A', 'population': 'Marker+', 'metric': '阳性率', 'value': '0', 'unit': '%'},
                {'sample': 'sample B', 'population': 'Marker+', 'metric': 'positive fraction', 'value': '38.2', 'unit': '%'},
                {'sample': 'sample C', 'population': 'Marker+', 'metric': 'viability', 'value': '98', 'unit': '%'},
                {'sample': 'sample D', 'population': 'Marker+', 'metric': 'MFI', 'value': '20', 'unit': 'AU'},
                {'sample': 'sample E', 'population': 'Marker+', 'metric': 'Frequency of Parent', 'value': '14', 'unit': '%'},
                {'sample': 'sample F', 'population': 'Single Cells', 'metric': 'Frequency of Parent', 'value': '68', 'unit': '%'},
            ]},
        }, 0)
        flow_id = state['lab_records'][0]['id']
        status, _, listing = self.call('/api/cell-prep/flow')
        self.assertEqual(status, 200, listing)
        self.assertEqual(listing['records'], [{'id': flow_id, 'title': 'Fixture Flow',
                                              'date': current_time().date().isoformat(), 'variant': 'assay'}])
        status, _, result = self.call('/api/cell-prep/flow?' + urlencode({'record_id': flow_id}))
        self.assertEqual(status, 200, result)
        self.assertEqual([r['percent'] for r in result['results']], [0, 38.2, 14])
        self.assertIn('sample B', result['results'][1]['label'])
        self.assertIn('Marker+', result['results'][1]['label'])
        self.assertEqual(self.call('/api/cell-prep/flow?record_id=OTHER-123')[0], 400)

    def test_sorting_distinguishes_positive_gate_percentage_from_purity(self):
        state = self.store.mutate('lab_record_save', {
            'type': 'flow', 'variant': 'sorting', 'title': 'Fixture Sort', 'record_date': current_time().date().isoformat(),
            'tables': {'samples': [
                {'sample': 'sample A', 'population': 'Marker+', 'gate_percent': '26', 'purity': '98'},
                {'sample': 'sample B', 'population': 'Single Cells', 'gate_percent': '66'},
                {'sample': 'sample C', 'population': 'Marker+', 'purity': '99'},
            ]},
        }, 0)
        flow_id = state['lab_records'][0]['id']
        _, _, result = self.call('/api/cell-prep/flow?' + urlencode({'record_id': flow_id}))
        self.assertEqual([r['percent'] for r in result['results']], [26])
        self.assertIn('目标门占比', result['results'][0]['label'])

    def test_mobile_bridge_requires_pairing_and_origin_for_count_writes(self):
        cid, now, revision = self.active_well()
        code = self.start_mobile()
        self.assertEqual(self.call('/api/cell-prep/sources', mobile=True)[0], 401)
        self.assertEqual(self.call('/api/cell-prep/flow?record_id=FLOW-123', mobile=True)[0], 401)
        _, pairing, _ = self.call('/pair', data=urlencode({'name': 'Fixture tablet', 'code': code}),
                                  mobile=True, headers={'Origin': self.mobile_origin,
                                                        'Content-Type': 'application/x-www-form-urlencoded'})
        cookie = pairing['Set-Cookie'].split(';')[0]
        status, _, source = self.call('/api/cell-prep/sources', mobile=True, headers={'Cookie': cookie})
        self.assertEqual(status, 200, source)
        headers = {'Cookie': cookie, 'X-Lab-Token': source['token'], 'X-Lab-Response': 'receipt'}
        request = {'action': 'activity', 'revision': revision, 'client_request_id': 'cell-prep-mobile-fixture', 'payload': {
            'id': cid, 'kind': 'count', 'wells': ['A1'], 'occurred_at': now, 'details': 'Cell Prep mobile fixture',
            'cell_count': {'mode': 'concentration', 'coefficient': '1.25', 'exponent': '6', 'unit': 'cells/mL',
                           'volume_value': '', 'volume_unit': '', 'measured_at': now},
        }}
        self.assertEqual(self.call('/api/command', data=request, mobile=True, headers=headers)[0], 403)
        self.assertEqual(self.call('/api/command', data=request, mobile=True,
                                   headers={**headers, 'Origin': self.mobile_origin})[0], 200)


if __name__ == '__main__':
    unittest.main()
