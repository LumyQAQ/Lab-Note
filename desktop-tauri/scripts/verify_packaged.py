#!/usr/bin/env python3
"""Validate installed resources using their own Python and real native executable.

All validation records are synthetic and live in temporary directories. No user
profile/data paths are consulted. Run against an extracted DMG or installed NSIS.
"""
import argparse
import ctypes
import gzip
import hashlib
import json
import os
from pathlib import Path
import queue
import re
import runpy
import struct
import subprocess
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.request
import zipfile
import zlib

ROOT = Path(__file__).resolve().parents[2]
DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_DIAGNOSTIC_SECRETS = set()


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def clean_env():
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1', PYTHONUTF8='1', PYTHONNOUSERSITE='1')
    env.pop('PYTHONHOME', None)
    env.pop('PYTHONPATH', None)
    return env


def alive(pid):
    if os.name == 'nt':
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.restype = ctypes.c_void_p
        kernel.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
        kernel.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        status = ctypes.c_ulong()
        try:
            require(kernel.GetExitCodeProcess(handle, ctypes.byref(status)), 'Cannot inspect process')
            return status.value == 259
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def readline_with_timeout(stream, timeout=30):
    result = queue.Queue()
    threading.Thread(target=lambda: result.put(stream.readline()), daemon=True).start()
    try:
        line = result.get(timeout=timeout)
    except queue.Empty:
        raise AssertionError('Process failed to produce JSON before timeout') from None
    require(bool(line), 'Process closed stdout without JSON')
    return json.loads(line)


def stop(proc):
    if proc and proc.poll() is None:
        if proc.stdin:
            proc.stdin.close()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


def verify_resources(resources):
    files = [name for name in runpy.run_path(str(ROOT/'scripts/build_release.py'))['FILES']
             if name.startswith('app/') and name != 'app/mac_update.py']
    expected = set(files + ['VERSION', 'AUTHORS.md'])
    manifest = json.loads((resources/'PAYLOAD-SHA256.json').read_text(encoding='utf-8'))
    require(set(manifest) == expected, 'Payload manifest differs from public explicit allowlist')
    actual = {p.relative_to(resources).as_posix() for p in resources.rglob('*') if p.is_file()
              and 'runtime' not in p.relative_to(resources).parts[:1]}
    require(actual == expected | {'PAYLOAD-SHA256.json', 'RUNTIME-SOURCE.json'},
            f'Unreviewed/missing resource paths: {actual ^ (expected | {"PAYLOAD-SHA256.json", "RUNTIME-SOURCE.json"})}')
    for name, digest in manifest.items():
        require(hashlib.sha256((resources/name).read_bytes()).hexdigest() == digest, f'Corrupt asset: {name}')
        require(hashlib.sha256((ROOT/name).read_bytes()).hexdigest() == digest, f'Asset differs from release source: {name}')
    require(sum(name.endswith('.docx') for name in files) == 3, 'Expected three Word templates')
    lock = json.loads((resources/'RUNTIME-SOURCE.json').read_text())
    upstream = json.loads(Path(__file__).with_name('runtime-lock.json').read_text())[lock['target']]
    require(all(lock[k] == v for k, v in upstream.items()), 'Runtime provenance differs from lock')
    require((resources/'runtime'/lock['license']).is_file(), 'Missing Python license')
    python = resources/'runtime'/('python.exe' if os.name == 'nt' else 'bin/python3')
    subprocess.run([str(python), '-B', '-c', 'import sqlite3,ssl,zlib,ctypes,zoneinfo; print("embedded-runtime-ok")'],
                   check=True, env=clean_env(), timeout=30)
    return python, len(files)


def verify_backend(resources, python):
    with tempfile.TemporaryDirectory(prefix='labnote-package-backend-') as temporary:
        data = Path(temporary)
        env = dict(clean_env(), LAB_NOTE_DATA_DIR=str(data))
        backend = mcp = None
        try:
            backend = subprocess.Popen([str(python), '-B', str(resources/'app/server.py'),
                '--port', '0', '--data-dir', str(data), '--ready-json', '--shutdown-on-stdin-eof'],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', env=env, cwd=data)
            ready = readline_with_timeout(backend.stdout)
            require(ready['ready'] is True and ready['pid'] == backend.pid, 'Invalid ready JSON')
            require(ready['url'] == f'http://127.0.0.1:{ready["port"]}', 'Non-loopback backend')
            runtime = json.loads((data/'runtime.json').read_text())
            if runtime.get('token'):
                _DIAGNOSTIC_SECRETS.add(str(runtime['token']))
            require(runtime['pid'] == backend.pid, 'Wrong runtime PID')
            if os.name != 'nt':
                require((data/'runtime.json').stat().st_mode & 0o777 == 0o600, 'Runtime token permissions')
            try:
                DIRECT.open(ready['url']+'/api/v1/health', timeout=5)
                raise AssertionError('Agent endpoint accepted missing token')
            except urllib.error.HTTPError as exc:
                require(exc.code == 401, 'Wrong authentication rejection')
            mcp = subprocess.Popen([str(python), '-B', str(resources/'app/mcp/lab_note_mcp.py'), '--data-dir', str(data)],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', env=env, cwd=data)
            counter = 0
            def rpc(method, params=None):
                nonlocal counter
                counter += 1
                mcp.stdin.write(json.dumps({'jsonrpc':'2.0', 'id':counter, 'method':method, 'params':params or {}})+'\n')
                mcp.stdin.flush()
                response = readline_with_timeout(mcp.stdout)
                require(response.get('id') == counter and 'error' not in response, f'MCP RPC failed: {method}')
                return response['result']
            rpc('initialize', {'protocolVersion':'2024-11-05'})
            names = {tool['name'] for tool in rpc('tools/list')['tools']}
            require(len(names) == 16 and {'lab_note_search_cryo','lab_note_export_word'} <= names, 'MCP tool list mismatch')
            called = set()
            def call(name, args):
                called.add(name)
                result = rpc('tools/call', {'name':name, 'arguments':args})
                require(not result.get('isError'), f'MCP tool failed: {name}: {result}')
                return json.loads(result['content'][0]['text'])
            today = call('lab_note_today_summary', {})
            require(call('lab_note_list_containers', {})['total'] == 0, 'Packaged app is not blank')
            call('lab_note_cryo_summary', {})
            stored = call('lab_note_cryo_store', {'name':'Package smoke sample', 'vials':1, 'sample_category':'protein', 'storage_stage':'unassigned'})
            require(call('lab_note_search_cryo', {'query':'Package smoke sample'})['total'] == 1, 'MCP write/read failed')
            call('lab_note_cryo_withdraw', {'lot_id':stored['batch_id'], 'mode':'take', 'vials':1})
            call('lab_note_undo_last', {})
            require(call('lab_note_search_cryo', {'query':'Package smoke sample'})['total'] == 1, 'MCP undo failed')
            record = call('lab_note_save_record_draft', {'type':'transwell', 'variant':'assay', 'title':'Package synthetic record'})
            require(call('lab_note_list_records', {})['total'] == 1, 'MCP record list failed')
            call('lab_note_get_record', {'record_id':record['record_id']})
            exported = call('lab_note_export_word', {'record_id':record['record_id']})
            export = Path(exported['file_path']).resolve()
            require(data.resolve() in export.parents, 'Word export escaped temporary data directory')
            with zipfile.ZipFile(export) as docx:
                require('word/document.xml' in docx.namelist(), 'Invalid packaged Word export')
            # Seed a synthetic container through the public transaction endpoint.
            with DIRECT.open(ready['url']+'/api/state', timeout=5) as response:
                state = json.load(response)['state']
            def command(action, payload):
                nonlocal state
                request = urllib.request.Request(ready['url']+'/api/command',
                    data=json.dumps({'action':action, 'payload':payload, 'revision':state['revision']}).encode(),
                    headers={'Content-Type':'application/json', 'X-Lab-Token':runtime['token']})
                with DIRECT.open(request, timeout=10) as response:
                    state = json.load(response)['state']
            command('create', {'name':'Package synthetic culture', 'type':'T75', 'location':''})
            container = state['containers'][-1]['id']
            command('wells', {'id':container, 'wells':['培养瓶'], 'patch':{'cell':'Synthetic QA', 'kind':'细胞系', 'day0':today['today'], 'anchor':'传代'}})
            call('lab_note_log_culture_action', {'container_id':container, 'mode':'check'})
            context = call('lab_note_batch_context', {'container_ids': [container]})
            draft = {'revision': context['revision'], 'items': [{'action': 'check', 'payload': {'id': container}}]}
            preview = call('lab_note_batch_preview', draft)
            require(call('lab_note_offer_draft', draft)['offered'], 'Draft handoff failed')
            receipt = call('lab_note_batch_commit', {**draft, 'ticket': preview['ticket'],
                        'confirmed': True, 'client_request_id': 'packaged-batch-smoke'})
            require(receipt['ok'], 'Batch receipt missing')
            require(called == names, f'Untested MCP tools: {names-called}')
            # Exercise restore through the packaged backend, never a developer Python.
            def admin(path, body, mime='application/json'):
                request = urllib.request.Request(ready['url']+path,
                    data=body if isinstance(body, bytes) else json.dumps(body).encode(),
                    headers={'Content-Type':mime, 'X-Lab-Token':runtime['token']})
                try:
                    with DIRECT.open(request, timeout=30) as response:
                        return json.load(response)
                except urllib.error.HTTPError as error:
                    detail = json.load(error).get('error', str(error.code))
                    raise RuntimeError(f'{path}: {detail}') from None
            preferences = {'archive_enabled':False, 'archive_time':'03:30', 'update_check_enabled':False}
            configured = admin('/api/automation', preferences)
            require(all(configured['settings'][key] == value for key, value in preferences.items()), 'Packaged automation settings failed')
            with DIRECT.open(ready['url']+'/api/update-check?automatic=1', timeout=5) as response:
                require(json.load(response)['status'] == 'disabled', 'Automatic update opt-out ignored')
            backup = admin('/api/backup', {})
            with DIRECT.open(ready['url']+backup['url'], timeout=15) as response:
                archive = response.read()
            with DIRECT.open(ready['url']+'/api/state', timeout=5) as response:
                state = json.load(response)['state']
            original_names = [item['name'] for item in state['containers']]
            command('create', {'name':'Temporary culture replaced by import', 'type':'T75', 'location':''})
            preview = admin('/api/backup-import/preview', archive, 'application/zip')
            require(preview['summary']['containers'] == len(original_names), 'Import summary mismatch')
            restored = admin('/api/backup-import/commit', {'import_id':preview['import_id'],
                'revision':preview['current_revision'], 'confirm_replace':True})
            require(restored['imported'] and restored['recovery_backup'], 'Import recovery backup missing')
            with DIRECT.open(ready['url']+'/api/state', timeout=5) as response:
                imported = json.load(response)['state']
            require([item['name'] for item in imported['containers']] == original_names, 'Packaged import did not restore records')
            require(imported['revision'] > state['revision'], 'Import failed to invalidate stale clients')
            with DIRECT.open(ready['url']+'/api/automation', timeout=5) as response:
                settings = json.load(response)['settings']
            require(all(settings[key] == value for key,value in preferences.items()), 'Import overwrote local automation preferences')
            # Verify v1.8.0-v1.8.3 rollup features inside the packaged runtime:
            # 1) 4-palette theme stylesheet
            with DIRECT.open(ready['url']+'/theme-palettes.css', timeout=5) as response:
                palette_css = response.read().decode('utf-8')
            require(all(name in palette_css for name in ('sea-glass', 'rose-gold', 'desert-sand')), '4-palette CSS missing')
            # 2) Gzip-negotiated workspace state
            gzip_req = urllib.request.Request(ready['url']+'/api/state', headers={'Accept-Encoding': 'gzip'})
            with DIRECT.open(gzip_req, timeout=5) as response:
                require(response.headers.get('Content-Encoding') == 'gzip', 'Gzip response missing for /api/state')
                gz_state = json.loads(gzip.decompress(response.read()).decode('utf-8'))
            require('state' in gz_state and 'workday' in gz_state, 'Gzip /api/state payload incomplete')
            # 3) Searchable paged history feed
            with DIRECT.open(ready['url']+'/api/events?mode=feed&limit=10', timeout=5) as response:
                feed = json.load(response)
            require(isinstance(feed.get('items'), list) and 'has_more' in feed, 'Paged events feed failed')
            # 4) Visual animal room & colony (validates bundled Shanghai.tzif timezone on Windows & macOS)
            with DIRECT.open(ready['url']+'/api/animal-room', timeout=5) as response:
                room = json.load(response)
            require('cages' in room and 'colony' in room and bool(room.get('today')), 'Animal room API failed')
            # 5) Gel image attachment upload & immutable retrieval
            def _png_chunk(kind, payload):
                return struct.pack('>I', len(payload)) + kind + payload + struct.pack('>I', zlib.crc32(kind + payload) & 0xffffffff)
            png_blob = (b'\x89PNG\r\n\x1a\n'
                        + _png_chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0))
                        + _png_chunk(b'IDAT', zlib.compress(b'\x00\x52\x88\x70'))
                        + _png_chunk(b'IEND', b''))
            uploaded = admin('/api/lab-attachments', png_blob, 'image/png')
            require(uploaded.get('id') == hashlib.sha256(png_blob).hexdigest() and uploaded.get('width') == 1, 'Gel attachment upload failed')
            with DIRECT.open(ready['url']+'/api/lab-attachments/'+uploaded['id'], timeout=5) as response:
                require(response.headers.get_content_type() == 'image/png', 'Gel attachment MIME mismatch')
                require(response.read() == png_blob, 'Gel attachment download mismatch')
            mcp.stdin.close()
            require(mcp.wait(timeout=5) == 0, 'MCP EOF failed')
            backend.stdin.close()
            require(backend.wait(timeout=5) == 0, 'Backend EOF failed')
            require(not (data/'runtime.json').exists(), 'Stale runtime.json after EOF')
            require(not alive(backend.pid) and not alive(mcp.pid), 'Zombie backend/MCP')
        finally:
            stop(mcp)
            stop(backend)
    return {'automation_settings':True, 'automatic_update_optout':True, 'backup_import':True, 'cold_start':True, 'mcp_tools':len(names), 'mcp_tools_exercised':len(called), 'word_export':True, 'mcp_read_write_undo':True, 'stdin_eof':True, 'runtime_cleanup':True, 'theme_palettes':True, 'gzip_state':True, 'events_feed':True, 'animal_room':True, 'gel_attachment':True}


def verify_native(executable):
    with tempfile.TemporaryDirectory(prefix='labnote-native-smoke-') as temporary:
        data = Path(temporary)
        proc = second = None
        try:
            proc = subprocess.Popen([str(executable), '--smoke-test', '--data-dir', str(data)], env=clean_env(), cwd=data)
            deadline = time.monotonic() + 45
            while not (data/'runtime.json').exists():
                require(proc.poll() is None and time.monotonic() < deadline, 'Native app failed before backend ready')
                time.sleep(.05)
            runtime = json.loads((data/'runtime.json').read_text())
            if runtime.get('token'):
                _DIAGNOSTIC_SECRETS.add(str(runtime['token']))
            second = subprocess.Popen([str(executable), '--data-dir', str(data)], env=clean_env(), cwd=data)
            require(second.wait(timeout=10) == 0, 'Second instance did not focus existing process')
            if (data/'runtime.json').exists():
                require(json.loads((data/'runtime.json').read_text())['pid'] == runtime['pid'], 'Second backend was started')
            require(proc.wait(timeout=60) == 0, 'Native smoke test failed')
            report = json.loads((data/'desktop-smoke.json').read_text())
            require(report.get('ok') is True, f'Native smoke report failed: {report}')
            require(all(report.get(key) is True for key in ('webview_loaded', 'tray_created', 'runtime_removed', 'updater_bridge')), 'Native UI/tray/updater/runtime cleanup validation failed')
            require(report.get('second_instances', 0) >= 1, 'Single-instance focus callback was not reached')
            require(report.get('forced') is False and report.get('reaped') is True, 'Native backend needed forced termination')
            require(not (data/'runtime.json').exists(), 'Native exit left runtime.json')
            require(not alive(runtime['pid']), 'Native exit left backend process')
            return {'native':report, 'single_instance':True, 'no_zombie':True}
        finally:
            stop(second)
            stop(proc)


def safe_diagnostic(text):
    """Remove runtime secrets from diagnostics without inspecting user data."""
    for secret in _DIAGNOSTIC_SECRETS:
        text = text.replace(secret, '[REDACTED]')
    text = re.sub(r"(?i)(authorization[\"']?\s*[:=]\s*[\"']?bearer\s+)[^\"'\s,}]+", r"\1[REDACTED]", text)
    text = re.sub(r"(?i)((?:x-lab-token|lab_note_token|token)[\"']?\s*[:=]\s*[\"']?)[^\"'\s,}]+", r"\1[REDACTED]", text)
    return text


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--resources', required=True, type=Path)
    parser.add_argument('--executable', type=Path)
    parser.add_argument('--report', required=True, type=Path)
    args = parser.parse_args()
    phase = 'resources'
    try:
        resources = args.resources.resolve()
        python, count = verify_resources(resources)
        phase = 'backend'
        result = {'public_app_files':count, 'resources':str(resources), **verify_backend(resources, python)}
        if args.executable:
            phase = 'native'
            result.update(verify_native(args.executable.resolve()))
        phase = 'report'
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(result, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        print(json.dumps(result, ensure_ascii=False))
    except Exception as error:
        # The existing always-upload *smoke.json evidence includes failures too.
        # format_exc includes stack frames but never dumps locals/runtime.json.
        detail = safe_diagnostic(traceback.format_exc())
        failure = {'ok':False, 'phase':phase, 'error':safe_diagnostic(str(error)), 'traceback':detail}
        try:
            args.report.parent.mkdir(parents=True, exist_ok=True)
            args.report.write_text(json.dumps(failure, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        except OSError:
            # An unwritable report path must not hide the original CI failure.
            pass
        annotation = '\n'.join(detail.splitlines()[-70:])[-24000:]
        annotation = annotation.replace('%', '%25').replace('\r', '%0D').replace('\n', '%0A')
        print(f'::error title=Packaged verification failed ({phase})::{annotation}', flush=True)
        # Suppress an unsanitized duplicate exception message on stderr.
        raise RuntimeError(f'Packaged verification failed ({phase}): {safe_diagnostic(str(error))}') from None


if __name__ == '__main__':
    main()
