#!/usr/bin/env python3
"""Assemble only allowlisted public resources and a hash-locked Python runtime.

No source data directories are traversed. Generated files stay in src-tauri/resources.
Use --archive to verify/use a previously downloaded upstream runtime offline.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import runpy
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[2]
OUTPUT = ROOT / 'desktop-tauri/src-tauri/resources'
LOCK = Path(__file__).with_name('runtime-lock.json')
EXTRA_FILES = [
    'VERSION', 'AUTHORS.md', 'app/agent_api.py', 'app/mcp/lab_note_mcp.py',
    'app/integrations/workbuddy/README.md',
    'app/integrations/workbuddy/workbuddy-mcp-config.example.json',
    'app/integrations/workbuddy/lab-note-skill/SKILL.md',
]


def copy_reviewed_files(source, destination, entries):
    source = source.resolve()
    for entry in entries:
        relative = PurePosixPath(entry)
        if relative.is_absolute() or '..' in relative.parts:
            raise ValueError(f'Unsafe allowlist path: {entry}')
        path = source / relative
        if not path.is_file() or path.is_symlink() or source not in path.resolve().parents:
            raise ValueError(f'Invalid allowlist file: {entry}')
        # Reject symlinked intermediate directories as well as symlinked files.
        if any(parent.is_symlink() for parent in path.parents if parent != source and source in parent.parents):
            raise ValueError(f'Symlinked allowlist directory: {entry}')
        target = destination / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, target)
        target.chmod(0o644)


def verify_archive(path, expected):
    with path.open('rb') as source:
        digest = hashlib.file_digest(source, 'sha256').hexdigest()
    if digest != expected:
        raise ValueError(f'Runtime SHA-256 mismatch: {digest}; expected {expected}')


def current_target():
    if platform.system() == 'Windows' and platform.machine().lower() in ('amd64', 'x86_64'):
        return 'windows-x64'
    if platform.system() == 'Darwin':
        return 'macos-arm64' if platform.machine() == 'arm64' else 'macos-x64'
    raise ValueError('Build on macOS or Windows x64')


def extract_runtime(archive, destination, target):
    if target == 'windows-x64':
        with zipfile.ZipFile(archive) as bundle:
            if bundle.testzip():
                raise ValueError('Corrupt Python ZIP')
            for entry in bundle.infolist():
                path = PurePosixPath(entry.filename)
                if path.is_absolute() or '..' in path.parts or '\\' in entry.filename:
                    raise ValueError('Unsafe Python ZIP path')
            bundle.extractall(destination)
        paths = list(destination.glob('python*._pth'))
        if len(paths) != 1:
            raise ValueError('Expected exactly one embedded Python path configuration')
        paths[0].write_text(paths[0].read_text(encoding='utf-8') + '\n../app\n', encoding='utf-8')
    else:
        with tempfile.TemporaryDirectory(prefix='labnote-python-') as temporary:
            unpacked = Path(temporary)
            # Python's data filter rejects absolute/escaping paths, symlinks and devices.
            with tarfile.open(archive, 'r:gz') as bundle:
                bundle.extractall(unpacked, filter='data')
            # Materialize safe upstream symlinks so Tauri/NSIS has an ordinary file tree.
            shutil.copytree(unpacked/'python', destination, symlinks=False)
            # PBS ships headers and static build archives; this application needs only
            # the complete executable runtime, standard library, and dynamic extensions.
            shutil.rmtree(destination/'include', ignore_errors=True)
            for static_archive in destination.rglob('*.a'):
                static_archive.unlink()
            for cache in destination.rglob('__pycache__'):
                shutil.rmtree(cache)
    for path in destination.rglob('*'):
        if path.is_symlink():
            raise ValueError(f'Unexpected runtime symlink: {path}')


def prepare(archive=None, target=None):
    target = target or current_target()
    lock = json.loads(LOCK.read_text(encoding='utf-8'))[target]
    entries = sorted(set(
        [item for item in runpy.run_path(str(ROOT/'scripts/build_release.py'))['FILES'] if item.startswith('app/') and item != 'app/mac_update.py']
        + EXTRA_FILES
    ))
    if len([item for item in entries if item.endswith('.docx')]) != 3:
        raise ValueError('Exactly three reviewed Word templates are required')
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.backend-', dir=OUTPUT.parent) as temporary:
        work = Path(temporary)
        backend = work/'backend'
        copy_reviewed_files(ROOT, backend, entries)
        if archive is None:
            archive = work/('python.zip' if target == 'windows-x64' else 'python.tar.gz')
            print(f'Downloading pinned runtime: {lock["url"]}', flush=True)
            with urllib.request.urlopen(lock['url'], timeout=120) as response, archive.open('wb') as output:
                shutil.copyfileobj(response, output)
        verify_archive(archive, lock['sha256'])
        runtime = backend/'runtime'
        extract_runtime(archive, runtime, target)
        if not (runtime/lock['license']).is_file():
            raise ValueError('Upstream Python license missing')
        (backend/'RUNTIME-SOURCE.json').write_text(json.dumps({'target': target, **lock}, indent=2)+'\n', encoding='utf-8')
        # Every public payload byte is recorded, allowing post-install verification.
        manifest = {name: hashlib.sha256((backend/name).read_bytes()).hexdigest() for name in entries}
        (backend/'PAYLOAD-SHA256.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        if OUTPUT.exists():
            shutil.rmtree(OUTPUT)
        shutil.move(str(backend), OUTPUT)
    if platform.system() == 'Darwin' and target.startswith('macos'):
        # Sign every nested Mach-O before the enclosing app is ad-hoc signed by Tauri.
        for path in sorted((OUTPUT/'runtime').rglob('*')):
            if path.is_file():
                with path.open('rb') as file:
                    magic = file.read(4)
                if magic in (b'\xcf\xfa\xed\xfe', b'\xfe\xed\xfa\xcf', b'\xca\xfe\xba\xbe', b'\xbe\xba\xfe\xca'):
                    subprocess.run(['codesign', '--force', '--sign', '-', str(path)], check=True)
    print(json.dumps({'resources': str(OUTPUT), 'runtime_target': target, 'public_files': len(entries)}, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path)
    parser.add_argument('--target', choices=['windows-x64', 'macos-arm64', 'macos-x64'])
    args = parser.parse_args()
    prepare(args.archive, args.target)
