# Backup Health & Customer Care Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tell customers what is protected, run safe opt-in Windows incremental backups without a dashboard, and offer private, accessible One Bite help.

**Architecture:** One Electron main-process owner runs a clock-driven controller for both interactive and scheduled wakes. The existing serialized service and PowerShell worker retain write authority; a shared read model drives warnings, reminders and support.

**Tech Stack:** Existing Electron, CommonJS, node:test, Windows PowerShell and Task Scheduler.

**Spec:** docs/superpowers/specs/2026-12-17-backup-health-design.md

## Global Constraints

- Windows current user only. No live task, app, drive, account or mail changes during development. Use fakes and disposable fixtures. No new privileged service, network delivery, retention change, push or publish.
- Existing incremental installations stay manual until the customer explicitly enables automatic backups in Settings. Keep old tasks paused for incremental destinations. Legacy retains its own backup schedule.
- A warning, partial result or recovery-only pass neither qualifies for enrollment nor resets overdue. No initialization, forced takeover or unsafe repair in the background.
- No raw logs, paths, filenames, personal identifiers, credentials or arbitrary exception strings in support drafts. Cancel shares nothing.
- Add each new runtime JS file to electron-builder.config.js in its owning task. Preserve existing manual safety tests. Each gate requires a fresh independent review for specification and quality before proceeding.

## Review Focus

1. Recovery-only commit with zero counts must not look like a new scan.
2. Repeated local time or a sleeping PC must not duplicate a slot or hide missed days.
3. Replaced drive or changed source between approval and worker launch must block writes.
4. Crashed owner or competing wake must not repeat an unconfirmed transaction.
5. A crafted support setting or worker error must not leak data or launch unintended links.

---

### Task 1: Verified backup evidence

**Files:** windows/backup-engine.ps1, windows/DataSafe.AppIntegration.ps1, backup-service.js, main.js, tests/backup-service.test.js, tests/windows/Run-AppIntegrationTests.ps1.

**Interfaces:** Extend worker result with freshScan (boolean, default false) and failureCode (fixed enum). Persist lastClean separately from lastCommitted in the existing per-destination record, bound to PC, volume, repository, sources, transaction and committedAt. getState returns both plus lastAttempt.

- [ ] Test clean unchanged scan, absent marker, recovery-only, warning, source errors, stale catalog, changed PC and restart. Assert prior lastClean unchanged for all non-clean outcomes.
- [ ] Run node --test tests/backup-service.test.js and observe missing evidence failure.
- [ ] Set freshScan only on a new completed source scan; confirm matching operation, destination, owned repository, new transaction and date before saving clean success. Never infer from catalog alone. Preserve legacy completed success apart from attempts and integrity warnings.
- [ ] Run the targeted Node suite and powershell -NoProfile -File tests/windows/Run-AppIntegrationTests.ps1 against fixtures; require green.
- [ ] Commit by path: Track verified fresh backups separately from recovery.

### Task 2: Health, calendar and notification policy

**Files:** create backup-health.js and tests/backup-health.test.js; update electron-builder.config.js.

**Interfaces:** assessHealth({now, config, status, catalog, lastAttempt, lastClean, activeOperation, enrollment, taskState, journal}) returns {issues, level, title, message, action, lastSuccessAt, dueAt, slotId, notificationKey}. nextAction(input) returns wait, run, reconcile or blocked plus reason and next eligible time. Use injected epoch milliseconds, local calendar slots and persisted UTC timestamps.

- [ ] Test daily and weekly first due after enrollment/clean success, 15-minute grace, sleep, spring gap, repeated hour, backwards clock, active run, offline then reconnect, untrusted timestamps and manual mode. Assert levels at 0/3/7/14/30/37 elapsed days; no duplicate after restart or catch-up.
- [ ] Run node --test tests/backup-health.test.js and verify missing policy failure.
- [ ] Implement pure functions. First missed slot anchors overdue; latest due slot coalesces execution. Use one local date/time key per slot; advance nonexistent time to first valid minute. Preserve outstanding issues alongside immediate safe action. Distinguish offline, wrong drive, setup, never, manual, late, interrupted, low space, access, failed, partial and integrity. Do not expose raw errors. Immediate blocked/failure guidance supersedes same reminder. Suppress routine notifications when reminders off.
- [ ] Re-run targeted suite; require passing boundary assertions.
- [ ] Commit by path: Centralize backup health and reminder timing.

### Task 3: Consent, durable controller and scheduled writer

**Files:** create backup-controller.js, tests/backup-controller.test.js; update backup-service.js, windows/backup-engine.ps1, windows/DataSafe.AppIntegration.ps1, tests/windows/Run-AppIntegrationTests.ps1, electron-builder.config.js.

**Interfaces:** createBackupController(ports) exposes review(), enable(reviewId, schedule), disable(), tick(reason), getHealth(). Inject clock, task manager, atomic local store, service, notify. Service runScheduled(enrollment, slotId) shares the manual queue but uses a separate ScheduledAppRun worker switch with validated enrollment, never ManualBetaRun.

- [ ] Test stale review, changed jobs/drive/config, unknown repository, malformed state, denied access, low space, overlap, lost worker, interrupted journal write, duplicate wake and transient retries. Assert zero unauthorized worker launches and no silent success on restart.
- [ ] Run node --test tests/backup-controller.test.js to see missing controller failure.
- [ ] Bind single-use review to current approved sources, PC, volume, repository, destination and clean evidence. Persist opt-in only after verified task creation. Revoke locally before removal. Recheck inside queue and at worker boundary. Require existing healthy repository and matching volume; refuse initialization or repair. Keep legacy/manual entry points separate.
- [ ] Atomically persist intent and prior transaction before dispatch. Reconcile abandoned attempts against fresh catalog and locks; ambiguous outcomes require review, never blind replay. Only transient codes retry at +15/+60 minutes from first failure, at most twice per slot. Coalesce missed slots; persist notification receipts scoped to issue, PC and destination.
- [ ] Re-run controller, service and PowerShell fixture tests; require all green.
- [ ] Commit by path: Authorize and reconcile unattended incremental runs.

### Task 4: Silent Windows lifecycle

**Files:** create windows/manage-health-task.ps1, health-runtime.js, tests/health-runtime.test.js, tests/windows/Run-HealthTaskTests.ps1; modify main.js, electron-builder.config.js.

**Interfaces:** task manager inspect/install/remove returns verified state or blocked; wire controller ports and --health-check to one Electron owner. No renderer-controlled executable or arguments.

- [ ] Test mocked registration and inspection, conflicting task, wrong user/path/triggers, disabled task, startup, second instance, UI reopen, crash, Quit, sleep/resume and late launch. Assert no visible window on background wake and no takeover of foreign tasks.
- [ ] Run node --test tests/health-runtime.test.js and verify missing runtime failure.
- [ ] Implement least-privilege interactive current-user sign-in and repeating 15-minute task using packaged executable. Validate ownership, action, triggers and enabled state on install/startup/ticks. No force overwrite. Use hidden PowerShell and fake cmdlets in tests.
- [ ] Route second-instance wakes to existing owner; interactive launches show dashboard. Keep background work independent of window, respect Quit, prevent restart storms, exit idle background-only launches safely. Recheck on resume. Never start legacy writes from this path.
- [ ] Run targeted suite and powershell -NoProfile -File tests/windows/Run-HealthTaskTests.ps1 with mocked scheduler only; require green.
- [ ] Commit by path: Run opted-in checks without the dashboard.

### Task 5: Customer controls, warnings and notification delivery

**Files:** main.js, preload.js, backup-view.js, app.js, index.html, styles.css, tests/app-ipc.test.js, tests/backup-view.test.js.

**Interfaces:** narrow IPC for controller review/enable/disable/getHealth. Project health through appStateWithBackup, tray and notification clicks. Expose help action for Task 6.

- [ ] Test manual defaults, confirmation with drive/sources/local schedule, cancel, reminders toggle, off switch, disabled task repair, warning severity, stale history and notification click. Assert no generic config save can grant consent.
- [ ] Run node --test tests/app-ipc.test.js tests/backup-view.test.js and observe missing controls.
- [ ] Add separate opt-in flow and explain sign-in, Quit and checker limitations. Replace conflicting manual-only claims only when verified. Keep last confirmed success distinct from latest attempt. Show plain safe next steps and collapsed details. Use one health projection for dashboard, tray and deduplicated Windows toasts; click opens relevant guidance. Preserve legacy scheduling.
- [ ] Re-run both suites; require green including legacy/manual regressions.
- [ ] Commit by path: Show actionable health and automatic backup controls.

### Task 6: Private support and release checks

**Files:** create customer-care.js, tests/customer-care.test.js, docs/backup-health-acceptance.md; modify main.js, preload.js, app.js, index.html, styles.css, electron-builder.config.js, tests/app-ipc.test.js, tests/backup-view.test.js.

**Interfaces:** prepareSupport() returns validated contacts, exact subject/body and single-use preview ID. openDraft(id) accepts only the approved preview; no arbitrary body, URL or recipient from renderer.

- [ ] Test malformed links, CRLF/header injection, secret-bearing errors, preview cancellation, changed contacts, replay, missing mail client, keyboard access and all help entry points. Assert decoded draft equals preview and cancel launches nothing.
- [ ] Run node --test tests/customer-care.test.js to see missing support flow.
- [ ] Add permanent Need help?, warning and tray actions. Validate HTTPS and email in main; support bare www.onebitetechnology.ca/contact-us. Show configured One Bite Technology contacts, 587-290-0200 and info@onebitetechnology.ca as defaults. Provide copyable fallback. Replace old log attachment path with approved editable draft using allowlisted version, date, failure code, drive/free space, schedule and reconstructed event fields only.
- [ ] Run node --test and mocked Windows suites; inspect packaged file inclusion. Record disposable Windows release checklist for sign-in, Quit, real notifications/clicks, forced crash, task loss, reconnection and verified catch-up. Mark unrun live checks pending, not passed.
- [ ] Commit by path: Make One Bite help accessible and diagnostics private.
- [ ] Independent whole-branch review against spec, fix and reverify before beta handoff.
