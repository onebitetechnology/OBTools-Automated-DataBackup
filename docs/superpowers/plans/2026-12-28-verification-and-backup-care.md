# Verification and backup care Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Speed up full verification and make elapsed time, local dates and overdue backups understandable.

**Architecture:** The Windows worker owns verified reads and timestamps. The Electron host validates measurements, keeps separate timing and incident evidence and routes notifications; the renderer presents the same facts on each surface.

**Tech Stack:** Windows PowerShell 5.1 and PowerShell 7, Electron, Node test runner.

**Spec:** docs/superpowers/specs/2026-12-28-verification-and-backup-care-design.md

## Global Constraints

Read the spec with this plan. Use disposable fixtures for writes. No live USB tests, clock or schedule changes, installation, support submission, remote reporting, publishing or format migration.
Keep Latest Backup and Earlier Versions browseable. Preserve recovery, retention, scheduling, rollback, compatibility and the existing beta restrictions.
Never substitute journal records, metadata, prior hashes or sampling for reading files. Keep full SHA-256 verification, locking, volume and pre/post authority checks.
Use only codex/browseable-incremental-core. Leave the readiness review and existing follow-up notes local. Commit by explicit paths only.
In each task run the listed Node files with node --test and each Windows suite with both powershell.exe and pwsh -NoProfile -ExecutionPolicy Bypass -File tests/windows/<name>.ps1. Require exit 0 and actual assertions. Record RED and GREEN commands, counts and limitations for a fresh independent review before proceeding.

## Review Focus

- A short read must not be confused with EOF, even on the last block (1).
- A delayed Windows date response must not replace newer evidence (2).
- A large file must advance progress before its digest is complete without claiming success (3).
- Unexpected USB stalls must not leave a frozen estimate on either surface (3).
- A restart or a new daily slot must not repeat the warning for an unresolved incident (4–5).

---

### Task 1: Full-byte reader and comparison

**Files:** windows/DataSafe.Safety.ps1, windows/DataSafe.Transaction.ps1, windows/backup-engine.ps1, main.js, tests/app-ipc.test.js, tests/windows/Run-FinalSaveMetricsTests.ps1; create tests/windows/Run-VerificationReadTests.ps1 and tests/windows/Run-VerificationReadBenchmark.ps1.
**Interfaces:** Get-DataSafeVerificationDigest(Path,ExpectedLength,Metrics,OnBytes) returns the existing uppercase SHA-256 string. OnBytes(deltaBytes) is optional. Keep Invoke-DataSafeUnchangedVerification compatible. Allowlist verificationBytes, verificationReads, verificationReadMs, verificationHashMs and verificationOtherMs alongside verificationMs.

- [ ] Test fullRead: assert digest equals baseline on empty, short-read and 1 MiB + 1 byte cases; require failure on premature EOF, injected IO exception, extra bytes, corruption retaining size/time, reparse, changed authority and missing/extra files. Assert diagnostics exclude identifiers and negative values.
- [ ] Run Run-VerificationReadTests and tests/app-ipc.test.js. Expect missing reader and fields.
- [ ] Implement a single bounded sequential reader, starting with 1 MiB requests, hashing only bytes returned, disposing on all exits. Opt in only for unchanged tree verification. Retain path, metadata, sharing and structure guards. Use non-overlapping timers, aggregate without file paths and count application reads, not physical IO.
- [ ] Benchmark baseline and candidate in Run-VerificationReadBenchmark with three alternating pairs per workload and shell: 1,000,000,000 bytes across 25 files and 256 small files. Compare medians, identical digests and read counts with equivalent counters. Note cache effects; investigate >5% median slowdown with a second batch. Reject a repeat regression or no large-file read reduction.
- [ ] Rerun red checks plus Run-FinalSaveMetricsTests. Require clean results and unchanged corruption detection.
- [ ] Commit: Optimize and measure full unchanged verification reads.

### Task 2: Windows-local dates

**Files:** windows/manage-health-task.ps1, main.js, preload.js, app.js, backup-view.js, recovery-view.js, backup-health.js, tests/app-ipc.test.js, tests/backup-view.test.js, tests/recovery-view.test.js, tests/backup-health.test.js; create tests/windows/Run-DisplayTimeTests.ps1.
**Interfaces:** displayOffsets(epochMs[]) returns validated minute offsets keyed by instant. Reuse trusted per-instant Windows offsets first; formatDisplayTime(value, offsetMinutes) renders local time or explicitly labeled UTC.

- [ ] Test albertaClock: assert 2026-12-28T15:18:16.797Z → 9:18:16 AM at −360 minutes, not 8:18. Cover summer, historical transitions, a second zone, missing and invalid values, delayed replies, previous OneDrive result after retry failure, legacy records and no conversion of schedule wall times.
- [ ] Run Run-DisplayTimeTests and the four listed Node files. Expect missing batch conversion and incorrect fallback.
- [ ] Use a read-only Windows TimeZoneInfo batch operation, separate from task mutation. Validate and deduplicate integers, cap batches at 128, use a bounded timeout, discard stale replies and never invoke a shell per row. Apply to dashboard, dialog, OneDrive, history, recovery, settings and warnings; preserve UTC storage and filenames.
- [ ] Rerun red checks plus Run-BetaAutomationTests. Require passing and unchanged scheduling semantics.
- [ ] Commit: Render customer dates using Windows rules at each instant.

### Task 3: Verification progress and final-save ETA

**Files:** windows/DataSafe.Transaction.ps1, windows/backup-engine.ps1, main.js, backup-service.js, backup-view.js, app.js, tests/windows/Run-VerificationReadTests.ps1, tests/app-ipc.test.js, tests/backup-service.test.js, tests/backup-view.test.js.
**Interfaces:** Extend checking work with verifiedBytes, verificationTotalBytes, verifiedFiles, verificationTotalFiles (nonnegative safe integers). Use etaSeconds and scope checking. Keep verificationHistory separate from timingHistory, at most five clean samples per destination, matched by source key and workload.

- [ ] Test checkingTimeline: replay 39 s and 109 s checks, advance inside one large file, distinguish bytes processed from files fully verified. Assert no prediction of success, no learning across destinations or from incomplete/failed/stalled runs. Cover empty work, stale or decreasing counters, unknown totals, disconnect and legacy progress.
- [ ] Test savingTimeline: replay the 50 MB change with a stale estimate at 56 s. Assert both surfaces show “Still saving your changes. Keep your drive connected.” until progress or confirmation, never zero remaining.
- [ ] Run Run-VerificationReadTests and the three Node files. Expect single checking marker, suppressed estimates and missing fallback.
- [ ] Aggregate Task 1 byte deltas, emit initial/final and throttled intermediate markers at most twice a second. Preserve scan totals, validate operation and phase boundaries. Prefer comparable clean history or four consistent advances over at least eight seconds. Label verification-only ETA; otherwise show measured work. Refresh save estimates only from real progress; expire stale values without hiding the reminder.
- [ ] Repeat tests, including no progress after failure and no success before authoritative confirmation. Recheck the reader benchmark with progress enabled.
- [ ] Commit: Show measured verification progress and reliable save guidance.

### Task 4: Persist and escalate blocked backups

**Files:** backup-health.js, backup-controller.js, tests/backup-health.test.js, tests/backup-controller.test.js, tests/windows/Run-BetaAutomationTests.ps1.
**Interfaces:** assessHealth(input) adds overdueIncident {reason, dueAt, lastVerifiedAt} or null. Persist incident and notification evidence using compatible namespaced receipt strings scoped to enrollment. Never substitute receipts for a successful check or dispatch intent.

- [ ] Test blockedRepeat: assert zero escalation at 18:37 and 18:52, one at 19:07 for the same due time with reminders off. Repeat with reminders on, earlier accepted or failed alerts, delayed first wake, running check, distinct urgent failure, restart, later slot, disable, source/drive change, early recovery and recurrence.
- [ ] Run both Node files. Expect no escalation when reminders are off.
- [ ] Record the first due blockage and require a subsequent blocked check at least 30 minutes after due. Deduplicate across restarts and slots, including a previous accepted alert for that blockage. Allow one escalation request after an earlier failed notification. Persist dashboard state even if suppressed. Clear on verified recovery including unchanged, not mere reconnection. Preserve urgent alerts, retry behavior and explicit reset boundaries.
- [ ] Repeat Node files plus Run-BetaAutomationTests; confirm no added dispatch, retry, or changed legacy task authority.
- [ ] Commit: Escalate persistent missed backups without repeating notifications.

### Task 5: Support and customer warning

**Files:** health-runtime.js, main.js, preload.js, app.js, backup-view.js, index.html, styles.css, tests/health-runtime.test.js, tests/app-ipc.test.js, tests/backup-view.test.js, tests/customer-care.test.js.
**Interfaces:** Consume overdueIncident and Task 2 timestamps; route incident clicks to existing support:show guidance while preserving unrelated alert behavior.

- [ ] Test overdueSupport: assert last verified or never verified, accurate offline and other cause-specific actions, accessible Contact One Bite Technology, and explanation of the reminder exception. Exercise foreground, background, process exit, unsupported notifications, suppression and cold-start routing without sending data.
- [ ] Run the four Node files. Expect missing route and warning.
- [ ] Render persistent dashboard guidance. Use exact offline copy in spec. Route warning clicks to support, handle startup readiness and keep dashboard fallback independent of Windows delivery. Do not send logs or contact anyone. Document unsupported activation cases and the packaged Windows click test.
- [ ] Repeat the four Node files; require independent support access after failed toast and warning removal only after verified recovery or explicit reset.
- [ ] Commit: Connect overdue backup warnings to customer support.

## Integration and handoff

- [ ] Run node --test, git diff --check d42e17c..HEAD, both shells for Run-AppIntegrationTests, Run-IncrementalTransactionTests, Run-IncrementalRecoveryRegressionTests, Run-BetaAutomationTests, Run-FinalSaveMetricsTests, Run-DisplayTimeTests and Run-VerificationReadTests. Record skips, medians and limits.
- [ ] Independently review the combined diff against the spec. Resolve material findings, review the fix diff and rerun affected suites.
- [ ] Push the reviewed SHA only to codex/browseable-incremental-core; verify remote SHA. Dispatch build-windows-installer.yml with mode=verify-build only. Check matching run, publish-qualified skipped, both Test-AppPackage.ps1 steps and installer availability. Report run link and actual status. Leave cold USB, notification visibility and real support navigation for hands-on beta acceptance.

