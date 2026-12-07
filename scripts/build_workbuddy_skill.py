#!/usr/bin/env python3
"""Build the Lab Note Agent Skills ZIP or the original WorkBuddy download."""
import argparse
import hashlib
import json
from pathlib import Path
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def build_skill_package(output_dir=None, *, root=ROOT, edition='workbuddy'):
    root = Path(root)
    skill_dir = root / 'app/integrations/workbuddy/lab-note-skill'
    sources = root / 'packaging/agent-skill'
    if edition == 'agent':
        zip_name, md_name, meta_name = 'lab-note-agent-skill.zip', 'lab-note-agent-skill.md', 'agent-skill.json'
        manifest = sources / 'SKILL.md'
        references = [
            ('references/clients.md', sources / 'clients.md', 0o100644),
            ('references/mcp-config.example.json', skill_dir.parent / 'workbuddy-mcp-config.example.json', 0o100644),
        ]
    elif edition == 'workbuddy':
        zip_name, md_name, meta_name = 'lab-note-workbuddy-skill.zip', 'lab-note-skill.md', 'workbuddy-skill.json'
        manifest = skill_dir / 'SKILL.md'
        references = [
            ('references/mcp-config.example.json', skill_dir.parent / 'workbuddy-mcp-config.example.json', 0o100644),
            ('references/README.md', skill_dir.parent / 'README.md', 0o100644),
        ]
    else:
        raise ValueError(f'Unknown skill edition: {edition}')
    out_dir = Path(output_dir) if output_dir is not None else root / 'docs/downloads'
    out_dir.mkdir(parents=True, exist_ok=True)

    # WorkBuddy requires SKILL.md directly at the ZIP root (never wrapped in an outer folder).
    entries = [
        ('SKILL.md', manifest, 0o100644),
        ('scripts/lab_note_cli.py', skill_dir / 'scripts/lab_note_cli.py', 0o100755),
        *references,
    ]
    for arcname, src, _ in entries:
        if src.is_symlink() or not src.is_file():
            raise ValueError(f'技能包缺少有效文件：{src}')

    target = out_dir / zip_name
    with tempfile.NamedTemporaryFile(prefix='.lab-note-skill-', suffix='.tmp', dir=out_dir, delete=False) as fh:
        pending = Path(fh.name)
    try:
        with zipfile.ZipFile(pending, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            for arcname, src, mode in entries:
                info = zipfile.ZipInfo(arcname, (2026, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = mode << 16
                content = src.read_bytes().replace(b'\r\n', b'\n')
                archive.writestr(info, content, compress_type=zipfile.ZIP_DEFLATED)
        zip_bytes = pending.read_bytes()
        digest = hashlib.sha256(zip_bytes).hexdigest()
        pending.replace(target)
    finally:
        pending.unlink(missing_ok=True)

    skill_md_path = out_dir / md_name
    skill_md_path.write_bytes(manifest.read_bytes().replace(b'\r\n', b'\n'))

    meta = {
        'name': 'lab-note',
        'zip_file': zip_name,
        'skill_md_file': md_name,
        'size_bytes': len(zip_bytes),
        'sha256': digest,
        'files': [arcname for arcname, _, _ in entries],
    }
    if edition == 'workbuddy':
        meta['version'] = (root / 'VERSION').read_text(encoding='ascii').strip()
    (out_dir / meta_name).write_text(json.dumps(meta, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{target.name} {len(zip_bytes)} bytes {digest}')
    return target, meta


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-dir', type=Path, help='输出目录，默认 docs/downloads')
    parser.add_argument('--edition', choices=('agent', 'workbuddy'), default='workbuddy', help='生成通用技能包或旧版 WorkBuddy 包')
    args = parser.parse_args()
    build_skill_package(args.output_dir, edition=args.edition)


if __name__ == '__main__':
    raise SystemExit(main())
