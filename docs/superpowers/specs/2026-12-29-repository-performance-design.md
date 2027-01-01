# DataSafe Windows: faster repository checks and final saves

## Intent and boundaries

Reduce time spent validating backup history and saving a change while retaining the same protection, recovery choices and browsable files. Baseline 211da3d on the test PC: a 25-file, 1 GB set with a single same-size 50 MB edit took 65.45 s. The two full inspections took 5.98 and 6.63 s and a separate volume probe 1.65 s. Apply took 32.4 s. Timers overlap: do not add journal validation, writes and hashing together. A separate five-record catalog profile observed 79 manifest conversions and 13 manifest reads. These observations are not a controlled benchmark or targets.

Keep existing Windows PowerShell 5.1 and PowerShell 7 support, file formats, paths, diagnostics privacy, scheduled operation authority, compatibility and beta limits. No new database, installer dependency, migration, deletion of history, UI or scheduling changes. No writes to real backups or user settings. No release or installation.

## Approaches

Use the requested within-inspection optimization. Reuse strictly validated data only inside the call that owns it, and optimize the cost of validation itself. A persistent history index could avoid more work but cannot establish that old records have not changed. Skipping old journals, reducing verification or postponing checks until after success would weaken protection. Parallel reads risk contention on removable media. Expect cost to still grow with history; measure how much rather than promising constant time.

## Four work areas

1. Avoid redundant conversions in the comparison and transaction paths. Keep public entry points validating untrusted input. Internally consume the exact normalized manifests or indexes already created in that same validation, never caller assertions of validity. Preserve legacy raw attributes, ordering, error semantics, move decisions and independent before/after catalog and volume checks.
2. Reduce cost per historical record. Measure strict parsing, field validation and repeated manifest construction. Optimize hot loops or pure parsing of identical bytes in a single inspection, bounding any reuse. Read every required file afresh, retain strict encoding, duplicate key and schema rejection, location and identity checks, reconciliation and detection of unexpected entries. No cache keyed only by name, size, timestamp, transaction ID or mutable object identity. Never share mutable results between records. No cached authority across calls, retries, writes, or pre/post checks.
3. Speed final save through cheaper repeated validation and serialization, not fewer safety checkpoints. Keep checks on the in-memory transaction and an independent strict reread of actual temporary bytes before publication. Preserve metadata limits, atomic replacement, flushes, locks, rollback evidence, all journal transitions, complete content hashes and final authority checks. Do not batch away durable writes or weaken interruption handling. Keep timing counters meaningful.
4. Use disposable matched histories at 1, 5 and 30 committed transactions, including an old record damaged after a clean scan. Compare baseline and candidate with equivalent valid inputs on both shells. Record catalog time, transaction/manifest validation counts, changed-save time, unchanged outcome, versions and recovery parity. Include a same-size 50 MB change, verify previous and new bytes independently, and separate fixture creation from measurement. Use repeated alternating measurements and medians, disclose warm cache and fixture limits. Investigate repeat slowdowns over 5%; keep only measured improvements without meaningful regressions. Build the measurement harness early to guide the other work.

## Integrity and delivery

Test malformed and same-length/timestamp altered historical records, missing or extra entries, pointer/drive swaps, partially written journals, forced interruptions, rollback, legacy recovery and rename/move behavior. A failure must never become a confirmed clean backup. Compare outcomes against the baseline including rejection paths. Run Node and affected Windows suites in both shells. Independent review per change plus combined review, resolve material findings and rerun relevant tests. Only push reviewed commits to codex/browseable-incremental-core and dispatch build-windows-installer.yml in verify-build mode. Verify exact SHA, publishing skipped and report actual build status. Reserve installed USB testing for a later approved step.

Builder selects internal helper names, instrumentation and fixture construction. If safe speedups are smaller than hoped, report the limitation; do not relax validation to meet a target.
