"""Startup failures expose only safe readiness and identity diagnostics."""
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
import launch


class LaunchDiagnosticsTests(unittest.TestCase):
    def test_health_identity_mismatch_is_visible_without_response_secrets(self):
        with tempfile.TemporaryDirectory() as folder:
            details = {}
            response = io.BytesIO(json.dumps({'app': 'lab-culture-v1', 'pid': 6789,
                'data_dir': folder + '/other', 'token': 'DO-NOT-PRINT'}).encode())
            with patch.object(launch.HTTP, 'open', return_value=response):
                self.assertIsNone(launch.running_server(12345, Path(folder).resolve(), diagnostic=details))
            self.assertEqual(details['health_pid'], 6789)
            self.assertFalse(details['health_data_dir_match'])
            self.assertNotIn('DO-NOT-PRINT', json.dumps(details))

    def test_rejected_health_reports_status_without_error_body(self):
        details = {}
        error = HTTPError('http://127.0.0.1:12345/api/health', 403, 'private-message', {}, io.BytesIO(b'secret'))
        with patch.object(launch.HTTP, 'open', side_effect=error):
            self.assertIsNone(launch.running_server(12345, Path('/temporary'), diagnostic=details))
        self.assertEqual(details['health_status'], 403)
        self.assertNotIn('private-message', json.dumps(details))
        self.assertNotIn('secret', json.dumps(details))
        error.close()

    def test_timeout_reports_readiness_and_child_without_log_or_runtime_token(self):
        with tempfile.TemporaryDirectory() as folder:
            data = Path(folder)
            child = Mock(pid=111)
            child.poll.return_value = None
            with patch.object(launch.subprocess, 'Popen', return_value=child), \
                    patch.object(launch.time, 'monotonic', side_effect=[0, 16]):
                with self.assertRaises(SystemExit) as caught:
                    launch.start(data, 12345)
            message = str(caught.exception)
            self.assertIn('ready_exists', message)
            self.assertIn('false', message)
            self.assertIn('child_pid', message)
            self.assertIn('111', message)
            child.terminate.assert_called_once()
