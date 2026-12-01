# Backup import and desktop v1.8.1-beta.1 implementation plan

Goal: Import a complete Lab Note backup ZIP from Data & Backup with local validation, explicit replacement confirmation, automatic recovery backup, template restoration and rollback.

Architecture: Python owns validation and restore. Browser uploads a bounded ZIP to a local-only token-protected preview endpoint, then commits its opaque staged import with explicit confirmation and expected current revision. Tauri continues to manage Python only. Public builds remain blank.

Constraints: No private data access. No cloud upload. Preserve existing stable portable artifacts and previous Beta. Keep 3 DOCX templates and MCP integrations bundled. Publish v1.8.1-beta.1 macOS arm64 DMG and Windows x64 NSIS only after both installation checks pass.

## Tasks
- [x] Backend: tests first for authentic exports, hash/schema/path validation, resource limits, local-only authorization, revision conflict, import historical records/templates, pre-import backup and failure rollback. Implement in app/backup_import.py with Store and HTTP integration.
- [x] UI: file selection and preview summary, explicit replacement checkbox/confirmation, errors and progress, reload after success. No destructive action on file selection. Add browser tests using temporary data.
- [x] Review backend and integrated feature independently. Fix findings and run full Python/browser/packaging tests.
- [x] Update application/Tauri/package versions, allowlist, release notes and README. Validate feature in packaged runtime. Build both platforms on validation branch, then publish from verified commit.
- [x] Update Pages desktop release entry, download URLs, cache parameters and migration instructions after assets exist. Verify deployment and release checksums.

## Review focus
- Malicious archives and malformed SQLite cannot escape temporary staging or mutate current data.
- Failed or interrupted import preserves or recovers both database and templates.
- Other tabs/agents cannot apply stale commands after replacement.
- Custom backup directory errors fail safely; new recovery copy is retained independently.
- Existing records are never silently overwritten and mobile clients cannot invoke import.

Validation checkpoint: 140 Python tests (one Windows-native test skipped on macOS), 26 Node/browser tests, 5 packaging tests, embedded macOS runtime import/MCP/EOF checks passed. Independent UI review issue fixed and re-reviewed; backend review fixes cover legacy schema, unavailable recovery and malformed entities. Cloud installation validation pending.

Review fix: upload reads and native folder selection run outside the store lock; two real-connection regressions pass. Data/template changes retain atomic recovery guards. Full browser suite (26) and embedded-runtime import checks passed again.

Final whole-branch review: slow response clients now release data/template locks before socket writes. Two real GET/POST socket regressions and all30 import tests pass; independent scoped re-review clean. Final fullPython140, browser26 and packaged-runtime checks passed.

## Completed publication

- Application/release commit: 281f366087a8965ceaf4203cd0bf90a5d177d3b9.
- Both installed-platform preflight checks passed: https://github.com/LumyQAQ/Lab-Note/actions/runs/46580614233.
- Both installed-platform publication checks passed: https://github.com/LumyQAQ/Lab-Note/actions/runs/46581924334.
- Release: https://github.com/LumyQAQ/Lab-Note/releases/tag/v1.8.1-beta.1.
- Pages application deployment passed: https://github.com/LumyQAQ/Lab-Note/actions/runs/46583174999. Live HTML/CSS/JS/archive bytes and desktop/mobile download entries verified.
- Downloaded macOS DMG SHA-256: 497fa845f7567c8f8a92daf84550cbe06bfb892cc75b260231865c19e19360eb.
- Downloaded Windows installer SHA-256: b869785773d308d6299c111368ae271e44821d25e5a00eebcad5b8810ab7c74a.
- Windows TCP-buffer-dependent test assumptions were replaced with a deterministic pause at the real response-write boundary; both tests still fail against the old locking implementation and pass on both platforms.
- Final local verification: 140 Python cases (one Windows-native case skipped on macOS), 26 frontend/browser tests, five packaging tests, embedded-runtime smoke; independent final code review clean.
- Stable portable release remains v1.7.1. No private user data was accessed or published.
