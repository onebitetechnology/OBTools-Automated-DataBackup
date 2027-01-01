# Apps & Email discovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let customers find local app data and compare it to saved backup selections without needing a drive or making changes.

**Architecture:** A hidden, disposable PowerShell process discovers local metadata and calculates coverage. A dedicated Electron service verifies a small result before an accessible panel renders local copy. Existing selection and backup paths stay separate.

**Tech Stack:** Electron, Node test runner, PowerShell 5.1 and 7.

**Spec:** docs/superpowers/specs/2026-12-30-application-scanner-design.md

## Global Constraints

Windows desktop, Windows PowerShell 5.1 and PowerShell 7, existing Electron and Node; no new dependencies. Manual, current Windows user only. No writes to customer files, logs, settings, backup data or scheduled tasks. No network, elevation, app launch, private content or credential access. No automatic inclusion, backup, restore, release or installation. Use disposable fixtures only in testing.

Both modes use the same boundary: the current local user profile plus local Windows Documents, LocalAppData and RoamingAppData roots, even when redirected to a different fixed volume. No arbitrary mapped profile outside these roots; report it as needing review without probing it. Deep enumeration is limited to the user profile and Documents; known app checks also use AppData. Check installation separately using known local installation paths or registry markers. Display Outlook archives once in a shared Outlook data group, without guessing ownership or counting twice for Classic and New Outlook.

Work on codex/browseable-incremental-core; preserve unrelated changes. No file names, paths, user names, email addresses, app-provided text or raw errors in results, logs or support. Existing pickers and the backup engine stay unchanged. Every task gets a fresh implementer, scoped commit and independent spec and quality review. Record red and green evidence. Run each Windows test via both powershell.exe and pwsh with -NoProfile -ExecutionPolicy Bypass -File tests/windows/Run-ApplicationScanTests.ps1. Never use the tester's real profiles in tests.

## Review Focus

- A Documents selection may resolve elsewhere; sibling prefixes or disabled items cannot establish inclusion.
- A fake profile mapping, link or cloud-only path cannot trigger external reads.
- Overlapping discoveries and two Outlook installations must not double-count one archive.
- An inaccessible folder, conflicting evidence or exceeded budget cannot look like a clean empty scan.
- Closing or rescanning must not display stale data or persist private findings.

---

### Task 1: Bounded metadata discovery

**Files:** Create windows/DataSafe.ApplicationScan.ps1 and tests/windows/Run-ApplicationScanTests.ps1.
**Interfaces:** Get-DataSafeApplicationInventory -Mode standard|deep -Context $context. Context supplied internally: local roots, fixed-volume checks, installation evidence, excluded destination roots and injectable budgets. Return private inventory {apps,items,partial}; items carry app, kind, local path, logical bytes and incomplete flag. No worker entry point yet.

- [ ] In disposable fixtures assert two Chrome profiles, Firefox/Thunderbird relative and absolute mappings, local mail, both Outlook indicators and one shared PST. Assert a nested PST outside known folders is deep-only. Assert paths outside roots, prefix siblings, denied entries, reparse ancestors, backup roots and offline/recall files are not traversed. Assert a tiny budget yields partial and fixture contents stay unchanged.
- [ ] Run both shells; expect missing inventory function.
- [ ] Implement streaming, case-insensitive, segment-aware discovery. Enforce local fixed roots before I/O, reject UNC/device/traversal, validate each ancestor, never hydrate. Limit profiles.ini to 64 KiB and read only mapping fields. Check standard roots for all eight apps in the spec. Recognize profile markers, including Chromium Bookmarks and Mozilla places.sqlite; keep bookmark-only and remaining data disjoint. Detect Outlook archives, cache indicators, signatures/templates and Thunderbird Local Folders. Match additional profile markers conservatively on Deep Scan. Never open database or mail contents.
- [ ] Deduplicate by canonical path, prune recognized backup trees and known caches; limit to depth 40, 50000 standard or 250000 deep entries, 15/90 seconds respectively across the entire scan. Report partial on unsupported mappings, access errors or limits. Keep absence distinct from errors.
- [ ] Run both shells; expect nonzero assertions passing with exit 0. Commit both files: Discover bounded local application metadata.

### Task 2: Saved settings and private report

**Files:** Modify windows/DataSafe.ApplicationScan.ps1, tests/windows/Run-ApplicationScanTests.ps1; create windows/scan-applications.ps1.
**Interfaces:** ConvertTo-DataSafeApplicationReport -Inventory $inventory -Jobs $jobs -Context $context. Worker accepts only -Mode standard|deep and -ConfigPath supplied by main. Single UTF-8 JSON line {version:1,mode,partial,apps:[{id,installation,groups:[{kind,count,bytes,status}]}]}. IDs chrome,edge,brave,firefox,opera,thunderbird,outlookClassic,outlookNew,outlookData. Installation detected|unknown; kind bookmarks|profile|localMail|pst|ost|signatures|templates; status included|excluded|review|unknown. Keep all nine IDs in the report; inaccessible locations get a relevant unknown group with count 0 and null bytes, never a confident absence. Count and bytes nonnegative safe integers; null bytes for unavailable. Empty groups allowed. One row per ID.

- [ ] Add assertions for exact file vs folder descendant, disabled and mixed selection, redirected MyDocuments, environment paths, corrupt config, partial counts, lone OST, missing install markers and two versions sharing a PST. Verify no sentinel personal strings or paths in stdout/stderr. Ensure no app data or config writes.
- [ ] Run both shells; expect missing report converter.
- [ ] Build context from current user Windows known paths without network validation, fixed-drive checks, allowlisted registry or executable markers including new Outlook registration, and saved destinations. Use read-only config, fail closed on malformed data. Mirror worker job resolution without probing arbitrary job paths. Compare complete groups against enabled saved jobs only. Partial coverage and cache-only evidence require review; unreadable data is unknown. Never conclude not installed from missing evidence.
- [ ] Invoke inventory and report through injectable context for fixture testing; production CLI must not expose overrides. Return only fixed tokens, counts and sizes, no raw diagnostics. Run both shells; expect exit 0 and positive counts. Commit: Assess selected application data without exposing private records.

### Task 3: Desktop boundary and cancellation

**Files:** Create application-scan.js and tests/application-scan.test.js. Modify main.js, preload.js, electron-builder.config.js, tests/app-ipc.test.js, tests/release-policy.test.js and tests/windows/Test-AppPackage.ps1.
**Interfaces:** createApplicationScanService({spawn,exe,worker,configPath}) returns {scan(mode),cancel()}. Expose scanApplications(mode) and cancelApplicationScan() via application:scan and application:cancel. Return Promise of {ok:true,report} or {ok:false,code} with invalid|busy|cancelled|timeout|unavailable. Cancel returns boolean.

- [ ] Assert only live main frame and exact arguments accepted. Mock process streams for valid, private unexpected fields, duplicate groups, invalid category, unsafe counts, oversized, malformed, stderr and nonzero responses. Test cancellation, timeout, double start and owner loss. Assert no generic launch logging or settings writes.
- [ ] Run node --test tests/application-scan.test.js tests/app-ipc.test.js tests/release-policy.test.js; expect missing service.
- [ ] Follow recovery sender and OneDrive hidden launch patterns. Fixed absolute system executable and packaged worker, no shell, no preview simulation. Use only dataPaths().configPath. Validate exact task 2 schema and allowed app/kind combinations; cap stdout 64 KiB. Enforce single flight, terminate on cancel, navigation, shutdown or 25/105-second timeout. Discard late replies and invalidate results on saved config change.
- [ ] Add service to packager and package audit. Assert inclusion in release-policy tests. Rerun Node command; require passing cases. Commit: Guard manual app discovery and cancellation.

### Task 4: Customer-facing report

**Files:** Create application-scan-view.js and tests/application-scan-view.test.js. Modify index.html, professional.css, app.js, electron-builder.config.js, tests/windows/Test-AppPackage.ps1 and tests/release-policy.test.js.
**Interfaces:** Browser/CommonJS module ApplicationScanView.mount({root,api,onHelp}) wires the panel via task 3 preload methods and returns {invalidate()}. Use openHealthHelp for support after closing. Package and audit the module.

- [ ] Test view with synthetic reports: all four labels, Bookmark-only, mixed and incomplete results, no data, missing install evidence, OST warning, readable MB/GB, support, preview, cancel, retry, close/reopen, late result, and saved settings invalidation. Assert no automatic scan or job edits.
- [ ] Run node --test tests/application-scan-view.test.js tests/release-policy.test.js; expect missing view.
- [ ] Add Apps & Email to Protected items. Use accessible dialog with scope and saved-settings explanation, Scan, Deep Scan, Stop and Close. Explicitly explain Deep Scan searches user folders, not all disks. Render with textContent and local static labels, keyboard focus return, Escape cancellation, live status, responsive scrolling and no color-only meaning. Show app evidence and separate data status, count and size, clear limits on unverified backups and recovery, and One Bite support.
- [ ] Invalidate on close/config save, reject stale responses by generation. Hide unsupported preview actions. Verify tests then commit: Show read-only Apps and Email assessment.

## Integration and handoff

- [ ] Run node --test, scanner tests in both shells and git diff --check 5325527..HEAD. Compare skips to baseline; require no failures. Check layout and keyboard flows with synthetic data only; disclose any unavailable packaged or visual checks.
- [ ] Fresh combined review of changes against design, privacy, performance and app behavior. Address material findings and independently re-review fixes. Deliver local commits and verification summary. No push, build dispatch, installation or live scan in this phase.
