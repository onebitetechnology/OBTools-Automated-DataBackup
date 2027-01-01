# Windows incremental backup and OneDrive experience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce repeated verification work, guide replacement and schedule decisions, explain backup results and give an honest OneDrive setup check.

**Architecture:** Keep disk authority in the Windows worker, selection and automation decisions in the serialized main process, and presentation in the renderer. Treat performance, replacement, feedback and OneDrive as independently tested stages with a shared final qualification.

**Tech Stack:** Electron, Node test runner, Windows PowerShell 5.1 and PowerShell 7.

**Spec:** docs/superpowers/specs/2026-12-26-incremental-drive-experience-design.md

## Global Constraints

Keep existing browseable Latest Backup and Earlier Versions, retention, restore, legacy operation, beta restrictions and manual access.
No format migration, remote reporting, live task changes, publishing or installation in this work.
Use disposable datasets, simulated tasks and synthetic OneDrive accounts only. No new Microsoft login, cloud permissions, uploads, network verification or control of OneDrive.
Test first. Use an independent spec and quality reviewer for each task. Commit only named changes on codex/browseable-incremental-core; leave the unrelated readiness note local.
For each Windows suite below run both powershell.exe and pwsh with -NoProfile -ExecutionPolicy Bypass -File tests/windows/<suite>.ps1. Require exit 0 and actual assertions, not skipped cases.

## Review Focus

- Corruption after pointer publication must still prevent a clean result.
- Same-letter swaps between preview and confirmation must never redirect writes.
- Restart after replacement confirmation must not reactivate the old schedule, even after a failed first run.
- A short transfer or a stall must not imply that saving has finished.
- A skipped OneDrive worker exiting zero must not create a successful check.

---

### Task 1: Reduce verified final-save work

**Files:** windows/DataSafe.Transaction.ps1; tests/windows/Run-FinalSaveMetricsTests.ps1, tests/windows/Run-IncrementalRecoveryRegressionTests.ps1, new tests/windows/Run-ChangedSaveBenchmark.ps1.
**Interfaces:** Invoke-DataSafeTransaction and Set-DataSafeTransactionState retain signatures; use existing -MeasureBackup counters, no new file format.

- [ ] Add changedSameSize fixture: seed 25 files totalling 1 GB, change one byte in a 50 MB file, repeat on matched disposable trees and compare restored latest/prior hashes. Assert one normal post-pointer commit check, retained tree checks and zero duplicate versions on unchanged repeat. Inject corruption and interruption before/after pointer publication and check failure or safe verified recovery.
- [ ] Run Run-ChangedSaveBenchmark and Run-FinalSaveMetricsTests on baseline db83d86; record validation, hashes, writes, commit count and elapsed medians separately. Expect two commit checks instead of one.
- [ ] Consolidate adjacent validation in Invoke-DataSafeTransaction only on the ordinary applying-to-committed path where Set-DataSafeTransactionState necessarily rechecks ownership, pointer, manifest and tree. Retain recovery checks and explicit guards for terminal/no-op transitions. Inspect repeated journal computation; remove only proven duplicate pure work, never independent validation of disk data. No cross-mutation hash caching, dropped flushes or changed fault boundaries.
- [ ] Repeat both suites and Run-IncrementalTransactionTests, Run-IncrementalRecoveryRegressionTests, Run-IntelligentMoveTests; require reduced work and identical recovery/restore outcomes. Record actual comparative timings and any deferred unsafe shortcuts.
- [ ] Commit: Reduce repeated final-save checks without changing commit authority.

### Task 2: Read-only replacement preview

**Files:** windows/inspect-backup-catalog.ps1, windows/DataSafe.AppIntegration.ps1, backup-service.js, main.js, tests/windows/Run-BackupCatalogTests.ps1, tests/backup-service.test.js, tests/app-ipc.test.js.
**Interfaces:** add InspectReplacement action and service.previewReplacement(driveLetter) returning {reviewId, drive, folder, capacityBytes, freeBytes, requiredBytes, sources, disposition, knownId}; disposition is new, known, recover or blocked. Host owns IDs, identity, settings and paths.

- [ ] Test previewDoesNotEnroll: assert.equal(writes.length,0); distinguish duplicate labels, changed letters, returning original, known vs unrecognized repositories, unsupported media, insufficient reserve, stale catalog, ambiguous identity and nested/non-root selections.
- [ ] Run node --test tests/backup-service.test.js tests/app-ipc.test.js and Run-BackupCatalogTests; expect missing preview.
- [ ] Probe the explicitly selected removable root read-only. Validate real volume ID, eligible sources and beta limits; use existing plan space calculation including staging, metadata and reserve. Do not initialize a repository for preview. Reject uncertain estimates. Detect existing sets before offering new setup. Bind a single-use review ID to fresh config, sources, drive and catalog, expiring in ten minutes. Return actual incremental folder, not a legacy selection.
- [ ] Repeat tests; require passing with no config, status, task or destination mutation.
- [ ] Commit: Preview eligible replacement drives without adoption.

### Task 3: Durable replacement and explicit schedule choice

**Files:** backup-controller.js, backup-health.js, backup-service.js, main.js, tests/backup-controller.test.js, tests/backup-health.test.js, tests/backup-service.test.js, tests/app-ipc.test.js.
**Interfaces:** consume previewReplacement; add controller.confirmReplacement(reviewId), controller.reviewReplacementSchedule() and controller.resolveReplacement(reviewId, choice, schedule) for reuse, edit or off. Project safe pending state through dashboardHealth. Reuse existing review/enable/disable internals without nesting serial queues.

- [ ] Test replacementCutoff: assert.equal(scheduledCalls.length,0) after swap, stale token, task race, pending intent, crash between writes, failed first run, old drive return or dismissal. Verify explicit switch-back, preserved known records, task-install/removal failure, daily/weekly reminders, stale selection and pilot mismatch with a clean manual check.
- [ ] Run node --test tests/backup-controller.test.js tests/backup-health.test.js tests/backup-service.test.js tests/app-ipc.test.js; expect absent replacement methods.
- [ ] Serialize confirmation with backup operations. Recheck task state, review evidence, eligibility, space, volume and fresh catalog. Persist a validated pending record in the automation store that blocks scheduled dispatch before selecting the new incremental record. Preserve the previous schedule as data only, old history and known sets. Handle interrupted persistence with retry or explicit return, never silent resumption. Enforce identity again before writing. Keep the original valid schedule usable on simple reconnection before confirmation.
- [ ] Require fresh durable manual success for this destination, computer, sources and version before offering reuse. Support current pilot stale enrollment without re-enrollment. Bind review to actual displayed schedule and evidence; reject changed inputs. Verify Windows task and persistence before success, reset due time without old catch-up, preserve cleanup warnings. No usable proposal means normal manual schedule setup.
- [ ] Repeat tests and Run-AppFormatPolicyTests, Run-BetaAutomationTests; require valid old-store compatibility and zero unintended launches.
- [ ] Commit: Bind replacement scheduling to verified manual backups and consent.

### Task 4: Guided drive and schedule screens

**Files:** main.js, preload.js, app.js, backup-view.js, index.html, styles.css, tests/app-ipc.test.js, tests/backup-view.test.js.
**Interfaces:** expose previewReplacement, confirmReplacement, reviewReplacementSchedule and resolveReplacement from tasks 2–3 through narrow validated IPC. Use the existing recovery and settings screens.

- [ ] Test replacementJourney: assert Run backup disabled on mismatch; cancel sends no confirmation; an already verified pilot user sees the prior local time. Exercise new, known, recovery and blocked routes, pending retry, source edits, stale replies, dismissal/restart, all three choices and help.
- [ ] Run node --test tests/app-ipc.test.js tests/backup-view.test.js; expect missing controls.
- [ ] Offer Reconnect original drive, Set up replacement drive and Get help. Distinguish records by label, letter, folder, computer and date. Show capacity, free space, sources, destination, beta limitations, separate history/no erase and automation cutoff before confirmation. After selection offer the manual first backup, retry or explicit switch-back. Never auto-run on selection.
- [ ] After verification show actual frequency, local time/day, reminders, sources and drive. Offer Continue with previous schedule, Review or change schedule (prefilled, explicit save), Keep automatic backups off. Distinguish dismissal from Off. Keep a visible retry/help action and concise failure text. Preserve keyboard focus and existing dialogs.
- [ ] Repeat tests; require no raw worker messages or implicit consent.
- [ ] Commit: Guide Windows users through replacement and schedule reuse.

### Task 5: Plain-language results and short-transfer ETA

**Files:** backup-view.js, backup-service.js, app.js, tests/backup-service.test.js, tests/backup-view.test.js.
**Interfaces:** formatBackupBytes(bytes) → string; measureBackup(...).observe exposes validated bytesDone/bytesTotal during copying to projectBackupProgress. Existing scanSummary and history projection retain raw diagnostic counters separately.

- [ ] Test decimalSizes: assert.equal(formatBackupBytes(50000000),'50 MB'); include 0, 1, 1000, 1500000, GB, TB, rounding boundaries, negative/invalid values. Check singular/plural, mixed operations, empty copy, move/delete, metadata-only, history evidence and failed confirmation.
- [ ] Test shortTransfer: replay a 16-second copy and 36-second save, bursts, stale data, disconnect and confirmation. Assert no whole-job guess, duplicate saving text, zero countdown or unchanged ETA.
- [ ] Run node --test tests/backup-service.test.js tests/backup-view.test.js; expect raw bytes and missing short progress.
- [ ] Format decimal units with up to one fractional digit, promote rounded boundaries. Lead with “1 file updated (50 MB). Your previous version is available.” only for matching confirmed history; preserve accurate breakdowns and warnings. Render identical dialog/dashboard semantics.
- [ ] Prefer comparable clean history. Otherwise require at least four advancing samples over eight seconds with consistent rates before a short copy-only estimate; reset on stalls. Fall back to measured bytes, never extrapolate save time from source speed. Show “Keep your drive connected.” alongside saving, finishing only during confirmation.
- [ ] Repeat tests and require passing on short and long timelines.
- [ ] Commit: Make backup sizes and short-transfer progress understandable.

### Task 6: Actual local OneDrive probe and safe status

**Files:** windows/check-cloud-health.ps1, main.js, tests/app-ipc.test.js, tests/backup-safety.test.js, new tests/windows/Run-OneDriveSetupTests.ps1.
**Interfaces:** explicit -InteractiveCheck, exclusive with -Notify. Return a single structured result with outcome, requestId, provider, verificationScope, checkedAt, installation, accountConfigured, running and Desktop/Documents location states. No emails or paths. Host validates freshness and shape and merges cloud only.

- [ ] Test manualBetaProbe with injected Windows observations: installed per machine/user, absent/stopped, multiple accounts, equivalent roots, sibling-prefix and missing folders. Verify ordinary unattended beta remains skipped; assert no worker status writes for interactive checks.
- [ ] Test skippedExitZero with realistic markers, stale/wrong request, missing or duplicate output and failure. Assert no new successful timestamp, unrelated status including concurrent backup evidence preserved, no raw diagnostic data logged.
- [ ] Run Run-OneDriveSetupTests and node --test tests/app-ipc.test.js tests/backup-safety.test.js; expect unsupported interactive mode and false success.
- [ ] Implement the manual branch before the unattended beta skip. Use explicit grouping for PowerShell predicates, canonical case-insensitive existing directory roots, path component boundaries and account evidence. Keep legacy background behavior. Parse a request-bound result independently of exit success; only validated local-configuration results update last success. Preserve prior valid evidence on failure and sanitize logs, errors and recommendations.
- [ ] Repeat tests plus Run-AppFormatPolicyTests; require no access to real accounts or uploads in fixtures.
- [ ] Commit: Verify OneDrive setup locally without false successful checks.

### Task 7: Customer-facing OneDrive setup

**Files:** backup-view.js, app.js, index.html, styles.css, main.js, tests/backup-view.test.js, tests/app-ipc.test.js.
**Interfaces:** projectOneDriveSetup(cloud, now) → {title, message, checkedLabel, action, tone}; consume validated task 6 result in card and dialog.
- [ ] Test cloudSetupPresentation: assert no raw paths, email, exit text, inferred sign-in or upload claims. Cover never checked, old free text, positive, uncertain, stopped, missing folder, failed with prior check, retry, explicit open and help.
- [ ] Run node --test tests/backup-view.test.js tests/app-ipc.test.js; expect previous text and controls.
- [ ] Label card OneDrive setup and button Check OneDrive setup. Show observed facts, local time, concise next action and cloud-icon guidance. Offer retry, Open OneDrive when available and Get help. Never launch without a click or mistake opening a folder for checking sync. Keep retention only in Settings. Treat prior unstructured results as needing a fresh check.
- [ ] Repeat tests; require consistent dialog/card and preserved legacy settings.
- [ ] Commit: Explain OneDrive setup and next steps without technical output.

## Integration

- [ ] Run node --test, both PowerShell versions of Run-AppIntegrationTests, Run-BackupCatalogTests, Run-FinalSaveMetricsTests and Run-OneDriveSetupTests, and git diff --check db83d86..HEAD. Record skips and fixture limitations. Verify packaging with tests/windows/Test-AppPackage.ps1 in the Windows workflow.
- [ ] Independently review combined changes against the design, correct findings, re-review the fix diff and rerun affected checks.
- [ ] Push only the reviewed feature SHA and dispatch build-windows-installer.yml with mode=verify-build. Check run SHA and publish-qualified skipped. Report link, actual status, installer availability and follow-up USB and OneDrive checks.
