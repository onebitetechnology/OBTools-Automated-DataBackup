# Windows backup feedback and final-save diagnostics

Goal: tell customers what succeeded, what needs action and how long to keep the drive connected. Incremental Windows backups only.

## Approaches

Keep the manual result separate from schedule health. Suppressing all setup warnings would hide genuine failures; refreshing the catalog cannot repair a schedule bound to a different volume. Prefer a clearly scoped copy estimate over silence on a first run. Use measured destination history for a whole-job estimate, not PC scan speed. Measure save costs before optimizing: skipping recovery writes could put files at risk.

## Proposed behavior

- With fresh matching durable verification, current drive, selection, computer, version and catalog, and only an independently identified schedule mismatch, show “Backup checked — no changes found. Automatic backups need attention. Review your schedule in Settings.” Keep schedule warnings visible and scheduled writes blocked. Never rebind, disable or remove tasks automatically. Keep missing, stale, conflicting or failed evidence unconfirmed.
- If copy throughput is reliable but final-save history is insufficient, show “About 2 minutes of copying left. Saving and checking come next.” With comparable destination and change history show a rounded whole-run estimate. Drop stale estimates. During uncalibrated saving show “Saving changes — keep your drive connected.” Reserve “Finishing up” for final confirmation. No countdown for unchanged checks.
- Record aggregate final-save timings and counts for journal validation, durable writes, hashing and commit checks. No paths or file contents. No new disk scans, backup format changes or reduced checks. Use measurements to prioritize later optimization.

## Acceptance

Test matching and mismatched evidence, stale schedule versus genuine backup problems, cold and learned timings, the 25-file USB timeline and unchanged checks. Use disposable data, verify timing collection does not change backup outcomes, independently review and run the feature branch Windows verify-build only. No publishing, installation or changes to live automation.
