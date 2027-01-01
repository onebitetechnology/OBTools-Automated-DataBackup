# DataSafe dashboard and application scanner implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Resolve overlapping backup warnings and make discovery understandable, responsive and safe for local OneDrive data.

**Architecture:** Keep health projection separate from action authorization. The PowerShell worker owns filesystem decisions; Electron validates bounded summaries and fixed activity signals before the renderer presents them. Do not connect discovery to the backup engine.

**Tech Stack:** Electron, vanilla JS/HTML/CSS, node:test, Windows PowerShell 5.1 and PowerShell 7, Windows Cloud Files metadata.

**Spec:** docs/superpowers/specs/2026-12-31-dashboard-scanner-design.md

## Global Constraints

Keep the scanner manual, read-only and limited to the current user's existing local scope. No downloads of cloud files, provider refreshes, network enumeration, link traversal, private content, raw paths in reports, or changes to backup data, selections, schedules or sync settings. No new installation dependencies. Support Windows PowerShell 5.1 and PowerShell 7, standard and deep scans, and the existing preview restrictions. Use disposable synthetic fixtures only; no live scan, install or publish.

Work in the browseable-incremental-core worktree on codex/browseable-incremental-core from 7f73dfce5d65572296e1c48159135f01f2106d6f. Leave unrelated readiness and time notes alone. Use a fresh implementer then an independent reviewer for each task; resolve findings and rerun affected tests before advancing. Stage only task hunks. No publishing, tagging, merging or local app changes.

## Review Focus

- Task 1: suppression hiding unrelated failures or enabling a blocked action — mixed issue and busy-state matrix.
- Task 2: hydration or path escape — instrument all probes and assert zero forbidden calls.
- Tasks 2–4: private information crossing IPC — reject arbitrary reasons, extra keys and malformed frames.
- Task 3: canceled scans updating a later dialog — fake clock and delayed worker events.
- Tasks 1 and 4: smaller windows hiding help or incomplete results — measured layout and keyboard checks.

---

### Task 1: Consolidate dashboard warnings

**Files:** backup-view.js, app.js, index.html, professional.css, tests/backup-view.test.js, tests/backup-health.test.js

**Interfaces:** projectDriveNotice({driveBlocked, overdue, relatedFailure}) takes booleans derived from structured health and returns {combineOverdue, combineFailure}; keep renderReplacement(view,busy) responsible for button eligibility.

- [ ] Add missing, mismatched, connected, busy, unrelated failure and unknown-time fixtures. For blocked + overdue + unrelated failure assert `assert.deepEqual(result, {combineOverdue:true, combineFailure:false})`. Check one support action for the combined issue and no machine ID.
- [ ] Run `node --test tests/backup-view.test.js tests/backup-health.test.js`; expect missing projection or duplicate warnings.
- [ ] In renderStatus group only evidence-backed related notices, retaining last verified/due dates and distinct failures. Offer reconnect or verified replacement where permitted. Retain schedule reuse, confirmation and help. Reset hidden state on recovery. Give warning panels padding, wrapping and normal document flow.
- [ ] Rerun both tests green. Render synthetic three-warning and recovered states at 1080×760 and 1440×900, including 125% zoom and long labels. Check nonintersecting text/button bounds, scrolling and keyboard reachability.
- [ ] Review and commit scoped files: `fix: combine related drive alerts without hiding other failures`.

### Task 2: Discover local OneDrive entries safely

**Files:** windows/DataSafe.ApplicationScan.ps1, application-scan.js, tests/windows/Run-ApplicationScanTests.ps1, tests/application-scan.test.js

**Interfaces:** Add injectable context for registered roots and local metadata enumeration. Classify each entry as local, unavailable or unsafe. Allow the version 1 summary to carry optional reasons: a unique array drawn only from cloudUnavailable, access, limit, settings, unsafe. Nonempty reasons require partial=true. Preserve strict legacy schema when absent.

- [ ] Mock registered roots, redirected Documents on another fixed drive, local PST, online-only, partial, recall, junction, sibling-prefix, missing API and changed ancestor. Assert `Check ($forbiddenCalls -eq 0) 'no hydration or traversal'`, one local PST counted once, bounded deep discovery, no leakage. Reject a path as a reason.
- [ ] Run `node --test tests/application-scan.test.js` and `powershell.exe -NoProfile -File tests/windows/Run-ApplicationScanTests.ps1` plus the same with pwsh. Expect rejection of valid reasons and failure to discover local fixture.
- [ ] Read current-user registered sync roots without provider calls. Apply lexical, fixed-volume, exclusion and scope gates first. Check ancestors above scope only for identity/safety. Use no-follow metadata, cloud tag and CfGetPlaceholderStateFromAttributeTag; reject invalid, partial, offline, recall, unknown and link states. Require local-only enumeration (FindFirstFileExW with FIND_FIRST_EX_ON_DISK_ENTRIES_ONLY only where guaranteed); never fall back to ordinary cloud enumeration. Prevent ancestor substitution or skip if not provably safe. Do not probe missing children through provider paths.
- [ ] Keep settings and private mapping reads outside this exception. Preserve depth 40, 50,000/250,000 entries and 15/90 seconds. Deduplicate and project only fixed reasons; validate exact keys and values in JS. Explain local-only scope even when remote entries are invisible.
- [ ] Rerun all three commands green including normal non-cloud fixtures. Review and commit: `feat: discover verified local OneDrive metadata within scan scope`.

### Task 3: Show live activity and allow safe cancellation

**Files:** windows/DataSafe.ApplicationScan.ps1, windows/scan-applications.ps1, application-scan.js, main.js, preload.js, application-scan-view.js, index.html, professional.css, tests/application-scan.test.js, tests/application-scan-view.test.js, tests/app-ipc.test.js, tests/windows/Run-ApplicationScanTests.ps1

**Interfaces:** scanApplications(mode,runId) uses a fresh opaque UUID per request. onApplicationProgress(callback) returns unsubscribe. Deliver {runId,phase} only to initiating authorized frame; phase is browsers, mail, folders or selections. Keep cancellation and terminal result codes.

- [ ] Test split and malformed signals, stale IDs, wrong frames, rapid reopen, invalidation, timeout and stop. Advance fake clock 3 seconds, expect elapsed 3s; after close assert `assert.equal(activeTimers.size,0)`.
- [ ] Run `node --test tests/application-scan.test.js tests/application-scan-view.test.js tests/app-ipc.test.js`; expect missing activity and elapsed time.
- [ ] Emit allowlisted phase lines at actual work boundaries on a dedicated bounded pipe, keeping stdout one JSON line and 64 KiB limit. Validate IDs, sender and phase, discard stale events; never expose raw worker output. Preserve preview denial and 25/105 second deadlines.
- [ ] Start elapsed time and accessible indeterminate indicator immediately. Respect reduced motion. Keep Stop active, cancel on close, clear subscriptions/timers on every exit. Offer retry/help on timeout.
- [ ] Repeat Node and Task 2 PowerShell tests green. Review and commit: `feat: show real scan activity and elapsed time`.

### Task 4: Explain results in plain language

**Files:** application-scan-view.js, index.html, professional.css, tests/application-scan-view.test.js

**Interfaces:** render(report) consumes Task 2 validated summaries. Use native details for unknown apps without evidence; show unknown groups and detected apps outside it.

- [ ] Test mixed results, partial without reasons, every reason, empty evidence and saved selections. Check `assert.match(text,/bookmark collections/i)` for multiple collections, no bookmark totals, and visible access warnings.
- [ ] Run `node --test tests/application-scan-view.test.js`; expect missing grouping/copy.
- [ ] Order actionable findings first. Pair colored badges with visible labels, clarify saved selection versus actual protection, PST archives versus OST caches, and local-only checks versus cloud verification. Map causes to next steps/help; use generic incomplete wording for old reports. Use text nodes and clear stale findings.
- [ ] Repeat tests green and Task 1 layout checks for long results, collapsed and expanded, including keyboard navigation to Stop, Close and help. Review and commit: `feat: prioritize application findings and explain incomplete checks`.

## Integration and nonpublishing verification

- [ ] Run `node --test` with DATASAFE_AUDIT_ELECTRON_ROOT set to the verified disposable runtime, both Task 2 Windows suites and `git diff --check 7f73dfc..HEAD`. Investigate failures and document skips.
- [ ] Independent whole-branch review against spec, including packaged worker, privacy, interrupted scans and layout. Resolve findings in a scoped fix wave, retest and obtain re-review. Confirm clean task scope with git status.
- [ ] Verify origin onebitetechnology/OBTools-Automated-DataBackup and reviewed HEAD. Run `git push origin HEAD:refs/heads/codex/browseable-incremental-core` without force. Match `git ls-remote origin refs/heads/codex/browseable-incremental-core` to reviewed SHA.
- [ ] Run `gh workflow run build-windows-installer.yml --ref codex/browseable-incremental-core -f mode=verify-build`. Match dispatch event, branch and SHA. Monitor run and inspect jobs and artifact; report URL, actual status and whether publishing was skipped. No installation.
