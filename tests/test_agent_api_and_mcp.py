"""Tests for /api/v1 Agent API, runtime.json discovery, sidecar lifecycle, and stdio MCP Server."""
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

_DIRECT = build_opener(ProxyHandler({}))
import zipfile

import sys
from pathlib import Path
APP_DIR = Path(__file__).resolve().parents[1] / 'app'
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from agent_api import build_workbuddy_mcp_config, discover_runtime, runtime_file_path
from server import make_server
from platform_config import TZ
from mcp.lab_note_mcp import LabNoteClient

ROOT = APP_DIR


class AgentApiAndMcpTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.tmp.name)
        self.server = make_server(self.data_dir, 0)
        self.port = self.server.server_address[1]
        self.base = f'http://127.0.0.1:{self.port}'
        self.token = self.server.api_token
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        now = datetime.now(TZ).replace(tzinfo=None, second=0, microsecond=0)
        self.today = now.date().isoformat()
        self.earlier = (now - timedelta(days=5)).isoformat(timespec='minutes')
        self.at = (now - timedelta(minutes=10)).isoformat(timespec='minutes')

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.tmp.cleanup()

    def req(self, method, path, body=None, *, token=None, use_bearer=False):
        headers = {'Accept': 'application/json'}
        tok = self.token if token is None else token
        if tok:
            headers['Authorization' if use_bearer else 'X-Lab-Token'] = f'Bearer {tok}' if use_bearer else tok
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode('utf-8')
            headers['Content-Type'] = 'application/json'
        req = Request(self.base + path, data=data, headers=headers, method=method)
        with _DIRECT.open(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode('utf-8'))

    def test_batch_tools_context_preview_offer_and_confirmed_commit(self):
        store = self.server.store
        state = store.mutate('create', {'type': '6孔板', 'name': 'Batch fixture'}, 0)
        cid = state['containers'][0]['id']
        state = store.mutate('wells', {'id': cid, 'wells': ['A1', 'A2'], 'patch': {
            'cell': 'Fixture', 'kind': '细胞系', 'day0': self.earlier[:10], 'anchor': '复苏',
        }}, state['revision'])
        state = store.mutate('well_group_save', {'id': cid, 'wells': ['A1', 'A2'], 'name': 'Group A'}, state['revision'])
        state = store.mutate('lab_record_save', {'type': 'transwell', 'variant': 'assay',
            'title': 'Batch record fixture', 'record_date': self.today}, state['revision'])
        rid = state['lab_records'][0]['id']
        client = LabNoteClient(url=self.base, token=self.token)
        context = client.dispatch_tool('lab_note_batch_context', {
            'container_ids': [cid, cid.lower()], 'record_ids': [rid],
        })
        self.assertEqual(context['revision'], state['revision'])
        self.assertEqual(context['missing_container_ids'], [cid.lower()])
        self.assertEqual(context['containers'][0]['active_well_ids'], ['A1', 'A2'])
        self.assertEqual(context['containers'][0]['well_groups'][0]['wells'], ['A1', 'A2'])
        self.assertEqual(context['records'][0]['version'], state['lab_records'][0]['version'])
        self.assertNotIn('tables', context['records'][0])
        with self.assertRaises(HTTPError) as error:
            self.req('POST', '/api/v1/actions/batch-context', {'container_ids': [str(i) for i in range(31)]})
        self.assertEqual(error.exception.code, 400)

        draft = {'revision': context['revision'], 'items': [{'action': 'check', 'payload': {'id': cid}}]}
        preview = client.dispatch_tool('lab_note_batch_preview', draft)
        self.assertEqual(preview['changes'][0]['target_id'], cid)
        offer = client.dispatch_tool('lab_note_offer_draft', draft)
        self.assertTrue(offer['offered'])
        self.assertTrue(offer['offer_id'])
        self.assertEqual(offer['revision'], draft['revision'])
        self.assertEqual(store.state(), state)
        commit = {**draft, 'ticket': preview['ticket'], 'confirmed': True, 'client_request_id': 'agent-batch-fixture'}
        with self.assertRaises(HTTPError) as error:
            self.req('POST', '/api/v1/actions/batch-commit', commit, token='')
        self.assertEqual(error.exception.code, 403)
        bad_requests = [
            {**commit, 'confirmed': 1},
            {**commit, 'revision': None},
            {**commit, 'client_request_id': ' '},
            {**commit, 'items': [{'action': 'rename', 'payload': {'id': cid, 'name': 'Different'}}]},
        ]
        for bad in bad_requests:
            with self.subTest(keys=bad.keys()), self.assertRaises(HTTPError) as error:
                self.req('POST', '/api/v1/actions/batch-commit', bad)
            self.assertEqual(error.exception.code, 400)
        self.assertEqual(store.state(), state)

        receipt = client.dispatch_tool('lab_note_batch_commit', commit)
        self.assertEqual(receipt, {'ok': True, 'action': 'batch_commit', 'revision': draft['revision'] + 1,
                                   'client_request_id': 'agent-batch-fixture', 'item_count': 1})
        self.assertEqual(store.state()['containers'][0]['checked_date'], self.today)
        self.assertEqual(client.dispatch_tool('lab_note_batch_commit', commit), receipt)
        events = store.event_feed(actor='agent')['items']
        self.assertEqual([event['entry']['action'] for event in events], ['batch_commit'])
        with self.assertRaises(HTTPError) as error:
            self.req('POST', '/api/v1/actions/batch-commit', {**commit, 'client_request_id': 'other-batch'})
        self.assertEqual(error.exception.code, 409)
        with self.assertRaises(HTTPError) as error:
            self.req('POST', '/api/v1/actions/batch-preview', draft)
        self.assertEqual(error.exception.code, 409)
        self.assertEqual(store.revision(), receipt['revision'])

    def test_runtime_json_lifecycle_and_auth_guards(self):
        rf = runtime_file_path(self.data_dir)
        self.assertTrue(rf.is_file())
        if os.name != 'nt':
            mode = stat.S_IMODE(rf.stat().st_mode)
            self.assertEqual(mode, 0o600)
        found = discover_runtime(self.data_dir)
        self.assertIsNotNone(found)
        self.assertEqual(found['port'], self.port)
        self.assertEqual(found['token'], self.token)

        # Missing token rejected with 401 on /api/v1/health
        with self.assertRaises(HTTPError) as ctx:
            self.req('GET', '/api/v1/health', token='')
        self.assertEqual(ctx.exception.code, 401)

        # Bearer token works cleanly
        status, health = self.req('GET', '/api/v1/health', use_bearer=True)
        self.assertEqual(status, 200)
        self.assertTrue(health['ok'])
        self.assertEqual(health['today'], self.today)
        self.assertEqual(health['pid'], os.getpid())
        self.assertEqual(health['data_dir'], str(self.data_dir.resolve()))
        self.assertEqual(health['backup_dir'], str(self.server.store.backup_dir()))
        self.assertEqual(health['install_dir'], str(ROOT.parent))

        with self.assertRaises(HTTPError) as ctx:
            self.req('GET', '/api/mcp-config', token='')
        self.assertEqual(ctx.exception.code, 401)

        # /api/mcp-config returns copyable JSON pointing to lab_note_mcp.py
        status, cfg = self.req('GET', '/api/mcp-config')
        self.assertEqual(status, 200)
        parsed = json.loads(cfg['json'])
        self.assertIn('lab-note', parsed['mcpServers'])
        self.assertTrue(parsed['mcpServers']['lab-note']['args'][0].endswith('lab_note_mcp.py'))

    def test_mobile_rejects_agent_routes_even_without_pairing(self):
        handler = self.server.RequestHandlerClass
        # Exercise the exact desktop handler with its mobile listener property;
        # network binding/TLS is separately covered by mobile_access tests.
        with patch.object(handler, 'mobile', property(lambda self: True)), \
                patch.object(handler, 'valid_host', return_value=True):
            for path in ('/api/v1/health', '/api/v1/today', '/api/mcp-config'):
                with self.subTest(path=path), self.assertRaises(HTTPError) as ctx:
                    self.req('GET', path)
                self.assertEqual(ctx.exception.code, 403)
            self.server.origin = self.base
            with self.assertRaises(HTTPError) as ctx:
                self.req('POST', '/api/v1/actions/undo', {})
            self.assertEqual(ctx.exception.code, 403)

    def test_v1_read_write_risk_guard_word_export_and_undo(self):
        # Seed a container and a 5x5 cryo box via standard store.mutate
        rev = self.server.store.state()['revision']
        st = self.server.store.mutate('create', {'name': 'HEK293T 主瓶', 'type': 'T75', 'location': '培养箱 1'}, rev)
        cid = st['containers'][-1]['id']
        st = self.server.store.mutate('wells', {
            'id': cid, 'wells': ['培养瓶'],
            'patch': {'cell': 'HEK293T', 'kind': '细胞系', 'day0': self.earlier[:10], 'anchor': '传代'}
        }, st['revision'])
        st = self.server.store.mutate('cryo_setup_preset', {
            'device_name': '液氮罐 1', 'device_kind': 'ln2', 'use_rack': True,
            'rack_name': '1 号吊', 'box_count': 1, 'rows': 5, 'cols': 5, 'numbering': 'alpha'
        }, st['revision'])
        box_id = st['cryo_storage']['boxes'][0]['id']

        # Read endpoints
        _, today = self.req('GET', '/api/v1/today')
        self.assertEqual(len(today['pending_checks']), 1)
        self.assertEqual(today['pending_checks'][0]['id'], cid)

        _, c_list = self.req('GET', '/api/v1/containers?q=HEK293T')
        self.assertEqual(c_list['total'], 1)
        self.assertEqual(c_list['containers'][0]['cells'], ['HEK293T'])

        # Controlled write: topup + auto daily check
        _, chk = self.req('POST', '/api/v1/actions/culture-check', {
            'container_id': cid, 'mode': 'topup', 'volume_value': '2', 'volume_unit': 'mL',
            'details': '补加新鲜 DMEM', 'occurred_at': self.at, 'confirm_checked': True
        })
        self.assertTrue(chk['ok'])
        _, today2 = self.req('GET', '/api/v1/today')
        self.assertEqual(len(today2['pending_checks']), 0)
        self.assertEqual(len(today2['checked_today']), 1)

        # Controlled write: cryo_store with genetic modification -> Plan A WT guard strips WT!
        _, stored = self.req('POST', '/api/v1/actions/cryo-store', {
            'name': 'T98G-CAR', 'vials': 3, 'at': self.earlier,
            'special_treatments': ['WT', 'CD7 KO'], 'resistance_tags': ['-Puro'],
            'storage_stage': 'stored',
            'placements': [
                {'box_id': box_id, 'slot': 'A1'},
                {'box_id': box_id, 'slot': 'A2'},
                {'box_id': box_id, 'slot': 'A3'},
            ]
        })
        self.assertTrue(stored['ok'])
        self.assertEqual(stored['special_treatments'], ['CD7 KO'])
        lot_id = stored['batch_id']

        # Cryo search & summary
        _, summary = self.req('GET', '/api/v1/cryo/summary')
        self.assertEqual(summary['boxes'][0]['occupied_slots'], 3)
        _, found = self.req('GET', '/api/v1/cryo/search?q=T98G-CAR&resistance=-Puro')
        self.assertEqual(found['total'], 1)
        self.assertEqual(len(found['batches'][0]['slots']), 3)

        # Trigger 2 contaminations -> RED flag -> v1 cryo-withdraw MUST reject without ack_risk=True
        for slot in ('A1', 'A2'):
            st_cur = self.server.store.state()
            st_w = self.server.store.mutate('cryo_withdraw_vials', {
                'lot_id': lot_id, 'mode': 'take', 'at': self.at, 'vials': 1,
                'slots': [{'box_id': box_id, 'slot': slot}]
            }, st_cur['revision'])
            wid = st_w['frozen_withdrawals'][-1]['id']
            self.server.store.mutate('cryo_mark_contamination', {
                'withdrawal_id': wid, 'at': self.at, 'kind': '支原体', 'notes': '检测阳性'
            }, st_w['revision'])

        with self.assertRaises(HTTPError) as ctx:
            self.req('POST', '/api/v1/actions/cryo-withdraw', {
                'lot_id': lot_id, 'mode': 'take', 'vials': 1,
                'slots': [{'box_id': box_id, 'slot': 'A3'}]
            })
        self.assertEqual(ctx.exception.code, 400)

        # With explicit ack_risk=True -> succeeds
        _, wd = self.req('POST', '/api/v1/actions/cryo-withdraw', {
            'lot_id': lot_id, 'mode': 'take', 'vials': 1,
            'slots': [{'box_id': box_id, 'slot': 'A3'}],
            'ack_risk': True, 'notes': '用户确认取出销毁验证'
        })
        self.assertTrue(wd['ok'])
        self.assertEqual(wd['contamination_warning']['level'], 'red')

        # Save experiment record draft + export Word + undo
        _, rec = self.req('POST', '/api/v1/actions/record-save', {
            'type': 'transwell', 'variant': 'assay', 'title': 'WorkBuddy 整理 Transwell 侵袭草稿',
            'notes': '待补充 24 h 结晶紫计数结果'
        })
        self.assertEqual(rec['status'], 'draft')
        rid = rec['record_id']

        _, recs = self.req('GET', '/api/v1/records?type=transwell')
        self.assertEqual(recs['total'], 1)
        _, detail = self.req('GET', f'/api/v1/records/{rid}')
        self.assertEqual(detail['record']['id'], rid)

        _, exported = self.req('POST', '/api/v1/actions/record-export-word', {'record_id': rid})
        self.assertTrue(exported['ok'])
        out_path = Path(exported['file_path'])
        self.assertTrue(out_path.is_file())
        with zipfile.ZipFile(out_path) as zf:
            self.assertIn('word/document.xml', zf.namelist())

        # Undo last action (word_issue) succeeds cleanly
        _, undone = self.req('POST', '/api/v1/actions/undo', {})
        self.assertTrue(undone['ok'])

    def test_mcp_stdio_jsonrpc_end_to_end_and_sidecar_flags(self):
        # 1. End-to-end stdio JSON-RPC 2.0 against running test server via runtime.json discovery!
        mcp_script = ROOT / 'mcp' / 'lab_note_mcp.py'
        env = dict(os.environ, LAB_NOTE_DATA_DIR=str(self.data_dir))
        proc = subprocess.Popen(
            [sys.executable, str(mcp_script)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, env=env, cwd=str(ROOT),
        )
        try:
            def rpc(obj):
                proc.stdin.write(json.dumps(obj, ensure_ascii=False) + '\n')
                proc.stdin.flush()
                if 'id' in obj:
                    line = proc.stdout.readline()
                    if not line:
                        self.fail(f'MCP closed early; stderr={proc.stderr.read()}')
                    return json.loads(line)
                return None

            init = rpc({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2024-11-05'}})
            self.assertEqual(init['result']['serverInfo']['name'], 'lab-note-mcp')
            rpc({'jsonrpc': '2.0', 'method': 'notifications/initialized'})

            listed = rpc({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'})
            names = [t['name'] for t in listed['result']['tools']]
            self.assertEqual(len(names), 16)
            self.assertTrue({'lab_note_batch_context', 'lab_note_batch_preview',
                             'lab_note_offer_draft', 'lab_note_batch_commit'}.issubset(names))
            self.assertIn('lab_note_search_cryo', names)
            self.assertIn('lab_note_export_word', names)

            today_call = rpc({'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                              'params': {'name': 'lab_note_today_summary', 'arguments': {}}})
            self.assertFalse(today_call['result']['isError'])
            today_data = json.loads(today_call['result']['content'][0]['text'])
            self.assertEqual(today_data['today'], self.today)

            # Write via MCP + undo via MCP
            store_call = rpc({'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call',
                              'params': {'name': 'lab_note_cryo_store', 'arguments': {
                                  'name': 'MCP-Test-Sample', 'vials': 1, 'sample_category': 'protein',
                                  'specimen_type': '肿瘤总蛋白', 'source_subject': 'PT-999',
                                  'storage_stage': 'unassigned'
                              }}})
            self.assertFalse(store_call['result']['isError'])
            stored_data = json.loads(store_call['result']['content'][0]['text'])
            self.assertEqual(stored_data['sample_category'], 'protein')

            search_call = rpc({'jsonrpc': '2.0', 'id': 5, 'method': 'tools/call',
                               'params': {'name': 'lab_note_search_cryo', 'arguments': {'query': 'PT-999'}}})
            self.assertFalse(search_call['result']['isError'])
            search_data = json.loads(search_call['result']['content'][0]['text'])
            self.assertEqual(search_data['total'], 1)

            undo_call = rpc({'jsonrpc': '2.0', 'id': 6, 'method': 'tools/call',
                             'params': {'name': 'lab_note_undo_last', 'arguments': {}}})
            self.assertFalse(undo_call['result']['isError'])
            self.assertEqual(len(self.server.store.state().get('frozen_batches', [])), 0)
        finally:
            proc.stdin.close()
            proc.wait(timeout=5)
            proc.stdout.close()
            proc.stderr.close()

        # 2. Verify Tauri sidecar contract: --ready-json & --shutdown-on-stdin-eof
        with tempfile.TemporaryDirectory() as sidecar_dir:
            sp = subprocess.Popen(
                [sys.executable, str(ROOT / 'server.py'), '--port', '0', '--data-dir', sidecar_dir,
                 '--ready-json', '--shutdown-on-stdin-eof'],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, cwd=str(ROOT),
            )
            try:
                ready_line = sp.stdout.readline().strip()
                ready = json.loads(ready_line)
                self.assertTrue(ready['ready'])
                self.assertTrue(ready['url'].startswith('http://127.0.0.1:'))
                self.assertTrue((Path(sidecar_dir) / 'runtime.json').is_file())
            finally:
                sp.stdin.close()
                rc = sp.wait(timeout=8)
                sp.stdout.close()
                sp.stderr.close()
            self.assertEqual(rc, 0)
            self.assertFalse((Path(sidecar_dir) / 'runtime.json').exists())

    def test_public_agent_zip_is_reproducible_and_connects_from_another_directory(self):
        import hashlib
        import runpy

        repo = ROOT.parent
        public = repo / 'docs/downloads'
        builder = runpy.run_path(str(repo / 'scripts/build_workbuddy_skill.py'))['build_skill_package']
        with tempfile.TemporaryDirectory() as tmp:
            build_dir = Path(tmp) / 'build'
            archive, meta = builder(build_dir, root=repo, edition='agent')
            self.assertEqual(archive.read_bytes(), (public / meta['zip_file']).read_bytes())
            self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(), meta['sha256'])
            self.assertEqual(meta, json.loads((public / 'agent-skill.json').read_bytes()))
            # A user extracting into a client's skill directory should get one discoverable skill.
            installed = Path(tmp) / 'local project' / '.agents' / 'skills' / 'lab-note'
            with zipfile.ZipFile(archive) as z:
                self.assertCountEqual(z.namelist(), ['SKILL.md', 'scripts/lab_note_cli.py',
                                                    'references/clients.md', 'references/mcp-config.example.json'])
                self.assertEqual(z.read('SKILL.md'), (public / meta['skill_md_file']).read_bytes().replace(b'\r\n', b'\n'))
                z.extractall(installed)
            # Use the interpreter supplied by the workbench, with the script path from the ZIP.
            _, info = self.req('GET', '/api/mcp-config')
            entry = info['config']['mcpServers']['lab-note']
            for cmd in ('health', 'today'):
                result = subprocess.run([entry['command'], '-B', str(installed / 'scripts/lab_note_cli.py'), cmd],
                                        cwd=tmp, env={**os.environ, **entry['env']},
                                        check=True, capture_output=True, text=True, timeout=15)
                output = json.loads(result.stdout)
                if cmd == 'health':
                    self.assertTrue(output['ok'])
                    self.assertEqual(Path(output['data_dir']), self.data_dir.resolve())
                else:
                    self.assertEqual(output['today'], self.today)
            self.assertEqual(self.server.store.state()['revision'], 0)

    def test_workbuddy_skill_zip_and_zero_dep_cli_end_to_end(self):
        import importlib.util
        builder_path = ROOT.parent / 'scripts' / 'build_workbuddy_skill.py'
        spec = importlib.util.spec_from_file_location('build_workbuddy_skill', builder_path)
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)

        with tempfile.TemporaryDirectory() as out_tmp:
            zip_path, meta = builder.build_skill_package(Path(out_tmp), root=ROOT.parent)
            self.assertTrue(zip_path.is_file())
            with zipfile.ZipFile(zip_path) as archive:
                names = archive.namelist()
                # WorkBuddy requires SKILL.md directly at archive root with no wrapper directory.
                self.assertIn('SKILL.md', names)
                self.assertIn('scripts/lab_note_cli.py', names)
                self.assertTrue(all(not n.startswith('lab-note-skill/') for n in names))
                extracted = Path(out_tmp) / 'unpacked'
                archive.extractall(extracted)

            cli = extracted / 'scripts' / 'lab_note_cli.py'
            env = dict(os.environ, LAB_NOTE_DATA_DIR=str(self.data_dir))
            def run_cli(*args):
                proc = subprocess.run(
                    [sys.executable, '-B', str(cli), *args],
                    capture_output=True, text=True, env=env, timeout=15,
                )
                return proc.returncode, proc.stdout, proc.stderr

            rc, out, err = run_cli('health')
            self.assertEqual(rc, 0, err)
            self.assertTrue(json.loads(out)['ok'])

            rc, out, err = run_cli('today')
            self.assertEqual(rc, 0, err)
            self.assertEqual(json.loads(out)['today'], self.today)

            rc, out, err = run_cli('cryo-store', '--json', json.dumps({
                'name': 'CLI-Skill-Test', 'vials': 1, 'sample_category': 'protein',
                'specimen_type': '肿瘤总蛋白', 'storage_stage': 'unassigned'
            }, ensure_ascii=False))
            self.assertEqual(rc, 0, err)
            self.assertEqual(json.loads(out)['sample_category'], 'protein')

            rc, out, err = run_cli('cryo-search', '--query', 'CLI-Skill-Test')
            self.assertEqual(rc, 0, err)
            self.assertEqual(json.loads(out)['total'], 1)

            rc, out, err = run_cli('undo')
            self.assertEqual(rc, 0, err)
            self.assertTrue(json.loads(out)['ok'])
            self.assertEqual(len(self.server.store.state().get('frozen_batches', [])), 0)


if __name__ == '__main__':
    unittest.main()
