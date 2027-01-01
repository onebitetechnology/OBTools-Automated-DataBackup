# Phase 1 incremental efficiency

A fresh empty diff now hashes each unchanged Latest file **four times instead of five** during apply. Baseline, final tree and both post-publication checks remain. The skipped pass checked metadata that no operation could have changed. Recovery still handles outstanding intent. For actual changes, metadata lookup uses one case-insensitive source-ID and relative-path index instead of filtering all new operations for every entry.

## Disposable Windows measurements

One PowerShell 7 sample per case before Phase 1 and after these changes. Each pair is before → after; single values were identical. Source reads count scan SHA-256 calls, not staging. Apply hash bytes include manifests and other control files, not just payload. Copied bytes are staged file contents, not total disk writes. History and Latest count ordinary files.

| Case | Source reads | Apply hash bytes | Copied bytes | History | Latest | Apply ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Unchanged | 0 → 4 | 39616 → 39548 | 0 | 0 | 4 | 3379 → 3971 |
| Modified | 1 → 4 | 74577 | 9 | 1 | 4 | 8046 → 8692 |
| Renamed | 1 → 4 | 79042 | 17 | 1 | 4 | 9625 → 11387 |
| Moved | 1 → 4 | 78930 | 17 | 1 | 4 | 9683 → 11080 |
| Identical new path | 1 → 5 | 72889 | 17 | 0 | 5 | 7257 → 8311 |

To repeat, use New-MetadataFixture 4 from tests/windows/Run-IncrementalFinalRegressionTests.ps1 in a disposable test root per row. Leave nested/file-1.txt unchanged, overwrite with “new bytes” (no newline), rename to renamed.txt, move to the source root, or copy to nested/twin.txt. Count real source hashes in New-DataSafeSourceManifest with the prior manifest; plan, stage and call Measure-Apply. Compare each Latest file against its source with Get-FileHash and check any history payload equals literal-payload-1. These checks passed. The unchanged reduction of 68 hash bytes is one pass over four 17-byte files. Timings exclude scan and stage; concurrent tests and cache state were uncontrolled. These runs were slower and do not establish a speedup.

## Costs and limits

- Source hashes are recomputed even when timestamps and lengths match. A warm OS cache can reduce physical reads; it cannot establish file identity. Cloud placeholders may need hydration or fail if content is unavailable.
- Changed files are copied whole. Renames, moves and identical files at separate paths need independent content, not hard links or block deduplication. Legacy snapshots still recopy files independently.
- Zero copied bytes can include empty additions, metadata changes or deletions. Scan totals describe current files, not historical deletions. Older results may lack counts. Recovery alone does not prove a fresh scan.
- Even unchanged runs write a manifest, pointer and journal (three apply journal writes, 17,647 bytes in this sample), verify the tree and check staging for cleanup. Changed samples needed 10–12 apply journal writes. No installed app, removable media, live cloud or large-workload qualification is implied.
