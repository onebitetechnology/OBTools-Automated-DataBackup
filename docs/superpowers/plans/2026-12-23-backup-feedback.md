# Windows backup feedback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Distinguish manual verification from automation trouble, scope estimates honestly and measure the final save.

**Architecture:** Health validates evidence before projecting guidance. The service scopes estimates; the view labels them. The worker sends aggregate timings through the existing metrics channel.

**Tech Stack:** Electron, Node test runner, Windows PowerShell 5.1 and PowerShell 7.

**Spec:** docs/superpowers/specs/2026-12-23-backup-feedback-design.md

## Global Constraints

Windows incremental only. Keep schedule warnings visible and scheduled writes blocked. Never rebind, disable or remove tasks automatically.
No paths or file contents. No new disk scans, backup format changes or reduced checks.
Use disposable data. No publishing, installation or changes to live automation.

## Review Focus

- Setup plus stale verification must not imply success.
- Old enrollment on a reused drive letter must not authorize scheduled writes.
- Similar source sizes with different changed workloads must not share whole-run estimates.
- Stale applying samples must not imply imminent completion.
- Failed diagnostics must not change commit or recovery.

### Task 1: Separate schedule mismatch from verification

**Files:** backup-health.js, backup-controller.js, main.js, backup-view.js, app.js; tests/backup-{health,controller,view}.test.js and tests/app-ipc.test.js.
**Interfaces:** assessHealth(input) → summary with optional scheduleMismatchOnly boolean carried through displayHealth to projectBackupView(input).

- [ ] Add staleEnrollmentOnly: assert.equal(nextAction(input).action,'blocked'); assert.equal(summary.scheduleMismatchOnly,true). Exercise production-shaped verified-unchanged evidence, wrong source, stale catalog, incomplete evidence, extra issue and generic setup; assert no positive result for each adverse case. Assert modal and dashboard retain Settings guidance.
- [ ] Run node --test tests/backup-health.test.js tests/backup-controller.test.js tests/backup-view.test.js tests/app-ipc.test.js; expect missing flag/guidance failure.
- [ ] Derive flag only for validated current manual verification with mismatched enabled destination enrollment, clean current repository independent of automation, no other issues or pending work. Keep original scheduler and identity gates. Show “Backup checked — no changes found. Automatic backups need attention. Review your schedule in Settings.” with warning tone, not global success.
- [ ] Repeat test command; require pass.
- [ ] Commit scoped files: Separate verified manual checks from stale schedule warnings.

### Task 2: Scope estimates to measured work

**Files:** backup-service.js, backup-view.js, app.js; tests/backup-service.test.js, tests/backup-view.test.js.
**Interfaces:** measureBackup(...).observe(phase,work,now) → timing with etaSeconds and optional etaScope ('copy' or 'total'); projectBackupProgress(input) → etaText.

- [ ] Add coldUsbTimeline using 25 files, 1 GB, 189s copying, 246s verifying, 254–430s applying. Assert copy-only label, no numeric cold save, no premature finishing. Test comparable learned history, differing changed file/byte totals, expired samples, unchanged checks and terminal confirmation.
- [ ] Run node --test tests/backup-service.test.js tests/backup-view.test.js; expect cold whole-job estimate and premature finishing failures.
- [ ] Replace scan-based apply proxy with same-key comparable file and byte history for tree and changes (existing factor four, zeros match zeros). Use reliable live rate for cold copy only. Label “About 2 minutes of copying left. Saving and checking come next.” Drop stale estimates. Use “Saving changes — keep your drive connected.” when applying without trustworthy timing; reserve “Finishing up” for confirmation. Preserve clean history learning.
- [ ] Repeat tests; require pass.
- [ ] Commit scoped files: Distinguish copying from whole-backup estimates.

### Task 3: Measure final save

**Files:** windows/backup-engine.ps1, windows/DataSafe.Transaction.ps1, windows/DataSafe.Safety.ps1 (shared Get-DataSafeSha256), main.js, tests/app-ipc.test.js, tests/windows/Run-FinalSaveMetricsTests.ps1 (new).
**Interfaces:** -MeasureBackup → __OB_METRICS__ numeric allowlist: applyMs and {journalValidation,journalWrite,hash,commitCheck}Ms and corresponding Count fields. Inclusive timers may overlap; never sum as exclusive costs.

- [ ] Add disposable measured/unmeasured fixture asserting equal restored bytes, pointer and journal consistency, nonnegative durations, positive counts, no metrics leakage and unchanged failure handling. Test allowlist rejects strings, paths and negative values.
- [ ] Run node --test tests/app-ipc.test.js and powershell.exe -NoProfile -File tests/windows/Run-FinalSaveMetricsTests.ps1; expect absent metrics failure.
- [ ] Scope aggregate stopwatches to Invoke-DataSafeTransaction during normal apply. Time actual validation, durable writes, hash calls and commit checks separately, preserve exceptions, isolate reporting failures and clear instrumentation on exit. Extend main.js numeric filter.
- [ ] Repeat both tests and run fixture under pwsh; require matching outcomes and timings.
- [ ] Commit scoped files: Measure incremental final-save work without changing durability.

### Integration

- [ ] Independent spec and quality review after each commit, then whole-change review. Resolve findings and rerun affected tests.
- [ ] Run node --test tests/*.test.js with shell-expanded file list and git diff --check against design commit. Keep unrelated readiness edits out.
- [ ] Push reviewed feature branch only, dispatch build-windows-installer.yml with mode=verify-build, verify exact SHA and report run and artifact status.
