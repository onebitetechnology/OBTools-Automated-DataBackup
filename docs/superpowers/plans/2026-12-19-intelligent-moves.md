# Intelligent Moves Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reuse verified unchanged files during moves while keeping current files browsable and old names recoverable.

**Architecture:** Derive one-to-one matches from complete manifests and committed source identities. Use a reversible v4 journal to relocate bytes on the same backup volume. Resolve historical names through the validated chain, then enable the feature in the common backup worker only after recovery passes.

**Tech Stack:** Windows PowerShell 5.1, PowerShell 7, Electron, Node test runner.

**Spec:** docs/superpowers/specs/2026-12-19-intelligent-moves-design.md

## Global Constraints

- Incremental only. No cross-PC, cross-job or cross-volume matching. Never remove the original on the PC.
- Keep regular Explorer files, immutable committed records, existing manifest and repository formats, v1–3 recovery, and existing capacity limits. No hard links, pruning, or general deduplication.
- Same job, normalized root, Windows volume unique ID, unique length and SHA-256 in both inventories. No reuse or deletion discount without previous committed evidence.
- Never delete a moved payload as an ordinary addition. A committed pointer wins; never roll it back.
- Isolated tests only. No live backup migration, account changes, publishing or installation. Do not touch E: or real schedules. Physical tests require permission.
- Start from fb75b4f plus pending restore edits. Preserve and separately checkpoint those edits with their tests before overlapping changes; no unrelated staging. Each task: fresh implementer, independent review, resolve safety issues before proceeding. Commit only task paths.
- Run each PowerShell test named below from the repository root via both powershell.exe and pwsh with `-NoProfile -ExecutionPolicy Bypass -File tests/windows/<suite>.ps1`. Require exit 0 and no failures. New test suite accepts -CasePattern and -WindowsRoot like Run-GuidedRestoreTests. No new production script dependencies.

## Review Focus

1. A USB source reappears under the same letter but a different volume ID: no reuse (T1).
2. Identical files outside the changed subset or an additional copy: no guessed pairing (T1).
3. Unknown files appear in holding during rollback: preserve them and block (T3).
4. A former name is reused after two moves: restore the right dated bytes (T4).
5. A scheduled scan loses a source: actionable warning, no adoption or false success (T5).

---

### Task 1: Match candidates without changing production behavior

**Files:** Modify windows/DataSafe.IncrementalPlan.ps1 and windows/DataSafe.AppIntegration.ps1. Create tests/windows/Run-IntelligentMoveTests.ps1 using tests/windows/AppIntegrationTestHelpers.ps1.

**Interfaces:** Get-DataSafeSourceEvidence($Jobs) returns records {sourceId,root,volumeId}; use Get-DataSafeAppVolumeUniqueId for supported local volumes with no guessed ID. Get-DataSafeMovePairs($Previous,$Current,$PriorEvidence,$Evidence) emits sorted {sourceId,from,to,length,sha256} file records. Paths relative to source.

- [ ] Write Matches cases: `Assert-Move ($pairs.Count -eq 1 -and $pairs[0].from -ceq 'a.txt' -and $pairs[0].to -ceq 'sub/b.txt')`. Require zero for a surviving original, duplicate in either inventory, edit, case-only change, changed job/root/volume, missing evidence or scan errors.
- [ ] Run Run-IntelligentMoveTests -CasePattern Matches; observe missing behavior.
- [ ] Implement evidence collection and linear fingerprint indexes per job over all files, using ordinal Windows path comparison. Intersect unique keys with actual removed/added paths; preserve normal Compare-DataSafeManifests semantics. Reject ambiguous evidence, aliases and unsafe topology.
- [ ] Rerun Matches and Run-IncrementalManifestTests; require deterministic pairs regardless of enumeration order.
- [ ] Commit “Identify unique moves from complete source inventories”.

### Task 2: Plan and validate versioned move transactions

**Files:** Modify windows/DataSafe.IncrementalPlan.ps1, windows/DataSafe.Transaction.ps1, tests/windows/Run-IntelligentMoveTests.ps1 and tests/windows/Run-IncrementalPlanTests.ps1.

**Interfaces:** Append optional -SourceEvidence to New-DataSafeIncrementalPlan; absent means legacy behavior. Extend plan and journal with sourceEvidence, priorEvidence and moved-file operations (kind move, oldRelativePath, relativePath, oldEntry, newEntry, oldCurrentPath, currentPath, sourcePath, holdingPath, historyPath/stagedPath null). v4 operationSchemaVersion 2 includes v3 intent fields. Use .datasafe/holding/<transactionId>/<sequence> for owned bytes, outside staging.

- [ ] Write Plan cases: `Assert-Move ($p.StageBytes -eq 0 -and !$p.DeletionReviewRequired -and @($p.Operations | Where-Object kind -eq move).Count -eq 2)` for two of four files moved. Check 2 actual deletions of 4 and 20 of 200 still gate; mixed edits stage only new bytes. Test zero-move baseline, missing prior evidence, occupied destination, forged from/to/hash/count, injected prior evidence and legacy journals.
- [ ] Run Plan and observe missing move operations.
- [ ] Bind prior evidence to the committed predecessor via validated pointer and manifest, never caller assertions. Independently rederive pairs in planning and schema validation. Validate old and new path claims, sequence, lengths, ownership, version fields, exact operations and metadata budget. Separate pure journal validation from live source and stored-file verification. Only deduct verified matches from deletion numerator, never denominator. Fail closed on changed evidence.
- [ ] Permit isolated plan and schema tests only; block move execution until T3. Verify Plan, Run-IncrementalPlanTests and Run-IncrementalTransactionTests; legacy plans unchanged.
- [ ] Commit “Validate move plans and journal authority”.

### Task 3: Reversible application and crash recovery

**Files:** Modify windows/DataSafe.Transaction.ps1, windows/DataSafe.AppIntegration.ps1, windows/DataSafe.Safety.ps1, tests/windows/Run-IntelligentMoveTests.ps1 and tests/windows/Run-IncrementalFaultInjectionTests.ps1.

**Interfaces:** Existing Stage-, Invoke-, Undo- and Recover-DataSafeTransaction entry points. Extend mutationIntent with hold, place, undoPlace, undoHold and corresponding durable per-move location states. Existing AfterOperation hook covers both sides of each filesystem mutation and journal/pointer transition.

- [ ] Write Apply and Crash fixtures: rename, subfolder move, nested Album → Pictures with empty child, mixed edit and true deletion. Assert `(Get-DataSafeSha256 $newPath) -ceq $oldHash`, zero moved payload in staging/history, proper metadata and verified latest tree. Interrupt each forward and reverse boundary; recover twice. Assert exactly one owned copy with correct bytes, no rollback after commit. Foreign holding files, missing bytes, substituted parents, changed source, wrong volume or contradictory evidence must block without cleanup.
- [ ] Run Apply and Crash; observe blocked execution before enabling moves.
- [ ] Under repository lock validate current source, volume, authority, vacancy and stored bytes before mutation. Journal intent before no-overwrite same-volume moves. Evacuate leaves, archive genuine changes and retire empty directories deepest first, create parents, place files, apply metadata and verify the full tree before publishing. Budget and check fresh space.
- [ ] Reverse in dependency order, restore metadata and validate old tree before cleanup. Resolve pending intent by validated location and content, never by existence alone. Catalog accepts only owned holding objects explained by pending journals. Never recursively discard holding. Resume without requiring access to old source paths after interruption.
- [ ] Run Apply, Crash, Run-IncrementalFaultInjectionTests, Run-IncrementalRecoveryRegressionTests and Run-BackupCatalogTests. Verify safe v1–3 and v4 recovery.
- [ ] Commit “Protect single-copy moves across interruptions”.

### Task 4: Recover former names

**Files:** Modify windows/DataSafe.RecoveryIndex.ps1, windows/DataSafe.RecoveryCopy.ps1, windows/guided-restore.ps1, recovery-view.js, tests/windows/Run-GuidedRestoreTests.ps1 and tests/recovery-view.test.js.

**Interfaces:** Preserve opaque entry IDs, review binding and pinned copy APIs. History rows use version 'moved', former relativePath, previous backup createdUtc and verified physicalPath resolved under the selected repository. Render “Moved or renamed”.

- [ ] Test A → B → C → edit → delete with a different new A, moved nested and empty folders, two dates selected, relocated USB and absent original source/config. Assert `Test-GuidedBytes $restoredA 'original-a'` and current A has different bytes. Assert no aliases in latest/all-latest, corrupt target cannot succeed, capacity fallback explains Explorer limitation. Add UI search/review label assertions.
- [ ] Run Run-GuidedRestoreTests and `node --test tests/recovery-view.test.js`; observe missing historical names.
- [ ] Validate v4 journals including relocated paths before indexing. Walk backward iteratively, mapping successor entries to verified latest or archived objects, binding by transaction/source/path and fingerprint. Resolve moves as a batch per commit. Preserve physical archive validation, friendly names, bounds, path isolation and separate output groups; reject gaps or ambiguity.
- [ ] Rerun both suites plus `node --test tests/recovery-service.test.js`. Compare recovered bytes and unchanged backup inventory.
- [ ] Commit “Restore former paths without duplicate file content”.

### Task 5: Connect backup runs and customer guidance

**Files:** Modify windows/backup-engine.ps1, windows/DataSafe.AppIntegration.ps1, backup-view.js, app.js, tests/windows/Run-IncrementalEngineIntegrationTests.ps1, tests/app-worker-integration.test.js and tests/backup-view.test.js.

**Interfaces:** Pass -SourceEvidence from the common incremental scan path. Report scanCounts.moved, copyBytes, historyCounts.deletedFiles and historyCounts.previousVersions separately. Preserve older status payloads.

- [ ] Test first baseline, unchanged next run, move-only run, renamed-and-edited file and missing root via manual and scheduled workers. Assert `assert.equal(result.scanCounts.moved, 1)`, zero copied bytes and zero false deletions for a pure move. Missing source must leave pointer unchanged, show reconnect/Change guidance and never mark success. Explicit Change preserves job ID and destination; changed root gets a baseline.
- [ ] Run Run-IncrementalEngineIntegrationTests, Run-AppIntegrationTests and `node --test tests/backup-view.test.js`; observe missing counts/guidance.
- [ ] Collect before/after scan evidence, reject changes mid-scan, route manual and scheduled runs through T2–3. Display moves separately, not “no changes”. Explain retained backup label and show new path on explicit reselection; no automatic adoption. Keep v4 writes disabled outside isolated qualification until T6 compatibility checks pass.
- [ ] Rerun these suites with legacy status fixtures, previous restore changes and both shells.
- [ ] Commit “Surface verified moves and guide source reconnection”.

### Task 6: Compatibility, packaging and final review

**Files:** Modify tests/windows/Run-IntelligentMoveTests.ps1, tests/windows/Test-AppPackage.ps1, tests/release-policy.test.js, .github/workflows/build-windows-installer.yml, windows/backup-engine.ps1 and docs/guided-restore-test.md. If compatibility fails, keep activation disabled and report the blocker.

**Interfaces:** Add Run-IntelligentMoveTests to both shell gates and packaged -WindowsRoot smoke using the same test entry point. Preserve nonpublishing behavior.

- [ ] Add failing qualification tests for missing packaged move behavior and legacy writers accepting v4; inventory distinct released readers by artifact hash including installed beta.70 and pre-change source. Verify prior readers refuse v4 without changing fixture bytes and new readers can recover interrupted old transactions.
- [ ] Run `node --test tests/release-policy.test.js` and compatibility fixtures; confirm missing gates.
- [ ] Wire source and packaged checks; document downgrade warning, old-name limitations, fresh-profile walkthrough and permission-gated NTFS/exFAT/FAT32 tests. If any prior writer bypasses checks, require repository compatibility barrier and review before enabling. Missing evidence is not a pass.
- [ ] Only after compatibility passes, enable the common incremental worker's evidence path by default. Do not ship a customer-accessible bypass.
- [ ] Run `node --test`, Run-AppIntegrationTests for the separate actual-worker gate, all named PowerShell suites, Run-IncrementalFinalRegressionTests and isolated packaged smoke. Report every skip or unmet gate. No dispatch or publication.
- [ ] Commit “Qualify intelligent moves in Windows verification”. Independent whole-change review against spec before suggesting a beta; no release claims for simulated media or accounts.
