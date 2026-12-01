#!/usr/bin/env python3
"""Build the WorkBuddy-ready Skill ZIP (root-level SKILL.md, no outer folder)."""
import argparse
import hashlib
import json
from pathlib import Path
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SKILL_DIR = ROOT / 'app/integrations/workbuddy/lab-note-skill'
MCP_EXAMPLE = ROOT / 'app/integrations/workbuddy/workbuddy-mcp-config.example.json'
README_GUIDE = ROOT / 'app/integrations/workbuddy/README.md'
OUT_DIR = ROOT / 'docs/downloads'
ZIP_NAME = 'lab-note-workbuddy-skill.zip'
SKILL_MD_NAME = 'lab-note-skill.md'
META_NAME = 'workbuddy-skill.json'


def build_skill_package(output_dir=None, *, root=ROOT):
    root = Path(root)
    skill_dir = root / 'app/integrations/workbuddy/lab-note-skill'
    out_dir = Path(output_dir) if output_dir is not None else root / 'docs/downloads'
    out_dir.mkdir(parents=True, exist_ok=True)

    # WorkBuddy requires SKILL.md directly at the ZIP root (never wrapped in an outer folder).
    entries = [
        ('SKILL.md', skill_dir / 'SKILL.md', 0o100644),
        ('scripts/lab_note_cli.py', skill_dir / 'scripts/lab_note_cli.py', 0o100755),
        ('references/mcp-config.example.json', root / 'app/integrations/workbuddy/workbuddy-mcp-config.example.json', 0o100644),
        ('references/README.md', root / 'app/integrations/workbuddy/README.md', 0o100644),
    ]
    for arcname, src, _ in entries:
        if src.is_symlink() or not src.is_file():
            raise ValueError(f'WorkBuddy 技能包缺少有效文件：{src}')

    target = out_dir / ZIP_NAME
    with tempfile.NamedTemporaryFile(prefix='.workbuddy-skill-', suffix='.tmp', dir=out_dir, delete=False) as fh:
        pending = Path(fh.name)
    try:
        with zipfile.ZipFile(pending, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            for arcname, src, mode in entries:
                info = zipfile.ZipInfo(arcname, (2026, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = mode << 16
                archive.writestr(info, src.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
        zip_bytes = pending.read_bytes()
        digest = hashlib.sha256(zip_bytes).hexdigest()
        pending.replace(target)
    finally:
        pending.unlink(missing_ok=True)

    skill_md_path = out_dir / SKILL_MD_NAME
    skill_md_path.write_bytes((skill_dir / 'SKILL.md').read_bytes())

    version = (root / 'VERSION').read_text(encoding='ascii').strip()
    meta = {
        'name': 'lab-note',
        'version': version,
        'zip_file': ZIP_NAME,
        'skill_md_file': SKILL_MD_NAME,
        'size_bytes': len(zip_bytes),
        'sha256': digest,
        'files': [arcname for arcname, _, _ in entries],
    }
    (out_dir / META_NAME).write_text(json.dumps(meta, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{target.name} {len(zip_bytes)} bytes {digest}')
    return target, meta


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-dir', type=Path, help='输出目录，默认 docs/downloads')
    args = parser.parse_args()
    build_skill_package(args.output_dir)


if __name__ == '__main__':
    raise SystemExit(main())
