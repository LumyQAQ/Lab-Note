# Backup import and desktop v1.8.1-beta.1 implementation plan

Goal: Import a complete Lab Note backup ZIP from Data & Backup with local validation, explicit replacement confirmation, automatic recovery backup, template restoration and rollback.

Architecture: Python owns validation and restore. Browser uploads a bounded ZIP to a local-only token-protected preview endpoint, then commits its opaque staged import with explicit confirmation and expected current revision. Tauri continues to manage Python only. Public builds remain blank.

Constraints: No private data access. No cloud upload. Preserve existing stable portable artifacts and previous Beta. Keep 3 DOCX templates and MCP integrations bundled. Publish v1.8.1-beta.1 macOS arm64 DMG and Windows x64 NSIS only after both installation checks pass.

## Tasks
- [x] Backend: tests first for authentic exports, hash/schema/path validation, resource limits, local-only authorization, revision conflict, import historical records/templates, pre-import backup and failure rollback. Implement in app/backup_import.py with Store and HTTP integration.
- [x] UI: file selection and preview summary, explicit replacement checkbox/confirmation, errors and progress, reload after success. No destructive action on file selection. Add browser tests using temporary data.
- [x] Review backend and integrated feature independently. Fix findings and run full Python/browser/packaging tests.
- [ ] Update application/Tauri/package versions, allowlist, release notes and README. Validate feature in packaged runtime. Build both platforms on validation branch, then publish from verified commit.
- [ ] Update Pages desktop release entry, download URLs, cache parameters and migration instructions after assets exist. Verify deployment and release checksums.

## Review focus
- Malicious archives and malformed SQLite cannot escape temporary staging or mutate current data.
- Failed or interrupted import preserves or recovers both database and templates.
- Other tabs/agents cannot apply stale commands after replacement.
- Custom backup directory errors fail safely; new recovery copy is retained independently.
- Existing records are never silently overwritten and mobile clients cannot invoke import.

Validation checkpoint: 140 Python tests (one Windows-native test skipped on macOS), 26 Node/browser tests, 5 packaging tests, embedded macOS runtime import/MCP/EOF checks passed. Independent UI review issue fixed and re-reviewed; backend review fixes cover legacy schema, unavailable recovery and malformed entities. Cloud installation validation pending.

Review fix: upload reads and native folder selection run outside the store lock; two real-connection regressions pass. Data/template changes retain atomic recovery guards. Full browser suite (26) and embedded-runtime import checks passed again.

Final whole-branch review: slow response clients now release data/template locks before socket writes. Two real GET/POST socket regressions and all30 import tests pass; independent scoped re-review clean. Final fullPython140, browser26 and packaged-runtime checks passed.
