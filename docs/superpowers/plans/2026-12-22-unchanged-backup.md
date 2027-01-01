# Verified unchanged backups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Check unchanged backups without creating versions or repeating full destination reads.

**Architecture:** The desktop service opts into a worker verification path only against a clean baseline. The worker returns fresh evidence for an unchanged pointer; the service independently confirms it before health or scheduling can count it.

**Tech Stack:** Electron, Node test runner, Windows PowerShell 5.1 and PowerShell 7.

**Spec:** docs/superpowers/specs/2026-12-22-unchanged-backup-design.md

## Global Constraints

Desktop format 2 manual and scheduled only. Preserve operation locks, recovery first, authorization, full source SHA-256, one full destination validation on eligible runs, independent final confirmation, and existing ordinary commit checks.
No change tracking, pruning, new drive structures, metadata-only shortcuts or publishing. Disposable fixtures only. No paths or contents in timing records.
Use TDD and separate implementation and review agents per task. Commit only task files. Keep previous clients on the normal path. Do not enable the new opt-in in production until all consumers are ready.

## Review Focus

- Same-length edit with restored timestamp still detected (1).
- Empty folder or metadata-only changes are not unchanged (1).
- Old valid evidence cannot satisfy a new operation (2).
- Interrupted scheduled verification cannot clear a missed backup (3).
- A stale dashboard cannot show success on a replacement drive (4).

---

### Task 1: Opt-in worker verification

**Files:** windows/backup-engine.ps1, windows/DataSafe.AppIntegration.ps1, windows/DataSafe.Transaction.ps1, tests/windows/Run-AppIntegrationTests.ps1, tests/windows/AppIntegrationTestHelpers.ps1.
**Interfaces:** Optional -VerifyBaseline string (base64 JSON: transactionId, currentManifestId, computerId, folderName, volumeUniqueId, sourceFingerprint). Return existing app envelope with outcome verified-unchanged, verifiedAt, freshScan, fullTreeVerified, baseline, scanCounts, copyBytes and filesVerified, bytesVerified. Bind operation and destination as today.

- [ ] Add disposable worker tests: unchanged verifies once (`$result.fullTreeVerified -eq $true`, zero bytes, same pointer bytes, same journal/manifest lists); same-size/time edit, empty files, directory, metadata, rename, deletion and ordinary caller stay on transaction path. Corrupt, missing, extra or redirected destination entries, swapped drive and injected interruption cannot verify.
- [ ] Run `pwsh -NoProfile -File tests/windows/Run-AppIntegrationTests.ps1`; expect unsupported parameter before implementation.
- [ ] Add Test-DataSafeUnchangedPlan and Invoke-DataSafeUnchangedVerification before New-DataSafeTransaction after scheduled reauthorization. Compare complete restore inventories and counts, not just zero operations. Reuse Assert-DataSafeTransactionTree with baseline metadata tolerance; verify pointer/digest, ownership, drive, selection and authority before and after. Never turn recovery, warnings, errors or drift into success. Keep ordinary result path unchanged; clear per-run evidence at start. Send distinct checking progress.
- [ ] Run above with pwsh and powershell.exe; require pass, including actual copied worker.
- [ ] Commit worker and fixture changes.

### Task 2: Independent desktop evidence gate

**Files:** backup-service.js, main.js, tests/backup-service.test.js, tests/app-ipc.test.js.
**Interfaces:** runWorker adds optional verifyBaseline object serialized to task 1 switch. Persist verified-unchanged lastAttempt and lastClean with new operationId and verifiedAt, existing version identity and committedAt. No new lastCommitted.

- [ ] Test with fake ports: `assert.deepEqual(after.lastCommitted, before.lastCommitted)`, new clean operation, unchanged timing history. Reject ordinary replay, missing/invalid counters, stale time, changed config, warning, foreign computer/volume, changed pointer, cached-only catalog, failed status save. Check failed save cannot leave clean in-memory state.
- [ ] Run `node --test tests/backup-service.test.js tests/app-ipc.test.js`; expect new result rejected.
- [ ] Implement separate validateUnchangedEvidence gate against fresh pre/post catalogs, prior clean selection and task 1 contract. Validate exact IDs, nonnegative integer counts, zero changes/errors, verification completeness and current time window. Persist together before exposing changes. Keep production opt-in off until task 4; exercise with injected capability.
- [ ] Repeat focused tests; expect all pass.
- [ ] Commit service and adapter changes.

### Task 3: Health and scheduled completion

**Files:** backup-controller.js, backup-health.js, health-runtime.js, customer-care.js, tests/backup-controller.test.js, tests/backup-health.test.js, tests/health-runtime.test.js.
**Interfaces:** Consume task 2 verified-unchanged records in ready, settle and assessHealth.

- [ ] Test scheduled restart after durable verification (`assert.equal(journal.pending, undefined)`), retry idempotency, missing evidence, stale operation, prior manifest mismatch, approval/config change, interrupted persistence and unrelated manual check. Only exact matching scheduled verification settles the pending check on this path.
- [ ] Run `node --test tests/backup-controller.test.js tests/backup-health.test.js tests/health-runtime.test.js`; expect pending not settled on valid unchanged.
- [ ] Accept fresh verification time for health while preserving version age. Bind to enrollment, operation, config and prior pointer; leave ordinary settlement untouched. Prevent stale evidence clearing failures or sending misleading alerts.
- [ ] Repeat focused tests; expect all pass.
- [ ] Commit controller, health and test changes.

### Task 4: Display, measure and enable

**Files:** app.js, backup-view.js, main.js, backup-service.js, windows/inspect-backup-catalog.ps1, windows/backup-engine.ps1, tests/backup-view.test.js, tests/app-ipc.test.js, tests/backup-service.test.js.
**Interfaces:** Consume verified-unchanged and checking progress; enable verifyBaseline for eligible live desktop runs. Local aggregate milliseconds and counters per operation.

- [ ] Test `assert.match(view.message, /no changes found/i)`, separate original version timestamp, matching live selection only, interrupted/foreign/stale state never green, no copying/saving label or copy ETA training. Assert aggregate timing keys contain no file names or contents.
- [ ] Run `node --test tests/backup-view.test.js tests/app-ipc.test.js tests/backup-service.test.js`; expect missing projection and metrics.
- [ ] Render “Checked just now — no changes found” and “Last version saved …” with actual local dates for older checks. Measure launch, catalog parsing, source scan, planning, full verification, confirmation, UI completion, file/byte counts. Coalesce only equivalent simultaneous reads without bypassing fresh authorization or final checks; document any launches that must remain. Enable live opt-in.
- [ ] Repeat focused tests then `node --test` with package audit fixture; require zero failures, run Windows-only skips separately.
- [ ] Commit presentation, diagnostics and activation.

### Task 5: Qualification

**Files:** tests/windows/Run-UnchangedPerformanceTests.ps1, tests/windows/AppIntegrationTestHelpers.ps1.
**Interfaces:** Compare ordinary worker vs verified-unchanged on separate identical disposable fixtures using task 4 metrics.

- [ ] Assert `$afterJournalCount -eq $beforeJournalCount`, restore hash parity, one full Latest pass, zero copied bytes and stable version over three repeats per case. Include 1 GB/25 files, 1,000 small files and 30 previous transactions.
- [ ] Run `pwsh -NoProfile -File tests/windows/Run-UnchangedPerformanceTests.ps1` before wiring measurement; expect missing observations.
- [ ] Add fixture-only read counters and median comparison, preserving fixtures on failure. Report worker and end-to-end timing separately; no hard wall-time gate.
- [ ] Repeat benchmark; require integrity assertions and report medians. Run existing recovery, guided restore and legacy policy suites in both shells. Record limitations; never substitute synthetic results for USB measurements.
- [ ] Commit benchmark tests.

## Release gate

Independent whole-change review, fix/re-review findings, rerun tests and git diff --check. Push only reviewed feature branch; dispatch build-windows-installer.yml mode verify-build, verify exact SHA and publish-qualified skipped. No install. Physical USB trial after successful verification; under 20 seconds is a target, not a promise.
