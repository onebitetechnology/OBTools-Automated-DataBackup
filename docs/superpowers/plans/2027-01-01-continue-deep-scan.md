# Continue Deep Scan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Continue an interrupted Deep Scan within Apps & Email, with amber incomplete status.

**Architecture:** Keep a single worker waiting on a fixed stdin command at a cooperative budget boundary. Return validated interim snapshots to Electron; only the main process controls the worker.

**Tech Stack:** Windows PowerShell 5.1, PowerShell 7, Electron, Node test runner.

**Spec:** docs/superpowers/specs/2027-01-01-continue-deep-scan-design.md

## Global Constraints

90 seconds or 250,000 entries per slice; read-only, session-only; preserve existing safety checks, exclusions and report schema. No backup changes.

## Review Focus

1. A replaced parent folder must not redirect reads into a junction or cloud placeholder.
2. A partly counted profile must not inflate final totals or appear protected.
3. A dead worker or stale output cannot resume a different session.
4. A second slice must not reset the counter or exceed the original per-slice signal budget.
5. Closing or changing settings while paused must discard all resumable state.

---

### Task 1: Worker

Modify windows/DataSafe.ApplicationScan.ps1 and windows/scan-applications.ps1; test tests/windows/Run-ApplicationScanTests.ps1.

- [ ] Add tiny-budget synthetic cases: assert repeated resumes equal uninterrupted counts and bytes, safety after ancestor replacement, no stale settings, and no pause in standard mode.
- [ ] Run powershell -NoProfile -File tests/windows/Run-ApplicationScanTests.ps1; expect missing pause behavior.
- [ ] Add an optional Deep-only pause callback at Assert-Budget. Snapshot incomplete owners without mutating inventory. Emit one line PAUSED followed by a space and compact partial report JSON; wait for exactly continue on stdin. Revalidate settings and active traversal paths before resuming, reset slice clock and entry budget, retain cumulative progress. EOF cancels. Final report remains plain JSON on exit.
- [ ] Run the same suite under powershell and pwsh; expect both green. Commit worker and tests by path.

### Task 2: Worker lifecycle

Modify application-scan.js, preload.js and tests/application-scan.test.js. Keep main.js frame and run ID validation.

- [ ] Test scan('continue',onPhase) without pause, repeated slices, stale output, malformed frames, process death, busy, cancel and cumulative counts beyond 250000.
- [ ] Run node --test tests/application-scan.test.js; expect continuation failures.
- [ ] Parse bounded interim lines only for Deep Scan. Resolve {ok:true,report,canContinue:true} only for validated partial snapshots. Suspend watchdog while paused; rearm 105 seconds and reset per-slice bounds on continue. Allow only safe cumulative integers across preload and service. Retire the old worker on cancel, exit or replacement. Never forward arbitrary input.
- [ ] Rerun focused tests; expect green. Commit service and tests by path.

### Task 3: Dialog and integration

Modify index.html, professional.css, application-scan-view.js and tests/application-scan-view.test.js.

- [ ] Test button visibility, cumulative progress, retained results, amber partial vs normal completion, close, Stop, new scan, settings invalidation and expired session.
- [ ] Run node --test tests/application-scan-view.test.js; expect missing button and status failures.
- [ ] Bind application-scan-continue to scan('continue') with a fresh run ID. Use the spec text and --pro-amber. Keep existing results until replaced. Cancel paused sessions on invalidation and ignore late events. Offer fresh Deep Scan if continuation fails.
- [ ] Rerun focused tests; expect green. Commit dialog and tests by path.
- [ ] Independently review each task and combined change; exercise actual worker pipes with disposable fixtures. Run node --test, both scanner shell suites and git diff --check. Resolve failures before push.
- [ ] Push codex/browseable-incremental-core and dispatch build-windows-installer.yml with mode=verify-build only. Verify exact SHA and run status; do not publish.
