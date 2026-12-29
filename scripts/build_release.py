"""Build the shareable application archive from reviewed, explicit paths."""
import argparse
from pathlib import Path, PurePosixPath
import os
import tempfile
import re
import hashlib
import zipfile

ROOT = Path(__file__).resolve().parents[1]
FILES = """
AUTHORS.md
VERSION
更新培养工作台.command
docs/downloads/allowed_signers
app/update_check.py
app/desktop_updater.py
app/mac_update.py
app/agent_api.py
app/backup_import.py
app/automation.py
app/usage_analytics.py
app/usage_reports.py
app/static/object-copy.css
app/static/object-copy.js
app/static/object-references.css
app/static/object-references.js
app/static/quick-scope.css
app/static/quick-scope.js
app/static/usage-panel.css
app/static/usage-panel.js
app/static/usage-tracker.js
app/static/automation.js
app/static/automation.css
app/static/backup-import.js
app/static/backup-import.css
app/mcp/lab_note_mcp.py
app/integrations/workbuddy/README.md
app/integrations/workbuddy/workbuddy-mcp-config.example.json
app/integrations/workbuddy/lab-note-skill/SKILL.md
app/integrations/workbuddy/lab-note-skill/scripts/lab_note_cli.py
app/cell_count.py
app/cryo_storage.py
app/co_culture.py
app/animal_records.py
app/animal_room.py
app/animal_room_doses.py
app/animal_room_inputs.py
app/animal_room_model_view.py
app/animal_room_operations.py
app/animal_room_schedules.py
app/animal_room_specimens.py
app/colony.py
app/colony_breeding.py
app/colony_genotyping.py
app/colony_route_risks.py
app/colony_view.py
app/gel_image_model.py
app/gel_records.py
app/gel_records_tables.py
app/gel_word.py
app/lab_attachment_windows.py
app/lab_attachments.py
app/lab_image_formats.py
app/finish_sampling.py
app/group_units.py
app/lab_exports.py
app/lab_records.py
app/record_evidence.py
app/flow_sort_destinations.py
app/lab_schemas.json
app/launch.py
app/platform_config.py
app/tzdata/Shanghai.tzif
app/manual_groups.py
app/medium.py
app/occupied_targets.py
app/relocation.py
app/replate.py
app/server.py
app/batch_desk.py
app/cryo_import.py
app/cryo_import_template.py
app/cryo_xlsx.py
app/desk_files.py
app/desk_offers.py
app/desk_vision.py
app/document_review.py
app/practice_room.py
app/provenance.py
app/recipe_versions.py
app/static/batch-desk.css
app/static/batch-desk.js
app/static/cell-prep/app.js
app/static/cell-prep/bridge.js
app/static/cell-prep/engine.js
app/static/cell-prep/icon-192.png
app/static/cell-prep/icon-512.png
app/static/cell-prep/index.html
app/static/cell-prep/manifest.webmanifest
app/static/cell-prep/presets.js
app/static/cell-prep/qrcodegen.js
app/static/cell-prep/style.css
app/static/cell-prep/sw.js
app/static/cell-prep/xlsx-writer.js
app/static/desk-basket.css
app/static/desk-basket.js
app/static/desk-draft.js
app/static/desk-files.css
app/static/desk-files.js
app/static/desk-language.js
app/static/document-review.css
app/static/document-review.js
app/static/first-tour.css
app/static/first-tour.js
app/static/home-shortcuts.css
app/static/home-shortcuts.js
app/static/practice-coach.js
app/static/practice-plate.css
app/static/practice-plate.js
app/static/practice-records.css
app/static/practice-records.js
app/static/practice-stock.css
app/static/practice-stock.js
app/static/practice-system.css
app/static/practice-system.js
app/static/practice-work.css
app/static/practice-work.js
app/static/practice.css
app/static/practice.js
app/static/provenance.css
app/static/provenance.js
app/static/recipe-versions.css
app/static/recipe-versions.js
app/static/workspace-ui.css
app/static/workspace-ui.js
app/workspace_preferences.py
app/mobile_access.py
app/mobile_tls.py
app/static/devices.html
app/static/devices.js
app/static/devices.css
app/static/pair.html
app/static/vendor/qrcodegen.js
app/static/sw.js
app/static/app.js
app/static/archived-cultures.css
app/static/archived-cultures.js
app/static/assay-groups.js
app/static/autocomplete.js
app/static/count.css
app/static/cryo-storage.css
app/static/cryo-storage.js
app/static/count.js
app/static/experiments.css
app/static/experiments.js
app/static/lab-drafts.js
app/static/animal-studies.js
app/static/animal-room.js
app/static/animal-room-cards.js
app/static/animal-room-actions.js
app/static/animal-room-reports.js
app/static/animal-colony.js
app/static/colony-pcr.js
app/static/gel-workbench.js
app/static/gel-images.js
app/static/animal-room-shell.css
app/static/animal-room.css
app/static/animal-room-actions.css
app/static/animal-room-reports.css
app/static/animal-colony.css
app/static/gel-workbench.css
app/static/gel-images.css
app/static/result-paste.js
app/static/groups.js
app/static/home.css
app/static/home.js
app/static/index.html
app/static/lineage-links.js
app/static/manual-groups.css
app/static/manual-groups.js
app/static/medium.css
app/static/medium.js
app/static/notebook-256.png
app/static/notebook-512.png
app/static/notebook.webmanifest
app/static/occupied-targets.css
app/static/occupied-targets.js
app/static/quick-medium.css
app/static/quick-medium.js
app/static/relocation.css
app/static/relocation.js
app/static/replate.css
app/static/replate.js
app/static/selection.js
app/static/source-picker.css
app/static/source-picker.js
app/static/style.css
app/static/transfer-cards.js
app/static/transfer.js
app/static/well-groups.css
app/static/well-groups.js
app/static/workday.css
app/static/workday.js
app/store.py
app/word_export.py
app/word_templates.py
app/word_format.json
app/plate_experiments.py
app/static/word-editions.js
app/static/plate-today.js
app/templates/LabNote_标准实验记录模版_V1.0_六栏目.docx
app/templates/Transwell_初始实验记录模版_V1.0_六栏目.docx
app/templates/类器官培养与共培养_初始实验记录模版_V1.0_六栏目.docx
app/state_codec.py
app/static/theme.js
app/static/theme-dark.css
app/static/theme-palettes.css
app/static/cryo-print.js
app/transfer.py
app/transfer_cultivation.py
app/well_groups.py
app/workday.py
README.md
启动实验日记.command
tests/test_public_app.py
""".splitlines()


def build(version=None, output_dir=None):
    """Build a stable portable archive without mutating the checkout VERSION.

    Existing archives are immutable. Use an isolated output directory to rebuild
    or compare a release candidate; never overwrite a published ZIP or signature.
    """
    if version is None:
        version = (ROOT / 'VERSION').read_text(encoding='ascii').strip()
    if not isinstance(version, str) or not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', version):
        raise ValueError('便携正式版必须使用稳定版本号，例如 --version 1.7.2')
    output = Path(output_dir) if output_dir is not None else ROOT / 'docs/downloads'
    target = output / f'lab-note-v{version}.zip'
    if target.exists() or target.is_symlink():
        raise FileExistsError(f'发布包已存在，拒绝覆盖：{target}；请使用独立 --output-dir')
    root = ROOT.resolve()
    sources = []
    for name in filter(None, FILES):
        relative = PurePosixPath(name)
        source = ROOT / name
        if (relative.is_absolute() or '..' in relative.parts or
                source.is_symlink() or not source.is_file() or root not in source.resolve().parents or
                any(parent.is_symlink() for parent in source.parents if ROOT in parent.parents)):
            raise ValueError(f'发布清单中有无效文件 {name}')
        sources.append((name, source))
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(prefix=f'.{target.stem}-', suffix='.tmp', dir=output, delete=False) as handle:
        pending = Path(handle.name)
    try:
        with zipfile.ZipFile(pending, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            for name, source in sources:
                content = (version + '\n').encode('ascii') if name == 'VERSION' else source.read_bytes()
                if name == 'README.md':
                    content = re.sub(rb'<!-- repository-only:start -->.*?<!-- repository-only:end -->',
                                     b'', content, flags=re.S)
                info = zipfile.ZipInfo('Lab-Note/' + name, (2026, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = (0o100755 if name.endswith('.command') else 0o100644) << 16
                archive.writestr(info, content, compress_type=zipfile.ZIP_DEFLATED)
        digest = hashlib.sha256(pending.read_bytes()).hexdigest()
        # A same-filesystem hard link publishes atomically and refuses a racing
        # writer's existing target, unlike replace().
        os.link(pending, target)
        with (output / 'SHA256SUMS.txt').open('a', encoding='ascii') as sums:
            sums.write(f'{digest}  {target.name}\n')
    finally:
        pending.unlink(missing_ok=True)
    print(target.name, target.stat().st_size, 'bytes', digest)
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--version', help='稳定便携版版本号；默认读取根目录 VERSION，拒绝 Beta/preview')
    parser.add_argument('--output-dir', type=Path, help='输出目录，默认 docs/downloads；已有 ZIP 不会覆盖')
    args = parser.parse_args()
    try:
        build(args.version, args.output_dir)
    except (ValueError, FileExistsError) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
