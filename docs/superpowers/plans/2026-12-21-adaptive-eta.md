# Adaptive Backup Estimate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Windows customers a realistic, updating estimate of remaining backup time without slowing the backup.

**Architecture:** Existing worker events carry throttled counters. The main process combines these with recent clean timings; the renderer presents approximate time and current activity.

**Tech Stack:** Windows PowerShell 5.1, PowerShell 7, Electron, Node test runner.

**Spec:** docs/superpowers/specs/2026-12-21-adaptive-eta-design.md

## Global Constraints

Windows incremental backups only. Preserve legacy timing, scheduled operation, verification, recovery and commit rules. No extra disk scan, dependencies, file names in new progress data or changes to backup format. Estimates never establish success. Use disposable fixtures only; no live backup, settings or installation changes.
Use apply_patch and commit only task files. Run named Windows scripts in both powershell.exe and pwsh with -NoProfile -ExecutionPolicy Bypass -File. Require selected tests passing and exit 0.

## Review Focus

1. Many tiny files must not flood events or logs (T1).
2. A first backup with a large file must report work before the file completes (T1).
3. A no-change scan still needs time for verification and commit (T2).
4. A stalled drive or late event from another run must not leave a misleading countdown (T2/T3).
5. Reopening the window mid-backup must not reset elapsed time or imply success (T3).

---

### Task 1: Measured worker progress

**Files:** windows/backup-engine.ps1, windows/DataSafe.Manifest.ps1, windows/DataSafe.Transaction.ps1, tests/app-worker-integration.test.js, tests/windows/Run-AdaptiveProgressTests.ps1 (new).

**Interfaces:** Keep __OB_PROGRESS__: and existing identity/phase fields. Add optional work object of nonnegative safe integers {filesChecked,bytesScanned,filesTotal,bytesTotal,filesDone,bytesDone} and activity string (scanning, copying, verifying, applying) inside work. Totals/done are phase-local, absent when unknown. Keep outer staging phase for copying and verification.

- [ ] Add disposable tests for scan, multi-chunk copy, verification, no changes and burst throttling. Assert actual worker emits matching identity and counters; no path leakage, no extra pipeline objects. Use a controlled clock or unthrottled callback capture for the mid-file assertion so fast CI disks need no sleeps: assert.ok(events.some(e=>e.work?.bytesDone>0 && e.work.bytesDone<e.work.bytesTotal)).
- [ ] Run tests/windows/Run-AdaptiveProgressTests.ps1; expect missing counters.
- [ ] Instrument existing loops with optional trailing progress callbacks and bounded chunk reporting for large copies. Count actual completed work, separate verification from copy, preserve flush, hash checks, output types and journal order. Emit on transitions and at most once per second otherwise, bypassing captured pipeline output. Isolate reporting failures.
- [ ] Run focused script and tests/windows/Run-AppIntegrationTests.ps1 in both shells; require checks above and ordinary backups passing.
- [ ] Commit “Measure incremental scan, copy and verification progress”.

### Task 2: Adaptive timing and operation isolation

**Files:** backup-service.js, main.js, tests/backup-service.test.js.

**Interfaces:** Consume T1 work via runWorker onProgress. Add optional timing {etaSeconds, sampledAt, activity, filesChecked} to published progress and activeOperation. etaSeconds is a positive integer or null, sampledAt ISO UTC, activity and filesChecked follow T1. Keep history private in status.appBackups[destinationId].timingHistory.

- [ ] Add fake-clock tests for cold start, repeat, slowing throughput, zero bytes, failed attempt, out-of-order events, invalid counters, changed selection and destination. Assert positive finite ETA only with evidence, no learning from failure, no phase percentage as time, no late publish.
- [ ] Run node --test tests/backup-service.test.js; expect missing timing.
- [ ] Bind measurements to active operation, destination and format; ignore regressions. Keep last five valid clean runs for matching enabled source configuration (opaque key), bounded numeric phase durations and counts only, through existing status write. Exclude private history from public projections. Avoid logging every counter event.
- [ ] Use median comparable phase durations for remaining stages and a smoothed rate for remaining bytes and/or files, including verification and final overhead. Recompute on new observations; return null for insufficient evidence, invalid clocks or exhausted predictions. Preserve terminal authority and existing backup behavior even without timing.
- [ ] Rerun service tests and node --test tests/backup-controller.test.js; require zero failures.
- [ ] Commit “Adapt remaining time to measured throughput and successful backups”.

### Task 3: Customer-facing time and activity

**Files:** app.js, backup-view.js, tests/backup-view.test.js.

**Interfaces:** projectBackupProgress({operation,progress,now}) consumes T2 timing for matching active operation and returns label, elapsedSeconds, indeterminate:true, percent:null, etaSeconds and etaText.

- [ ] Test sample formatting, first scan, long silence, window reopen, old worker, slow or disconnected drive and completion. Assert 150 seconds displays “About 3 minutes remaining”, 45 “Less than a minute remaining”, no numeric estimate when stale, no early success. Replace obsolete not-available assertion.
- [ ] Run node --test tests/backup-view.test.js; expect missing adaptive copy.
- [ ] Render current activity and localized checked count in dashboard/modal. Use existing timer and trusted start time; age estimates between updates, suppress after 30 seconds without a fresh sample or once expired. Use plain-language preparation, calculation and finishing messages. Preserve legacy timing and operation guards.
- [ ] Rerun focused tests; require zero failures.
- [ ] Commit “Show plain-language adaptive backup estimates”.

## Final verification

- [ ] Run full node --test with Electron fixture, and both shells on tests/windows/Run-IncrementalEngineIntegrationTests.ps1 and tests/windows/Run-AppIntegrationTests.ps1 for real worker coverage. Explain skips. Check clean status and git diff --check 7a386fd..HEAD.
- [ ] Independent whole-branch review from 7a386fd, resolve findings and repeat affected checks.
- [ ] Fast-forward push only codex/browseable-incremental-core. Verify remote SHA and check for duplicates. Dispatch build-windows-installer.yml once with mode=verify-build. Verify the exact run, skipped publication and available artifact before calling it ready. No release, merge or install.
