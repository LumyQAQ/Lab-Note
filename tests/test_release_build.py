"""Release packaging tests use only allowlisted source and temporary fixtures."""
import hashlib
import importlib.util
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


release = load('release_builder', 'scripts/build_release.py')
windows = load('windows_builder', 'packaging/build_windows_local.py')


class ReleaseBuildTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.source = self.base / 'source'
        self.out = self.base / 'output'
        for name in filter(None, release.FILES):
            target = self.source / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, target)
        (self.source / 'VERSION').write_text('1.8.2-beta.1\n')
        self.root_patch = patch.object(release, 'ROOT', self.source)
        self.root_patch.start()
        self.addCleanup(self.root_patch.stop)

    def test_explicit_stable_version_isolated_from_desktop_version(self):
        target = release.build(version='1.7.2', output_dir=self.out)
        self.assertEqual(target.name, 'lab-note-v1.7.2.zip')
        with zipfile.ZipFile(target) as archive:
            self.assertEqual(archive.read('Lab-Note/VERSION'), b'1.7.2\n')
            self.assertNotIn(b'<!-- repository-only:start -->', archive.read('Lab-Note/README.md'))
        self.assertEqual((self.source / 'VERSION').read_text(), '1.8.2-beta.1\n')
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        self.assertIn(f'{digest}  {target.name}\n', (self.out / 'SHA256SUMS.txt').read_text())

    def test_default_refuses_prerelease_root_version(self):
        with self.assertRaises(ValueError): release.build(output_dir=self.out)
        self.assertFalse(self.out.exists())

    def test_default_stable_version_names_matching_archive(self):
        (self.source / 'VERSION').write_text('1.7.2\n')
        target = release.build(output_dir=self.out)
        self.assertEqual(target.name, 'lab-note-v1.7.2.zip')
        with zipfile.ZipFile(target) as archive:
            self.assertEqual(archive.read('Lab-Note/VERSION'), b'1.7.2\n')

    def test_invalid_versions_never_create_files(self):
        for version in ('', '../1.7.2', '/1.7.2', '1.7.2-preview.1', 'v1.7.2', '01.7.2', '1.7.2\n', '1.7', '1.7.2+meta'):
            with self.subTest(version=version), self.assertRaises(ValueError):
                release.build(version=version, output_dir=self.out)
        self.assertFalse(self.out.exists())

    def test_existing_release_signature_and_checksum_are_preserved(self):
        self.out.mkdir()
        target = self.out / 'lab-note-v1.7.2.zip'
        signature = target.with_suffix('.zip.sig')
        checksum = self.out / 'SHA256SUMS.txt'
        target.write_bytes(b'published')
        signature.write_bytes(b'signed')
        checksum.write_text('existing checksum\n')
        with self.assertRaises(FileExistsError): release.build(version='1.7.2', output_dir=self.out)
        self.assertEqual(target.read_bytes(), b'published')
        self.assertEqual(signature.read_bytes(), b'signed')
        self.assertEqual(checksum.read_text(), 'existing checksum\n')

    def test_new_release_preserves_older_archive_and_checksum(self):
        self.out.mkdir()
        old = self.out / 'lab-note-v1.7.1.zip'
        old.write_bytes(b'old release')
        old_sum = hashlib.sha256(old.read_bytes()).hexdigest() + '  ' + old.name + '\n'
        (self.out / 'SHA256SUMS.txt').write_text(old_sum)
        release.build(version='1.7.2', output_dir=self.out)
        self.assertEqual(old.read_bytes(), b'old release')
        self.assertTrue((self.out / 'SHA256SUMS.txt').read_text().startswith(old_sum))

    def test_allowlist_includes_required_assets_and_excludes_synthetic_private_files(self):
        for name in ('app/culture.sqlite3', 'app/sharing.json', 'app/mobile-device-secret.json',
                     'app/private.key', 'app/backup/private.zip', 'data/real-record.json'):
            path = self.source / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('synthetic private sentinel')
        target = release.build(version='1.7.2', output_dir=self.out)
        with zipfile.ZipFile(target) as archive:
            names = set(archive.namelist())
            self.assertEqual(names, {'Lab-Note/' + n for n in release.FILES if n})
            self.assertEqual(len([n for n in names if n.endswith('.docx')]), 3)
            for name in ('app/backup_import.py', 'app/automation.py', 'app/mcp/lab_note_mcp.py',
                         'app/static/backup-import.js', 'app/static/automation.js',
                         'app/integrations/workbuddy/workbuddy-mcp-config.example.json'):
                self.assertIn('Lab-Note/' + name, names)
            self.assertFalse(any(b'synthetic private sentinel' in archive.read(n) for n in names))

    def test_symlink_and_traversal_allowlist_are_rejected(self):
        outside = self.base / 'outside.txt'
        outside.write_text('must not package')
        (self.source / 'linked.txt').symlink_to(outside)
        for entry in ('linked.txt', '../outside.txt', str(outside)):
            with self.subTest(entry=entry), patch.object(release, 'FILES', ['VERSION', entry]), self.assertRaises(ValueError):
                release.build(version='1.7.2', output_dir=self.out)
        self.assertFalse(list(self.out.glob('*.zip')))

    def test_cli_accepts_explicit_version_and_output_directory(self):
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/build_release.py'),
                                 '--version', '1.7.2', '--output-dir', str(self.out)],
                                capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        with zipfile.ZipFile(self.out / 'lab-note-v1.7.2.zip') as archive:
            self.assertEqual(archive.read('Lab-Note/VERSION'), b'1.7.2\n')


class WindowsBuildTests(unittest.TestCase):
    def test_preview_embeds_own_version_and_packaged_regression_tests(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            runtime = root / 'runtime.zip'
            with zipfile.ZipFile(runtime, 'w') as archive:
                archive.writestr('python.exe', b'synthetic runtime')
                archive.writestr('LICENSE.txt', b'synthetic license')
            with patch.object(windows, 'RUNTIME_SHA256', hashlib.sha256(runtime.read_bytes()).hexdigest()):
                windows.build(runtime, root / 'out')
            target = root / 'out/Lab-Note-1.7.2-preview.1-Windows-x64.zip'
            self.assertTrue(target.is_file())
            with zipfile.ZipFile(target) as archive:
                self.assertEqual(archive.read('Lab-Note/VERSION'), b'1.7.2-preview.1\n')
                for name in ('tests/test_backup_import.py', 'tests/test_automation.py', 'app/mcp/lab_note_mcp.py'):
                    self.assertIn('Lab-Note/' + name, archive.namelist())
                self.assertEqual(archive.read('Lab-Note/runtime/python.exe'), b'synthetic runtime')
                self.assertEqual(len([n for n in archive.namelist() if n.endswith('.docx')]), 3)

    def test_untrusted_runtime_is_rejected_before_output(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            runtime = root / 'runtime.zip'
            runtime.write_bytes(b'wrong runtime')
            with self.assertRaises(ValueError): windows.build(runtime, root / 'out')
            self.assertFalse((root / 'out').exists())


if __name__ == '__main__': unittest.main()
