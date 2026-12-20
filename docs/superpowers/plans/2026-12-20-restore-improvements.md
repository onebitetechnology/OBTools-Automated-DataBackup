# Restore Centre Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Correct local timestamps, identify proven folder moves, and offer no-overwrite original-location recovery.

**Architecture:** Keep UTC and journal formats intact. Derive history in the Windows reader; let the trusted main process authorize local roots, and the existing handle-based recovery worker plan and verify each write.

**Tech Stack:** Electron, Node test runner, Windows PowerShell 5.1 and PowerShell 7, embedded C#.

**Spec:** docs/superpowers/specs/2026-12-20-restore-improvements-design.md

## Global Constraints

- Windows incremental recovery only. Preserve old backups and replacement-PC recovery. No migration or new dependencies.
- No overwrites, removal of existing data or arbitrary destination paths from the renderer or backup. Use disposable fixtures only. No live settings, USB or installation changes.
- Run each named PowerShell suite with both powershell.exe and pwsh using -NoProfile -ExecutionPolicy Bypass -File tests/windows/NAME.ps1. Require exit 0, no failures, and actual selected cases. Use apply_patch. Commit only task paths. Review independently before proceeding.

## Review Focus

1. A Windows offset differing from Electron by one hour must not shift the displayed date (T1).
2. A split move or a genuine deletion among moved files must not look like a rename (T2).
3. A reselected root or drive-letter reuse must block original-location writes (T3).
4. A file appearing after review must survive untouched (T3).
5. A replacement computer, expired review or forged client destination must not authorize direct writes (T4).

---

### Task 1: Windows-local timestamps

**Files:** recovery-view.js, tests/recovery-view.test.js; audit backup-view.js and tests/backup-view.test.js.

**Interfaces:** savedDate(item) returns a localized string. Use the existing Windows localLabel offset for each createdUtc, including computer and version rows, search and review. Retain fallback for absent labels.

- [ ] Add tests for 2026-12-20T17:10:00Z with Windows UTC-0600 vs renderer UTC-0700: assert.match(label,/11:10 AM/). Include midnight rollover, winter/summer offsets, malformed labels and existing dashboard time.
- [ ] Run node --test tests/recovery-view.test.js tests/backup-view.test.js; confirm wrong hour.
- [ ] Parse the validated offset and format the shifted instant with timeZone UTC. Do not change stored times or add a fixed hour.
- [ ] Repeat Node tests; require zero failures.
- [ ] Commit “Use Windows backup offsets throughout Restore Centre”.

### Task 2: Historical folder labels

**Files:** windows/DataSafe.RecoveryIndex.ps1, tests/windows/Run-GuidedRestoreTests.ps1.

**Interfaces:** Get-DataSafeMovedDirectoryKeys($Transaction) returns a set of sourceId + NUL + old relative path keys; Read-DataSafeRecoverySet uses the existing moved row type.

- [ ] Extend nested rename history tests: assert old directory version -ceq 'moved', old path selectable and recovered bytes correct. Cover empty child, split targets, moved plus lost leaf, empty-only folder and genuine deletion.
- [ ] Run Run-GuidedRestoreTests; expect old directory marked deleted.
- [ ] Derive unique matching deleted/added subtree pairs from validated same-source move operations in one transaction. Require at least one proven file, all descendant payloads moved preserving suffix, consistent directory structure and no competing claims. Use bounded indexed passes; preserve archive paths and legacy fallback.
- [ ] Repeat suite plus node --test tests/recovery-view.test.js; verify latest and new-PC exclusions.
- [ ] Commit “Recognize verified folder moves in guided history”.

### Task 3: Safe original-location worker

**Files:** windows/DataSafe.RecoveryCopy.ps1, windows/DataSafe.RecoveryIndex.ps1, windows/guided-restore.ps1, tests/windows/Run-GuidedRestoreTests.ps1.

**Interfaces:** Extend New-DataSafeRecoveryPlan with optional -OriginalContext (trusted configPath and identityPath from main only). Return plan and summary with destinationMode='original', outputFolder, bounded destinations (relative requested and actual names), fileCount, bytes, freeBytes, skipped, issues and canRun. Invoke-DataSafeRecoveryPlan revalidates on run; default separate-folder contract unchanged.

- [ ] Test latest and dated files, nested folders, single-file jobs, multiple versions, missing leaves, extensionless names and occupied names: assert existing hashes unchanged, new files “Change me (recovered).txt” then “Change me (recovered 2).txt”, including case-insensitive collisions.
- [ ] Test stale source mapping, changed volume, wrong PC, missing evidence, unsafe paths, synced roots, reparse substitutions, space limits, late collision, damaged bytes and interruption. Assert no overwrite or writes outside approved root, no false success.
- [ ] Run Run-GuidedRestoreTests; confirm missing original mode.
- [ ] Bind selected records to the saved local PC identity and enabled job, validated per-date source evidence and live volume. Never derive authority from backup paths alone. Require one verified source per direct restore, trusted existing local root or selected file parent, safe nonsynced target off backup volume; offer separate-folder recovery otherwise.
- [ ] Plan deterministic names and reserve them within the selection. Preserve relative structure, safely reuse real directories and recreate missing descendants. Pin identities, recheck review and capacity, verify temporary bytes before no-replace publication. Stop on changed targets, preserve existing files, report partial counts and retry guidance.
- [ ] Rerun Run-GuidedRestoreTests and Run-RestoreIntegrityTests; require default recovery unchanged.
- [ ] Commit “Verify and safely restore to original locations”.

### Task 4: Customer choice and reviewer safeguards

**Files:** main.js, recovery-service.js, recovery-view.js, tests/recovery-service.test.js, tests/recovery-view.test.js, docs/guided-restore-test.md.

**Interfaces:** Existing reviewRecovery IPC accepts destinationMode original or separate (default). Trusted main ports.originalContext() supplies local dataPaths().configPath and sibling incremental-computer-id.json. Retain main-owned review IDs and opaque run requests. No new renderer path input.

- [ ] Test destination choice, “Keep both” preview, confirmation, completion, fallback, cancellation, superseded plans, forged paths and replacement computer. Assert no original worker run with a stale reviewId, no chooser for eligible original mode and no write before confirmation.
- [ ] Run node --test tests/recovery-service.test.js tests/recovery-view.test.js; confirm missing options.
- [ ] Add “Original location” and “Another location” after selection, explain why unavailable and how to continue. Never allow direct restore on newPC. Validate mode, summaries and bounded full name mapping. Recheck authority and target at execution. Keep the existing Recovered files validation for separate mode. Show where copies went and which files were skipped.
- [ ] Document the disposable walkthrough; rerun focused tests and node --test. Run Run-AppIntegrationTests separately for the worker skipped by Node. Require no unexplained skips or failures.
- [ ] Commit “Offer keep-both recovery in Restore Centre”.

## Final verification

- [ ] Whole-change independent review from 2d1fa13; resolve blocking findings and rerun affected checks. Check git diff --check and clean status.
- [ ] Push only codex/browseable-incremental-core without force. Verify remote SHA, check for existing runs, dispatch build-windows-installer.yml once with mode=verify-build. Monitor the exact SHA, verify successful verification, skipped publication and available installer artifact. Do not publish, install or modify live backups.
