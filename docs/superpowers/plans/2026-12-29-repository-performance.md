# Repository performance and durable saves Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce validation and final-save time as history grows without accepting any backup the original safeguards would reject.

**Architecture:** Measure unmodified worker behavior first. Share pure comparison and field checks within a validation, never authority or state between checks. Serialize a journal once per write while independently checking the published candidate on disk.

**Tech Stack:** Windows PowerShell 5.1 and PowerShell 7, Electron, Node test runner.

**Spec:** docs/superpowers/specs/2026-12-29-repository-performance-design.md

## Global Constraints

Keep file formats, paths, diagnostics privacy, scheduled operation authority, compatibility and beta limits. No new database, installer dependency, migration, deletion of history, UI or scheduling changes. No writes to real backups or user settings. No release or installation.
Use disposable local fixtures only. Preserve complete content hashes, live volume, path and pointer checks before and after work, every durable transition, write verification, rollback and recovery. No skipping old records, sampling or persistent cache. No shared mutable validation results or reuse across writes, retries, pre/post checks or calls.
Work on codex/browseable-incremental-core. Leave unrelated notes untouched. Commit by explicit paths. Record RED and GREEN commands, exit codes, counts, timings and limitations. Run each named Windows suite with both powershell.exe and pwsh using -NoProfile -ExecutionPolicy Bypass -File tests/windows/Run-<suite>.ps1. Require actual assertions and exit 0. Independent spec and quality review after each task.

## Review Focus

- Corrupt an old record without changing its length or timestamp after a clean scan: detect it on the next scan.
- Legacy v1 raw attributes and case-only moves must retain their original interpretation.
- An operation entry differing from its manifest must still fail even when the manifest is valid.
- A valid-looking but different temporary journal must not replace the original.
- A drive swap or interruption between validation and publication must never report a false success.

---

### Task 1: Matched history and changed-save benchmark

**Files:** Create tests/windows/Run-RepositoryPerformanceTests.ps1 and tests/windows/RepositoryPerformanceHelpers.ps1. Reuse tests/windows/AppIntegrationTestHelpers.ps1 for owned fixtures.
**Interfaces:** Run-RepositoryPerformanceTests.ps1 -BaselineWindowsRoot <path> [-CandidateWindowsRoot <path>] [-Smoke]. Candidate defaults to project windows. Baseline is a disposable export of 211da3d:windows. Smoke uses one pair at depth 1; full uses three alternating pairs per workload and shell.

- [ ] Write failing sample assertions: reject missing measurements, wrong history depth, copied bytes on unchanged, mismatched previous/latest hashes, missed old-record damage and unexpected recovery status. Demonstrate failure against an intentionally invalid sample.
- [ ] Seed real matched histories of 1, 5 and 30 committed transactions with a small fixed source set. Assert journal counts, equivalent contents and usable catalog. Isolate each worker version and its absolute paths. Separate setup, probes and verification from timings. Do not suppress durable writes in measured runs.
- [ ] Time fresh catalog inspections and count transaction validations, manifest reads and conversions with equivalent test-only instrumentation. Compare verified-unchanged outcomes, unchanged pointer and no new journal. Exercise a one-byte edit in a 50,000,000-byte file on equivalent dedicated fixtures; compare apply and total times, journal counts, one previous version and independent hashes of both copies. Check recovery parity and reject an older invalid record after restoring its timestamp and length.
- [ ] Run smoke against baseline twice in both shells. Require matching outcomes; report medians, workload, raw observations and cache limits without identifiers. Keep full mode for integration.
- [ ] Commit: Add matched disposable repository and save benchmarks.

### Task 2: Remove duplicate comparison work

**Files:** windows/DataSafe.Manifest.ps1, windows/DataSafe.Transaction.ps1, windows/DataSafe.IncrementalPlan.ps1; tests/windows/Run-IncrementalManifestTests.ps1 and tests/windows/Run-IncrementalTransactionTests.ps1.
**Interfaces:** Keep Compare-DataSafeManifests(Previous,Current) validating raw inputs. Extract Compare-DataSafeNormalizedManifests(Previous,Current) returning the same grouped diff, consuming only locally validated inputs. Null previous remains valid.

- [ ] Add a counting test for repeated conversions inside a transaction and a malformed public comparison test. Assert identical ordered results for initial, unchanged, metadata, error, deletion and case-only move cases. Preserve v1 raw attributes and reject modified inputs on a second call.
- [ ] Run IncrementalManifestTests and IncrementalTransactionTests; expect redundant conversions before refactor.
- [ ] Move the pure grouping logic behind the validating wrapper. Use it only where the exact normalized pair is already available. Keep legacy comparison behavior separate when raw attributes were restored. No bypass flag, no reuse of files or evidence across authority checks.
- [ ] Rerun both suites plus IncrementalPlanTests, IntelligentMoveTests and IncrementalRecoveryRegressionTests. Require fewer conversions, unchanged rejection and recovery outcomes.
- [ ] Commit: Reuse normalized manifests inside one comparison.

### Task 3: Reduce per-record history validation cost

**Files:** windows/DataSafe.Manifest.ps1, windows/DataSafe.Transaction.ps1; tests/windows/Run-IncrementalTransactionTests.ps1 and tests/windows/Run-BackupCatalogTests.ps1.
**Interfaces:** Keep Assert-DataSafeTransactionEntry(Entry,SourceId,RelativePath,RepositoryRoot) and public manifest validation strict. Extract a common ConvertTo-DataSafeValidatedEntry(Entry,Sources) for normalized entry fields using the validated source mapping; keep collection-wide collision and ordering checks in the manifest validator.

- [ ] Add tests counting synthetic one-entry manifest conversions and testing operation entries independently: unexpected fields, invalid lengths, dates, hashes, directory metadata, path traversal, source/destination mismatch and raw vs normalized attributes. Include duplicate keys, invalid encoding and missing/extra history entries.
- [ ] Run IncrementalTransactionTests and BackupCatalogTests; demonstrate repeated synthetic work before changing code.
- [ ] Replace redundant one-file manifest construction with the shared strict field validation. Preserve all original root, source, destination, type, identity, timestamp and path checks including ones formerly implicit in the synthetic manifest. Keep disk reads and full journal reconciliation. Profile before considering additional pure hot-loop changes; no persistent index.
- [ ] Repeat suites plus IncrementalManifestTests and IncrementalRecoveryRegressionTests. Run benchmark smoke, compare old-record rejection, and require lower repeated work without changed decisions.
- [ ] Commit: Validate historical entries without synthetic manifests.

### Task 4: Serialize once per durable journal write

**Files:** windows/DataSafe.Safety.ps1 and windows/DataSafe.Transaction.ps1; tests/windows/Run-FinalSaveMetricsTests.ps1 and tests/windows/Run-IncrementalRepositoryTests.ps1.
**Interfaces:** Write-DataSafeAtomicJson(Path,Value,-CreateOnly) remains the general wrapper. Share a Write-DataSafeAtomicJsonText(Path,Json,-CreateOnly) helper with Write-DataSafeTransactionJournalCore. Use the same depth-32 string and strict UTF-8 bytes for size and publication.

- [ ] Count serializations of the specific journal object per write. Inject temporary corruption or substitution before publication; assert prior authority survives, including create-only collision, insufficient allowance, locked target and interrupted replacement.
- [ ] Run FinalSaveMetricsTests and IncrementalRepositoryTests; demonstrate duplicate serialization.
- [ ] Keep in-memory validation, byte allowance and path guards. Pass the exact serialized payload to the atomic helper; retain write-through, flush, exact readback, JSON validation, independent strict temporary document reread against the final path and atomic publish. Bind reread content to the intended payload. Preserve timing and fault hooks.
- [ ] Repeat both suites plus IncrementalTransactionTests, IncrementalFaultInjectionTests and IncrementalRecoveryRegressionTests. Require one serialization of the journal per publication, all checkpoints and correct failure recovery.
- [ ] Commit: Reuse one serialized journal payload without dropping durability checks.

## Integration and handoff

- [ ] Run full matched benchmark in each shell separately. Compare medians by workload and shell, investigate >5% slowdowns with a second batch, and retain only measured improvements without meaningful regressions. Document results and limits in docs/2026-12-29-repository-performance-results.md.
- [ ] Run node --test, git diff --check 211da3d..HEAD, both shells for AppIntegrationTests, IncrementalEngineIntegrationTests, IncrementalFinalRegressionTests, GuidedRestoreTests, VerificationReadTests and RestoreIntegrityTests. Confirm task suites cover the final affected code; repeat affected tests after fixes. Record skips and failures.
- [ ] Fresh combined review against the spec; fix material findings and review the fix diff. Push the exact reviewed SHA only to codex/browseable-incremental-core. Verify remote head and dispatch build-windows-installer.yml with mode=verify-build only. Confirm matching run and skipped publish-qualified; report link, build status and installer availability accurately.
