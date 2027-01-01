# DataSafe Phase 1 — Verify without creating a version

## Goal and approaches

The customer chose staged optimization, retaining full content checks. The unchanged 1 GB / 25-file run took 56 seconds, including about 17 seconds of external inspections. Reduce repeat work without changing what can be restored. Tuning process startup alone leaves three destination passes and growing journals. Metadata-only shortcuts risk silent corruption and are excluded. Windows change tracking, periodic verification, pruning, format migrations and new drive data structures are outside this phase.

## Contract

For desktop format 2 manual and scheduled runs only, use the existing worker, repository lock, recovery-first sequence, drive and source validation, full source SHA-256 scan, exclusions, planning and scheduling authorization. Require a matching prior clean baseline and owned committed repository, no recovery, warnings, errors, incomplete enumeration, review, operations or changes of any kind (including folders, metadata, moves and source selection). Compare all restore-relevant inventory fields, ignoring only per-run identifiers/times. Zero bytes alone proves nothing. Valid but ineligible plans follow normal transactions; suspicious evidence must block or require recovery, never be optimized away.

For eligible runs, verify the entire Latest Backup once against the authoritative existing manifest using the full tree validator (content, metadata with existing tolerance, entry types, missing and extra paths, reparse safeguards). Check current pointer and manifest digest, drive, owner, selection, config and scheduled authority before and after; retain source stability checks. No change to backed-up files, pointer, manifest, history or durable transaction journal. Retain required locking and cleanup. No claim of atomic snapshots against concurrent external edits. Any detected race, interruption, mismatch or uncertainty must prevent clean success.

## Evidence, schedule and UI

Use an explicit verified-unchanged result, never reinterpret an ordinary replayed commit. Bind to a fresh operation ID, start/verification interval, destination, volume, computer, folder, source fingerprint, unchanged transaction and manifest identifiers. Require a complete clean scan and positive full-tree verification, matching counts, no warnings, zero copy and independent fresh post-run confirmation. Reject missing, stale, malformed or cross-run evidence. Never relax existing new-commit checks. Persist last attempt and clean verification together only after validation; retain last committed version and original creation time. Health uses verified time. Scheduled completion needs durable evidence matching the specific pending operation, prior pointer, approved settings and enrollment; reconcile after restart exactly once. Failed persistence or absent evidence cannot clear a missed run. Older clients and unsupported callers must fail closed or stay on the existing path.

Dashboard, history and notifications distinguish “Checked just now — no changes found” from “Last version saved …”. Show checking progress during actual verification, no fictitious copying or saving. Do not train copy estimates on this path. Preserve ordinary browsing and fresh-PC recovery.

## Measurements and rollout

Record local elapsed times per inspection, worker startup, source scan, planning, destination validation, final confirmation and UI completion, plus aggregate byte/file counts without paths or file contents. Separate process startup from historical catalog parsing. Reduce duplicate launches only where the same fresh checks can still be made at the same decision points. Keep independent final confirmation. Leave process packaging and internal result representation to the builder.

Test first on disposable fixtures: edits preserving size/time, empty files, metadata, renames, deletes, corruption, foreign/missing drive, stale pointer, replay, concurrent config change, failed writes, interrupted checks, scheduler restart, legacy and restore. Compare before/after medians across repeated runs (1 GB, many small files, long history), checking actual SHA-256 reads, unchanged journal count and restore equivalence. Under 20 seconds is aspirational, not a reason to skip checks. Require independent review and Windows verification before app trials. No publishing.
