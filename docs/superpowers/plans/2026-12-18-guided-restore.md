# Guided restore implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recover latest, previous and deleted personal files to a safe new folder on this or a replacement Windows PC.

**Architecture:** A read-only Windows reader and verified copy worker operate independently of backup enrollment. Electron owns drive choice, a short-lived session and confirmation. A keyboard-accessible Restore Centre handles all three routes; legacy restore and Explorer browsing remain available.

**Tech Stack:** Electron, CommonJS, HTML/CSS, Windows PowerShell 5.1 and PowerShell 7, node:test, existing Windows fixture harnesses.

**Spec:** docs/superpowers/specs/2026-12-18-guided-restore-design.md

## Global Constraints

- Windows incremental format 2 only. No dependency on existing config, local identity, old paths, writable source or matching drive letter. No mutation of backup data, ownership, backup settings, tasks or health records. Keep legacy restore and backup validation intact.
- Treat all media and renderer input as untrusted. Only validated relative records under the chosen volume. No arbitrary path IPC, shell interpolation, preview, execution or automatic opening of files. Never follow links, device names, streams, traversal or unsafe aliases.
- Fresh “Recovered files” folder only, on another local volume outside known sync roots. No overwrites or merging. Verify length and SHA-256 before publishing files. Explicit confirmation, partial acknowledgement and honest outcomes.
- Preserve commit 0758c8d: support old UTC and new offset folders, Windows local times. No OS, application, ownership or whole historical snapshot restoration.
- Tests only in isolated disposable fixtures; no edits to live settings, scheduled tasks, backup drives or customer files. Independent subagent review per task and final review including 00e6ebd..HEAD. Feature branch only, verify-build only; no publishing, signing, merging, auto-install or version change.

## Review Focus

1. Different drive letter and username with old drive letter occupied: never access old paths (Task 1).
2. An unrelated corrupt older file must not prevent verified latest recovery (Tasks 1–2).
3. Folder substitution or volume swap after review: halt without writing through the replacement (Task 2).
4. A second confirmation or queued backup must not race the restore (Task 3).
5. Late asynchronous results must not revive an obsolete review or hide incomplete recovery (Task 4).

---

### Task 1: Portable read-only recovery index

**Files:** Create `windows/DataSafe.RecoveryIndex.ps1`, `tests/windows/Run-GuidedRestoreTests.ps1`. Reuse `tests/windows/AppIntegrationTestHelpers.ps1`.

**Interfaces:** Produce `Get-DataSafeRecoveryIndex([string]$DriveRoot)` → private volume identity and PCs with computerId, name, createdUtc, state, authority digest, issues and validated latest/history entries. Entries include stable key, group, source, relative path, kind, version, Windows local label, size, SHA-256, availability and private physical path. Produce `Get-DataSafeRecoveryPage($Index,$Query)` → safe projection, 100 rows/page and next cursor.

- [ ] **1. Write fixture tests.** Use real committed backups. Assert missing config/identity, old source removed, changed letter with inaccessible or sentinel old root, two same-name PCs with distinct IDs, empty folders and non-ASCII paths. Assert latest excludes superseded/deleted files, history preserves both kinds, old and new names resolve to the same local instant. Assert no reads of old roots, no tree changes, pagination without gaps. Duplicate IDs, forged history, malformed paths, bad pointer and pending writes block the affected set; missing archived bytes do not block Latest.
- [ ] **2. Run red:** `powershell -NoProfile -ExecutionPolicy Bypass -File tests/windows/Run-GuidedRestoreTests.ps1 -CasePattern Index`. Expect missing reader or failing assertions.
- [ ] **3. Implement** bounded discovery under DataSafe Backups. Verify pointer/digest and committed records; cross-check recorded repository paths lexically before rebasing in memory, never invoking write-side routines against old paths. Bind history to old entries and expected categories, resolve only known relative locations. Keep failures visible. Use literal search, scoped folder navigation and stable ordering. Implement -WindowsRoot and -CasePattern test parameters for packaged reuse.
- [ ] **4. Verify** same command with powershell and pwsh, zero failures. Run Run-BackupCatalogTests.ps1 with both.
- [ ] **5. Commit** only listed files: “Index portable incremental backups without enrollment”.

### Task 2: Plan and verify non-overwriting recovery

**Files:** Create `windows/DataSafe.RecoveryCopy.ps1`, `windows/guided-restore.ps1`; extend `tests/windows/Run-GuidedRestoreTests.ps1`.

**Interfaces:** Consume Task 1. Produce `New-DataSafeRecoveryPlan($Index,$Selection,[string]$TargetParent)` → private bound plan and public summary. `Invoke-DataSafeRecoveryPlan($Plan,[bool]$AllowPartial)` → status, verified/skipped/failed counts, issues, output folder. Worker accepts a private UTF-8 request file via -RequestPath, actions discover/list/plan/run, returns JSON via existing __OB_RESULT__: convention and progress records. Keep private plans and entry keys out of renderer.

- [ ] **1. Add copy tests** for single, nested, overlapping selections, empty directory, latest-all, previous and deleted file, partial archived folder, duplicate names, existing Recovered files, SHA mismatch, unreadable and missing files, zero available files, full disk, FAT32 size limits, long paths, sync roots, same volume, reparse substitution, drive swap, stale authority, interruption and retry. Assert untouched originals, verified bytes, unique output, no partial-file success and exact counters.
- [ ] **2. Run red:** Task 1 command with -CasePattern Copy. Expect missing planner/copy.
- [ ] **3. Implement** deterministic grouped destination mapping and preview without writes. Check target capacity, known sync roots including OneDrive and volume safety. Rebuild and compare authority and review before run, reject stale destinations, require explicit acceptance of omissions. Reserve a new directory exclusively, reject unsafe ancestors throughout, use no-follow handle checks, copy to exclusive temporary files, verify length/hash from disk and finalize without replacing. Preserve verified work on interruption. Isolate individual failures, stop on unsafe boundaries. Surface incomplete results even when all available files succeed. Never invoke a backup or alter source.
- [ ] **4. Verify** full guided suite in both shells; exercise the actual worker protocol with disposable requests, zero failures.
- [ ] **5. Commit** listed files: “Restore verified copies to a new local folder”.

### Task 3: Desktop session and operation safety

**Files:** Create `recovery-service.js`, `tests/recovery-service.test.js`; modify `main.js`, `preload.js`, `tests/app-ipc.test.js`, `electron-builder.config.js`, `tests/windows/Test-AppPackage.ps1`.

**Interfaces:** Consume Task 2 through hidden fixed-script execution independent of persisted config/status. Export `createRecoveryService(ports)`. Expose on onebiteDesktop: `chooseRecoveryDrive()`, `listRecovery({sessionId,pcId,mode,parentId,query,cursor})`, `reviewRecovery({sessionId,pcId,mode,entryIds,allLatest})` (opens destination picker), `runRecovery({reviewId,allowPartial})`, `cancelRecovery({sessionId})`, `openRecoveredFolder({resultId})`, `onRecoveryProgress(callback)` returning unsubscribe. Modes latest/history/newPC. Replies contain only public fields: PCs, rows, cursor, warnings, review counts, omission details, space, destination, partial flag, result counts, guidance codes and opaque IDs as applicable. Use the existing __OB_PROGRESS__: protocol with a dedicated recovery callback, never the default backup progress channel.

- [ ] **1. Write tests** for forged payloads, unexpected fields, renderer paths, canceled pickers, old sessions, replays, double submit, multiple windows, overlapping scheduled/manual/legacy operations, worker failure, safe folder opening and cleanup. Assert no persisted setup or backup success changes.
- [ ] **2. Run red:** `node --test tests/recovery-service.test.js tests/app-ipc.test.js`. Expect missing handlers/service.
- [ ] **3. Implement** strict sender and payload checks, main-owned picker paths, random opaque ID mappings scoped to sender and current selection. Expire idle sessions after 15 minutes and reviews after 5; consume once before awaiting, invalidate on cancel/reselection/navigation. Keep private requests in user-private temporary storage with cleanup. Bound messages and redact diagnostics. Serialize through withMainBackupOperation including legacy restore, revalidate queued work, guard quit during active copying. Open only a validated output directory from a completed result. Package and audit module.
- [ ] **4. Verify** same command passes plus `node --test tests/release-policy.test.js` with the matching Electron audit runtime.
- [ ] **5. Commit** listed files: “Bind restore reviews to trusted Windows selections”.

### Task 4: Customer-facing Restore Centre

**Files:** Create `recovery-view.js`, `tests/recovery-view.test.js`; modify `index.html`, `app.js`, `professional.css`, `electron-builder.config.js`, `tests/windows/Test-AppPackage.ps1`.

**Interfaces:** Consume Task 3. Export `createRecoveryView({document,desktop,getHelp})` returning `open()` and `close()`; load before app.js. Keep legacy controls and Explorer access separate.

- [ ] **1. Write UI tests** for first launch without setup, Settings entry, keyboard back/cancel, selecting another drive/PC, same-name PCs, search, multi-select across pages, deleted/previous choices, partial folders, latest-only all, safe text rendering, stale replies, review invalidation, duplicate clicks, progress, incomplete results, retry and help.
- [ ] **2. Run red:** `node --test tests/recovery-view.test.js tests/backup-view.test.js`. Expect missing guided UI.
- [ ] **3. Implement** “Restore files” on the first screen and Settings → Restore. Present the three routes from the spec with validated configured preselection when available, refresh, clear source/path/date/size labels, explicit old-PC choice and human-readable disambiguation. Explain history limits, personal files only, browser sign-in limits and sync risks. Show exact target/counts/bytes/space and all omissions before confirmation. Require separate “Restore available files only” acknowledgement. Disable conflicts and back during run; preserve focus, announce progress, reject stale replies, show verified/skipped/failed totals, Open recovered folder and Get help via existing preview. Retry requires fresh review. Replace obsolete browse-only copy, preserve non-desktop fallback and legacy restore.
- [ ] **4. Verify** same command passes plus IPC and release-policy tests. Check keyboard focus and layout at supported small-window size on disposable app data.
- [ ] **5. Commit** listed files: “Guide customers through everyday and replacement-PC recovery”.

### Task 5: Windows qualification and handoff

**Files:** Modify `.github/workflows/build-windows-installer.yml`, `tests/release-policy.test.js`, `tests/windows/Run-GuidedRestoreTests.ps1`, `tests/windows/Test-AppPackage.ps1`. Create `docs/guided-restore-test.md`.

**Interfaces:** Exercise Tasks 1–4 from packaged resources. Preserve existing workflow mode and artifact policy.

- [ ] **1. Add tests** for missing/stale recovery assets and both-shell verification gates. Add packaged disposable recovery of a real changed file, a deleted file and all latest files with no original source/identity; check bytes, source tree, local labels and existing target sentinel.
- [ ] **2. Run red:** `node --test tests/release-policy.test.js` and new packaged smoke against the prior build. Expect missing recovery coverage/assets.
- [ ] **3. Implement** both-shell guided tests before packaging and smoke using -WindowsRoot dist/win-unpacked/resources/windows after packaging. Audit every new resource against source. Document customer test steps and separate simulated from real replacement-PC checks. Do not change publication logic.
- [ ] **4. Verify** `node --test` with Electron audit runtime; run isolated Windows suites under both shells including actual-worker qualification for the otherwise skipped test. Verify old/new labels, legacy restore and packaging regression results. Report any failure or skip.
- [ ] **5. Commit** listed files: “Qualify guided recovery in nonpublishing Windows builds”.

## Controller handoff after clean reviews

After every task passes independent review, review the full range from 00e6ebd including the time-zone fix. Resolve blocking findings and rerun affected gates. Confirm clean status, branch and exact SHA. Push only codex/browseable-incremental-core without force, verify remote SHA and dispatch build-windows-installer.yml once with mode=verify-build. Check the run SHA, verification result, skipped publication and retained installer artifact. Report the exact run and readiness; do not equate dispatch with passing or install anything.
