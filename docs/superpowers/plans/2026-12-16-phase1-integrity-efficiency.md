# DataSafe Phase 1 — integrity, redundancy and efficiency implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Never claim a restore without checking its contents; never trust a timestamp alone or duplicate unchanged payloads in incremental mode.

**Architecture:** Keep the Windows workers, independent legacy snapshots, ordinary incremental Latest Backup and partial history. Prefer checking bytes over trusting file metadata. Remove redundant work where verification remains intact, not by linking files across recovery points.

**Tech Stack:** Windows PowerShell 5.1-compatible code, PowerShell 7, Electron/Node, Robocopy, SHA-256.

**Spec:** DataSafe-Audit-2026-12-16.md in the parent desktop workspace, sections 1 and 5, plus approved redundancy extension summarized here.

## Global Constraints

Use disposable local test roots only. No live settings, tasks, existing backups, migration, deployment or format changes.
Retain independent browseable copies, drive identity, locking, capacity checks, deletion protection, crash recovery and checksum verification.
Do not make incremental mode the default or resume automation. No shared hard links, proprietary containers or silent exclusions.
Use test-first changes, commit by path, run node --test and focused PowerShell checks, and report failures and skips. Separate implementation and independent review for each task, then review the entire Phase 1 diff.

## Review Focus

- Equal dates and sizes can hide different contents in either copy direction.
- Missing, empty or unreadable sources must not authorize destructive recovery.
- Metadata-only changes must not create duplicate history.
- Nested roots, cloud placeholders and near-prefix siblings must be distinguished.
- Zero-byte runs must still detect destination corruption and publish authoritative results.

---

### Task 1: Verify restore and rollback

**Files:** windows/restore-snapshot.ps1, windows/DataSafe.Safety.ps1, tests/windows/Run-RestoreIntegrityTests.ps1 (new), tests/backup-safety.test.js.
**Interfaces:** Keep restore plan/run CLI and journal contract. Extend Assert-CopyMatches with expected inventory and exact-set mode.

- [ ] Create disposable worker regression fixtures: same-time and one-second-apart AAAA vs BBBB, current-only and snapshot-only files, alternate folder and single-file cases. Assert actual bytes, preserved extras, safety bytes and journal states.
- [ ] Run pwsh -NoProfile -File tests/windows/Run-RestoreIntegrityTests.ps1. Confirm original-folder false success before changing code.
- [ ] Pin expected files to verified index entries before copy. Strictly enumerate safety data. Reject missing indexed files even for an apparently empty source; allow genuinely empty folders. Force conflicting copies even when Robocopy considers them equal. Keep merge semantics for forward restore.
- [ ] Verify all expected output hashes before success. Verify safety inventory before rollback and exact restored file set afterward; never mirror from missing/incomplete safety data. On uncertainty retain the safety copy, report failure and its location.
- [ ] Inject skipped copies and failures in a test-only worker fixture. Assert rollback restores original bytes and removes introduced files, and bad rollback cannot report success. Wire into Windows Node tests. Rerun focused suite and node --test, require zero failures; commit restore changes.

### Task 2: Detect hidden content changes without recopying unchanged data

**Files:** windows/DataSafe.Manifest.ps1, tests/windows/Run-IncrementalManifestTests.ps1, tests/windows/Run-IncrementalEngineIntegrationTests.ps1.
**Interfaces:** Keep New-DataSafeSourceManifest arguments and schema; Compare-DataSafeManifests still separates content and metadata.

- [ ] Add selected-file and folder cases preserving exact time and size after AAAA becomes BBBB. Require one content change, correct Latest and previous bytes, then zero payload and no added history on repeat. Test timestamp-only change with identical bytes.
- [ ] Run pwsh -NoProfile -File tests/windows/Run-IncrementalManifestTests.ps1 and confirm missed change.
- [ ] Replace metadata-only hash reuse with one fresh content hash per included file during scan. Preserve previous-manifest validation, deterministic traversal and long paths. Update zero-hash expectations to one scan read per file, not zero verification. Treat unreadable content as a blocking scan error.
- [ ] Run manifest, plan and engine integration suites with pwsh -NoProfile -File tests/windows/Run-Incremental<Suite>Tests.ps1 (Manifest, Plan, EngineIntegration). Check metadata-only copyBytes=0 and unchanged history. Commit scanner changes.

### Task 3: Prevent accidental double selection and unsafe omissions

**Files:** windows/backup-engine.ps1, windows/DataSafe.Manifest.ps1, tests/windows/Run-IncrementalEngineIntegrationTests.ps1, tests/windows/Run-IncrementalManifestTests.ps1.
**Interfaces:** Use Test-BackupJobPlan resolved paths and worker scan errors. Do not invalidate existing on-disk manifests.

- [ ] Test nested folder and selected child file in either order, case variants, Docs vs Docs2, disabled selections and a previously included subtree replaced by a disposable junction. Confirm old duplicate scan or false deletion with focused manifest and engine tests.
- [ ] Before new incremental scans, reject overlapping enabled roots with a clear instruction naming both selections. Preserve existing legacy schedules. For formerly covered paths now skipped as reparse points, block uncertain deletions without following links or requesting cloud downloads. Keep normal Chromium exclusions.
- [ ] Rerun both suites. Require previous commit and files untouched on blocked attempts, siblings and ordinary exclusions still work. Commit by path.

### Task 4: Cut redundant reads and report real savings

**Files:** windows/DataSafe.Transaction.ps1, windows/DataSafe.IncrementalPlan.ps1, windows/backup-engine.ps1, backup-view.js, tests/windows/Run-IncrementalTransactionTests.ps1, tests/windows/Run-IncrementalEngineIntegrationTests.ps1, tests/backup-view.test.js, docs/release/phase1-efficiency.md.
**Interfaces:** Reuse diff file counts and copyBytes. Add optional scanCounts fields for added, contentChanged, metadataChanged and unchanged files. No durable transaction schema changes.

- [ ] Measure unchanged-file destination hash calls; test zero-op corruption refusal and recovery, same relative paths across different sources, mixed changes and absent counts in older results. Run transaction suite and node --test tests/backup-view.test.js to demonstrate redundant pass and missing summary.
- [ ] Index new operations once by case-insensitive source ID + NUL + relative path. Skip redundant metadata pass only for fresh zero-operation runs without pending intent. Keep baseline, final and postcommit verification and commit identity. Test interrupted recovery separately.
- [ ] Reuse existing planner diff counts without rescanning; show confirmed incremental totals and bytes copied in plain language. Do not infer a successful scan from recovery, or a savings percentage from missing counts. Distinguish zero-length new files from no changes.
- [ ] Run transaction, engine integration, recovery regression and final regression suites and node --test. Compare small repeatable before/after fixtures with unchanged, modified, renamed, moved and identical files; record reads, payload bytes, history and timing separately. Document whole-file costs, independent duplicate paths, legacy recopy, cache and placeholder limitations, remaining journal and cleanup overhead. Commit efficiency changes and evidence.

## Acceptance

Review each task for requirements and code quality, repair findings and re-review. Re-run aggregate tests and compare actual file bytes independently. Report what remains untested, including removable media, installed app and large real-world workloads. No release or installation in this phase.
