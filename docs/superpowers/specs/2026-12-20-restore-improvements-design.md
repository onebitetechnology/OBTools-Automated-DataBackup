# DataSafe Restore Centre — approved outcomes, December 20

People should recognize the same backup across screens, understand where their folder went, and recover files without risking newer work.

## Approaches
The owner chose Option 1: keep both automatically. Asking people whether to replace, skip or keep both invites accidental overwrites. Keeping only the existing separate-folder workflow would still require manual copying. Retain it as the safe fallback and the only replacement-PC workflow.

## Design
Use Windows local time for each individual backup instant across Restore Centre and dashboard, including date-specific daylight changes. Never shift stored UTC instants or rename existing archives. Distinguish backup creation from attempt completion.

Show “Moved or renamed” for a directory whose contents demonstrably moved together to a new directory in one validated transaction. Keep “Deleted” for true deletions. Do not guess based on names, empty directories, split moves or ambiguous contents. Preserve historical selection, paths and version bytes.

Offer “Original location” and “Another location” for file/folder recovery. Preview the actual destination and collision names before confirmation. Original location requires the same verified PC, protected source and volume. Never trust removable media to choose a write target. Missing evidence, unsafe or changed paths, replacement PCs and unsupported selections retain separate-folder recovery. Do not overwrite, delete, or modify existing files. The proposed collision convention is “Change me (recovered).txt”, then “Change me (recovered 2).txt”. Verify bytes, show failures honestly, and preserve the existing manual fallback.

## Boundaries
Windows incremental recovery only. Keep existing backups readable. No automatic restore or migration. Use disposable fixtures; no changes to live data, scheduled tasks or installed beta. Independent task and final reviews, then feature-branch-only push and one verify-build run. No publication or installation.
