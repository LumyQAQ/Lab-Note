"""Regression coverage for local-only MCP discovery and sidecar ownership."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch, Mock
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

APP = Path(__file__).resolve().parents[1] / 'app'
sys.path.insert(0, str(APP))
import agent_api
from mcp.lab_note_mcp import LabNoteClient


class RuntimeSecurityTests(unittest.TestCase):
    def test_windows_pid_probe_has_pointer_safe_handles_and_no_kill(self):
        import ctypes
        from ctypes import wintypes
        kernel = Mock()
        kernel.OpenProcess.return_value = 0x100000001
        def exit_code(handle, target):
            self.assertEqual(handle, 0x100000001)
            target._obj.value = 259
            return 1
        kernel.GetExitCodeProcess.side_effect = exit_code
        with patch('agent_api.os.name', 'nt'), patch('agent_api.os.kill') as kill, \
                patch.object(ctypes, 'WinDLL', return_value=kernel, create=True):
            self.assertTrue(agent_api._pid_alive(42))
            kill.assert_not_called()
        self.assertIs(kernel.OpenProcess.restype, wintypes.HANDLE)
        self.assertEqual(kernel.CloseHandle.argtypes, [wintypes.HANDLE])
        kernel.CloseHandle.assert_called_once_with(0x100000001)

    def test_runtime_temp_file_is_private_before_replacement(self):
        with tempfile.TemporaryDirectory() as directory:
            original_replace = Path.replace
            observed = []
            def inspect_replace(source, target):
                observed.append(source.stat().st_mode & 0o777)
                return original_replace(source, target)
            with patch.object(Path, 'replace', inspect_replace):
                agent_api.write_runtime_info(directory, port=12345, token='secret')
            if os.name != 'nt':
                self.assertEqual(observed, [0o600])
            self.assertEqual(list(Path(directory).glob('.runtime-*.tmp')), [])

    def test_explicit_directory_does_not_fall_back(self):
        with tempfile.TemporaryDirectory() as empty, tempfile.TemporaryDirectory() as other:
            agent_api.write_runtime_info(other, port=12345, token='secret')
            with patch.dict(os.environ, {'LAB_NOTE_DATA_DIR': other}), patch('agent_api.default_data_dir', return_value=Path(other)):
                self.assertIsNone(agent_api.discover_runtime(empty))

    def test_runtime_rejects_nonlocal_or_mismatched_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            original = agent_api.write_runtime_info(directory, port=12345, token='secret')
            for change in ({'url': 'https://example.org'}, {'url': 'http://127.0.0.1:12345@evil.test'},
                           {'port': 12346}, {'data_dir': '/unrelated'}, {'pid': True}):
                with self.subTest(change=change):
                    agent_api.runtime_file_path(directory).write_text(json.dumps({**original, **change}))
                    self.assertIsNone(agent_api.discover_runtime(directory))

    def test_runtime_cleanup_requires_owner_and_valid_json(self):
        with tempfile.TemporaryDirectory() as directory:
            path = agent_api.runtime_file_path(directory)
            agent_api.write_runtime_info(directory, port=12345, token='secret')
            agent_api.remove_runtime_info(directory, expected_pid=os.getpid() + 1)
            self.assertTrue(path.exists())
            path.write_text('{broken')
            agent_api.remove_runtime_info(directory, expected_pid=os.getpid())
            self.assertTrue(path.exists())

    def test_explicit_urls_are_strict_loopback_and_incomplete_credentials_fail(self):
        for url in ('https://127.0.0.1:1234', 'http://localhost:1234', 'http://127.0.0.1:1234@evil.test',
                    'http://127.0.0.1:1234/path', 'http://127.0.0.1:1234?x=y', 'file:///tmp/private'):
            with self.subTest(url=url), self.assertRaises((ValueError, RuntimeError)):
                LabNoteClient(url=url, token='secret')._resolve()
        with patch('mcp.lab_note_mcp.discover_runtime') as discover:
            with self.assertRaises((ValueError, RuntimeError)):
                LabNoteClient(url='http://127.0.0.1:12345')._resolve()
            discover.assert_not_called()

    def test_redirect_cannot_forward_token(self):
        received = []
        class Sink(BaseHTTPRequestHandler):
            def do_GET(self):
                received.append(self.headers.get('X-Lab-Token'))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{}')
            def log_message(self, *args):
                pass
        sink = ThreadingHTTPServer(('127.0.0.1', 0), Sink)
        class Redirect(Sink):
            def do_GET(self):
                self.send_response(302)
                self.send_header('Location', f'http://127.0.0.1:{sink.server_port}/stolen')
                self.end_headers()
        redirect = ThreadingHTTPServer(('127.0.0.1', 0), Redirect)
        for server in (sink, redirect):
            threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            client = LabNoteClient(url=f'http://127.0.0.1:{redirect.server_port}', token='secret')
            with self.assertRaises(RuntimeError):
                client.request('GET', '/api/v1/health')
            self.assertEqual(received, [])
        finally:
            for server in (sink, redirect):
                server.shutdown()
                server.server_close()

    def test_simultaneous_cold_starts_have_one_owner_and_legacy_ready_file(self):
        with tempfile.TemporaryDirectory() as directory:
            ready_file = Path(directory) / 'legacy-ready.json'
            cmd = [sys.executable, str(APP / 'server.py'), '--data-dir', directory, '--port', '0',
                   '--ready-json', '--shutdown-on-stdin-eof', '--ready-file', str(ready_file)]
            processes = [subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                         stderr=subprocess.PIPE, text=True) for _ in range(2)]
            try:
                lines = [proc.stdout.readline().strip() for proc in processes]
                owners = [i for i, line in enumerate(lines) if line]
                self.assertEqual(len(owners), 1)
                owner = owners[0]
                ready = json.loads(lines[owner])
                self.assertTrue(ready['ready'])
                legacy = json.loads(ready_file.read_text())
                self.assertEqual(legacy, {'port': ready['port'], 'pid': ready['pid']})
                self.assertEqual(processes[1 - owner].wait(timeout=5), 73)
                self.assertEqual(agent_api.discover_runtime(directory)['pid'], ready['pid'])
            finally:
                for proc in processes:
                    proc.stdin.close()
                    proc.wait(timeout=8)
                    proc.stdout.close()
                    proc.stderr.close()
            self.assertFalse(agent_api.runtime_file_path(directory).exists())

    def test_sidecar_lock_rejects_duplicate_without_changing_runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            cmd = [sys.executable, str(APP / 'server.py'), '--data-dir', directory, '--port', '0',
                   '--ready-json', '--shutdown-on-stdin-eof']
            proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                ready = json.loads(proc.stdout.readline())
                self.assertTrue(ready['ready'])
                before = agent_api.runtime_file_path(directory).read_bytes()
                duplicate = subprocess.run(cmd, input='', capture_output=True, text=True, timeout=10)
                self.assertNotEqual(duplicate.returncode, 0)
                self.assertNotIn('"ready": true', duplicate.stdout)
                self.assertEqual(agent_api.runtime_file_path(directory).read_bytes(), before)
            finally:
                proc.stdin.close()
                proc.wait(timeout=8)
                proc.stdout.close()
                proc.stderr.close()
            self.assertEqual(proc.returncode, 0)
            self.assertFalse(agent_api.runtime_file_path(directory).exists())
