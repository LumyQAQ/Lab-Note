#!/usr/bin/env python3
"""Synchronize Lab Note desktop Beta versions and optionally build/sign a portable ZIP."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
DESKTOP_RE = re.compile(r'^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-beta\.([1-9][0-9]*)$')
STABLE_RE = re.compile(r'^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$')


def _update_cargo_toml(text, version):
    pattern = re.compile(r'(?ms)(^\[package\][^\[]*?^version\s*=\s*")([^"]+)(")')
    updated, count = pattern.subn(rf'\g<1>{version}\g<3>', text, count=1)
    if count != 1:
        raise ValueError('Cargo.toml 中未找到唯一的 [package] version 字段')
    return updated


def _read_cargo_toml(text):
    match = re.search(r'(?ms)^\[package\][^\[]*?^version\s*=\s*"([^"]+)"', text)
    return match.group(1) if match else None


def _read_cargo_name(text):
    match = re.search(r'(?ms)^\[package\][^\[]*?^name\s*=\s*"([^"]+)"', text)
    if not match:
        raise ValueError('Cargo.toml 中未找到 [package] name 字段')
    return match.group(1)


def _update_cargo_lock(text, pkg_name, version):
    pattern = re.compile(rf'(?ms)(^\[\[package\]\]\r?\nname = "{re.escape(pkg_name)}"\r?\nversion = ")([^"]+)(")')
    updated, count = pattern.subn(rf'\g<1>{version}\g<3>', text, count=1)
    if count != 1:
        raise ValueError(f'Cargo.lock 中未找到唯一的 {pkg_name} 包版本')
    return updated


def _read_cargo_lock(text, pkg_name):
    match = re.search(rf'(?ms)^\[\[package\]\]\r?\nname = "{re.escape(pkg_name)}"\r?\nversion = "([^"]+)"', text)
    return match.group(1) if match else None


def _update_workflow_tag(text, version):
    pattern = re.compile(r"(?m)(^\s*default:\s*)v\d+\.\d+\.\d+-beta\.\d+(\s*$)")
    updated, count = pattern.subn(rf'\g<1>v{version}\g<2>', text, count=1)
    if count != 1:
        raise ValueError('build-desktop-beta.yml 中未找到唯一的默认 beta tag')
    return updated


def _read_workflow_tag(text):
    match = re.search(r'(?m)^\s*default:\s*v(\d+\.\d+\.\d+-beta\.\d+)\s*$', text)
    return match.group(1) if match else None


def inspect_versions(root=ROOT):
    root = Path(root)
    version = (root / 'VERSION').read_text(encoding='ascii').strip()
    tauri_conf = json.loads((root / 'desktop-tauri/src-tauri/tauri.conf.json').read_text(encoding='utf-8'))
    pkg_json = json.loads((root / 'desktop-tauri/package.json').read_text(encoding='utf-8'))
    pkg_lock = json.loads((root / 'desktop-tauri/package-lock.json').read_text(encoding='utf-8'))
    cargo_toml = (root / 'desktop-tauri/src-tauri/Cargo.toml').read_text(encoding='utf-8')
    cargo_lock = (root / 'desktop-tauri/src-tauri/Cargo.lock').read_text(encoding='utf-8')
    workflow = (root / '.github/workflows/build-desktop-beta.yml').read_text(encoding='utf-8')
    cargo_name = _read_cargo_name(cargo_toml)
    return {
        'VERSION': version,
        'tauri.conf.json': tauri_conf.get('version'),
        'package.json': pkg_json.get('version'),
        'package-lock.json': pkg_lock.get('version'),
        'package-lock.json[packages.""]': pkg_lock.get('packages', {}).get('', {}).get('version'),
        'Cargo.toml': _read_cargo_toml(cargo_toml),
        'Cargo.lock': _read_cargo_lock(cargo_lock, cargo_name),
        'build-desktop-beta.yml': _read_workflow_tag(workflow),
    }


def check_versions(root=ROOT):
    found = inspect_versions(root)
    expected = found['VERSION']
    mismatches = {k: v for k, v in found.items() if v != expected}
    return expected, mismatches


def sync_desktop_version(version, root=ROOT):
    if not DESKTOP_RE.fullmatch(str(version or '')):
        raise ValueError(f'桌面 Beta 版本须符合 X.Y.Z-beta.N 格式，收到：{version!r}')
    root = Path(root)
    (root / 'VERSION').write_text(version + '\n', encoding='ascii')

    tauri_path = root / 'desktop-tauri/src-tauri/tauri.conf.json'
    tauri_data = json.loads(tauri_path.read_text(encoding='utf-8'))
    tauri_data['version'] = version
    tauri_path.write_text(json.dumps(tauri_data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

    pkg_path = root / 'desktop-tauri/package.json'
    pkg_data = json.loads(pkg_path.read_text(encoding='utf-8'))
    pkg_data['version'] = version
    pkg_path.write_text(json.dumps(pkg_data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

    lock_path = root / 'desktop-tauri/package-lock.json'
    lock_data = json.loads(lock_path.read_text(encoding='utf-8'))
    lock_data['version'] = version
    if isinstance(lock_data.get('packages'), dict) and isinstance(lock_data['packages'].get(''), dict):
        lock_data['packages']['']['version'] = version
    lock_path.write_text(json.dumps(lock_data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

    cargo_path = root / 'desktop-tauri/src-tauri/Cargo.toml'
    cargo_text = cargo_path.read_text(encoding='utf-8')
    cargo_name = _read_cargo_name(cargo_text)
    cargo_path.write_text(_update_cargo_toml(cargo_text, version), encoding='utf-8')

    cargo_lock_path = root / 'desktop-tauri/src-tauri/Cargo.lock'
    cargo_lock_path.write_text(_update_cargo_lock(cargo_lock_path.read_text(encoding='utf-8'), cargo_name, version), encoding='utf-8')

    wf_path = root / '.github/workflows/build-desktop-beta.yml'
    wf_path.write_text(_update_workflow_tag(wf_path.read_text(encoding='utf-8'), version), encoding='utf-8')
    return inspect_versions(root)


def sign_and_verify(archive_path, sign_key, root=ROOT):
    archive = Path(archive_path)
    key = Path(sign_key).expanduser()
    if not key.is_file():
        raise FileNotFoundError(f'签名私钥不存在：{key}')
    ssh_keygen = shutil.which('ssh-keygen') or '/usr/bin/ssh-keygen'
    subprocess.run([ssh_keygen, '-Y', 'sign', '-n', 'lab-note-release', '-f', str(key), str(archive)], check=True)
    sig = archive.with_name(archive.name + '.sig')
    signers = Path(root) / 'docs/downloads/allowed_signers'
    with archive.open('rb') as stream:
        subprocess.run([ssh_keygen, '-Y', 'verify', '-f', str(signers), '-I', 'LumyQAQ',
                        '-n', 'lab-note-release', '-s', str(sig)], stdin=stream, check=True)
    return sig


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='仅检查所有桌面版本文件是否一致')
    parser.add_argument('--desktop', help='同步桌面 Beta 版本号（如 1.8.3-beta.1）到全部 7 处配置文件')
    parser.add_argument('--portable', help='可选：同时构建稳定便携包（如 1.7.3，拒绝覆盖已有包）')
    parser.add_argument('--sign-key', help='可选：配合 --portable 使用 SSH 私钥签名并用 allowed_signers 验签')
    parser.add_argument('--output-dir', type=Path, help='便携包输出目录，默认 docs/downloads')
    args = parser.parse_args()

    if not (args.check or args.desktop or args.portable):
        parser.error('请指定 --check、--desktop 或 --portable')

    if args.desktop:
        synced = sync_desktop_version(args.desktop)
        print(f'已同步桌面 Beta 版本至 {args.desktop}（共 {len(synced)} 项检查点）：')
        for name, val in synced.items():
            print(f'  - {name}: {val}')

    if args.portable:
        if not STABLE_RE.fullmatch(args.portable):
            parser.error(f'便携版必须使用稳定版本号 X.Y.Z，收到：{args.portable!r}')
        sys.path.insert(0, str(ROOT / 'scripts'))
        import build_release
        archive = build_release.build(version=args.portable, output_dir=args.output_dir)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        print(f'便携包已生成：{archive} ({archive.stat().st_size} bytes, sha256={digest})')
        if args.sign_key:
            sig = sign_and_verify(archive, args.sign_key)
            print(f'SSH 签名与验签通过：{sig}')

    expected, mismatches = check_versions()
    if mismatches:
        print(f'版本号不一致（VERSION={expected}）：', file=sys.stderr)
        for name, val in mismatches.items():
            print(f'  - {name}: {val}', file=sys.stderr)
        return 1
    if args.check:
        print(f'所有桌面版本号检查通过：{expected}')
    if args.desktop:
        tag = 'v' + args.desktop
        print('\n下一步快速发版参考（单次构建即发布，免跑两遍 CI）：')
        print(f'  gh workflow run build-desktop-beta.yml --ref main -f tag={tag} -f publish_release=true')
        print('或先预检后 15 秒复用产物发布（不重编译）：')
        print(f'  gh workflow run build-desktop-beta.yml --ref <branch> -f tag={tag} -f publish_release=false')
        print(f'  gh workflow run build-desktop-beta.yml --ref main -f tag={tag} -f publish_release=true -f publish_from_run_id=<RUN_ID>')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
