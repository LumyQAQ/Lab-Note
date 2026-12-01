"""Security boundaries for the desktop resource assembler (no private source data)."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
import zipfile

SCRIPT = Path(__file__).with_name('prepare_backend.py')

class PackagingTests(unittest.TestCase):
    def load(self):
        self.assertTrue(SCRIPT.exists(), 'desktop resource assembler is not implemented')
        spec = importlib.util.spec_from_file_location('prepare_backend', SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_unlisted_private_files_never_enter_bundle(self):
        module = self.load()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source, destination = root/'source', root/'destination'
            (source/'app').mkdir(parents=True)
            (source/'app/server.py').write_text('public')
            (source/'app/culture.sqlite3').write_text('private')
            (source/'data').mkdir()
            (source/'data/secret').write_text('private')
            module.copy_reviewed_files(source, destination, ['app/server.py'])
            self.assertEqual([p.relative_to(destination).as_posix() for p in destination.rglob('*') if p.is_file()], ['app/server.py'])

    def test_symlink_and_traversal_are_rejected(self):
        module = self.load()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root/'source').mkdir()
            (root/'secret').write_text('private')
            (root/'source/link').symlink_to(root/'secret')
            for entry in ['link', '../secret', '/secret']:
                with self.subTest(entry=entry), self.assertRaises(ValueError):
                    module.copy_reviewed_files(root/'source', root/'destination', [entry])

    def test_hash_mismatch_does_not_extract(self):
        module = self.load()
        with tempfile.TemporaryDirectory() as temporary:
            archive = Path(temporary)/'runtime.zip'
            archive.write_bytes(b'not a runtime')
            with self.assertRaisesRegex(ValueError, 'SHA-256'):
                module.verify_archive(archive, '0'*64)

    def test_symlinked_parent_directory_is_rejected(self):
        module = self.load()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root/'source').mkdir()
            (root/'other').mkdir()
            (root/'other/server.py').write_text('private')
            (root/'source/app').symlink_to(root/'other', target_is_directory=True)
            with self.assertRaises(ValueError):
                module.copy_reviewed_files(root/'source', root/'out', ['app/server.py'])

    def test_windows_runtime_rejects_traversal_and_adds_only_app_path(self):
        module = self.load()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root/'python.zip'
            with zipfile.ZipFile(archive, 'w') as bundle:
                bundle.writestr('../outside.txt', 'bad')
            with self.assertRaises(ValueError):
                module.extract_runtime(archive, root/'runtime', 'windows-x64')
            self.assertFalse((root/'outside.txt').exists())
            with zipfile.ZipFile(archive, 'w') as bundle:
                bundle.writestr('python314._pth', 'python314.zip\n.\n')
                bundle.writestr('LICENSE.txt', 'test license')
            module.extract_runtime(archive, root/'runtime', 'windows-x64')
            self.assertEqual((root/'runtime/python314._pth').read_text().splitlines(),
                             ['python314.zip', '.', '', '../app'])

if __name__ == '__main__':
    unittest.main()
