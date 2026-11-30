"""Stage reviewed Lab Note app files (and Windows embeddable Python) for Tauri bundling."""
import argparse
import hashlib
from pathlib import Path
import runpy
import shutil
import zipfile

ROOT = Path(__file__).resolve().parents[1]
RESOURCES = ROOT / 'desktop-tauri' / 'src-tauri' / 'resources'
WIN_RUNTIME_SHA256 = '90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159'


def stage(windows_runtime_zip=None):
    if RESOURCES.exists():
        shutil.rmtree(RESOURCES)
    app_dest = RESOURCES / 'app'
    runtime_dest = RESOURCES / 'runtime'
    app_dest.mkdir(parents=True, exist_ok=True)
    runtime_dest.mkdir(parents=True, exist_ok=True)

    files = [
        f for f in runpy.run_path(str(ROOT / 'scripts' / 'build_release.py'))['FILES']
        if f and f.startswith('app/') and f != 'app/mac_update.py'
    ]
    for rel in files:
        src = ROOT / rel
        if src.is_symlink() or not src.is_file():
            raise ValueError(f'Missing reviewed resource file: {rel}')
        dst = RESOURCES / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)

    shutil.copy2(ROOT / 'VERSION', RESOURCES / 'VERSION')

    # Verify mandatory v1.8 assets are staged
    required = [
        'app/server.py',
        'app/agent_api.py',
        'app/mcp/lab_note_mcp.py',
        'app/integrations/workbuddy/lab-note-skill/SKILL.md',
        'app/templates/LabNote_标准实验记录模版_V1.0_六栏目.docx',
        'app/templates/Transwell_初始实验记录模版_V1.0_六栏目.docx',
        'app/templates/类器官培养与共培养_初始实验记录模版_V1.0_六栏目.docx',
        'app/tzdata/Shanghai.tzif',
    ]
    for rel in required:
        if not (RESOURCES / rel).is_file():
            raise RuntimeError(f'Mandatory staged asset missing: {rel}')

    if windows_runtime_zip:
        zpath = Path(windows_runtime_zip)
        raw = zpath.read_bytes()
        if hashlib.sha256(raw).hexdigest() != WIN_RUNTIME_SHA256:
            raise ValueError('Windows Python 3.14.10 embed ZIP SHA-256 mismatch')
        with zipfile.ZipFile(zpath) as zf:
            if zf.testzip():
                raise ValueError('Corrupted Windows Python embed ZIP')
            zf.extractall(runtime_dest)
        if not (runtime_dest / 'python.exe').is_file():
            raise RuntimeError('python.exe missing after staging Windows runtime')
    else:
        (runtime_dest / '.keep').write_text('macOS uses system/framework Python 3.9+\n', encoding='utf-8')

    print(f'Staged {len(files)} app files into {RESOURCES}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--windows-runtime', type=Path, default=None)
    args = parser.parse_args()
    stage(args.windows_runtime)
