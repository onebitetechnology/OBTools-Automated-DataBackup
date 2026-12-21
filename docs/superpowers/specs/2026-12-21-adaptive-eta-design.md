# Adaptive backup timing — approved design

Help customers decide how long to keep their drive connected. Replace technical phase-only messaging with useful activity and a rounded estimate for the whole remaining backup when supported.

## Approaches
Treating four milestones as equal time would mislead. Prior runtimes alone miss a large new copy. Use the approved combination: recent successful timings for this destination and comparable selection, refined by actual files checked, changed bytes and measured rates as the run proceeds.

## Experience
Start with “Preparing your backup…”; report “Checking files…” then e.g. “1,245 files checked”. Show “About 3 minutes remaining” or “Less than a minute remaining” once credible. Update smoothly as copying and verification progress. When measurements are insufficient or stale, explain current activity without inventing a countdown. Finish with “Finishing up…” while waiting for confirmation. No premature zero or success.

## Boundaries
Windows incremental backups only. Preserve legacy timing, scheduled operation, verification, recovery and commit rules. No extra disk scan, dependencies, file names in new progress data or changes to backup format. Estimates never establish success. Use disposable fixtures only; no live backup, settings or installation changes.

Keep bounded aggregate timings in local status only. Ignore malformed, stale or unrelated samples. Loss of timing information must not interrupt a backup. Test first runs, repeats, changes in speed, zero changed bytes, long gaps, interrupted runs, and stale events. Review each task independently and the whole branch before one nonpublishing verification build.
