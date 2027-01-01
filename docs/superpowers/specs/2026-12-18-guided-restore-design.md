# DataSafe Restore Centre — Windows incremental backups

## Outcome

A customer can recover files without navigating internal backup folders or having the original PC. With a readable backup drive and Windows installed, the customer can restore personal data even if the original computer, Windows profile, saved settings and local DataSafe identity are gone. Nothing requires a working original source, an existing backup job, a remembered drive letter or enrolling the old backup for writing.

## Approaches

1. Add guided file recovery for the original PC first. Smaller, but it leaves the highest-stress recovery scenario dependent on Explorer and local configuration.
2. **Selected by the user:** one guided recovery engine for the original PC and replacement PCs. More drive-discovery and safety tests now, but consistent choices and protections on either PC. Keep ordinary files and Explorer access.

## Customer experience

Expose Restore files on the first screen even before setup and in Settings → Restore. Preserve existing legacy assisted restore and incremental browsing. Use the existing Windows desktop app, visual style and accessibility patterns; support keyboard navigation, clear back/cancel actions before copying, and no technical identifiers as primary labels.

- **Restore files or folders** → choose a source folder, navigate or search the latest backup, select one or multiple files or folders.
- **Recover an earlier version** → find a file by name or folder, including deleted files, and choose a dated version. Show the source, relative path, size, local date/time and whether replaced or deleted. Dates identify the backup that held the file, not its modification date. A history folder is partial; never imply a complete past snapshot. Offer selection of an archived folder's saved contents only with an explicit partial-history notice.
- **Recover onto a new computer** → choose the backup drive and old PC, then select all latest backed-up files or particular folders. “All” excludes deleted and superseded copies. Link to earlier versions separately.

For each route let the customer explicitly choose the drive and PC when needed, with a current configured backup preselected if validated. Identify PCs by name, backup date and a disambiguator when names collide. Support refresh and selecting another drive. No automatic writes or adoption. Empty, missing, unreadable and incomplete sets explain what to do next.

**Proposed destination rule:** choose a local folder on the current PC through the Windows picker. Create a fresh “Recovered files” subfolder with a unique suffix if needed, preserving source grouping, nested paths and empty directories. Never replay old absolute paths or inject data into a live browser/mail profile. No in-place replacement or merging in this beta. Disambiguate repeated names deterministically before review. Show the resulting destination, file count, size, skipped/unavailable content and free-space check before explicit Restore confirmation. A changed selection invalidates confirmation.

Show progress and keep the app responsive. Prevent conflicting operations during copying. Report verified counts separately from skipped or failed items; never claim success on missing or corrupt data. Offer Open recovered folder, retry via a fresh review, and existing Get help with customer-approved support preview. Human-readable guidance for disconnected or changed drives, insufficient space, permission problems, locked files, damaged records and interruptions. No automatic sending. A customer can always browse ordinary files separately if guided verification is unavailable.

## Safety and engineering decisions (proposed)

- Use a separate read-only recovery path for incremental format 2, not the legacy snapshot writer. Never modify the backup, ownership, configuration, tasks or health evidence as a consequence of recovery. Do not depend on a writable backup drive. Never run, preview or auto-open recovered files. Recover browser/email data as files only; credentials, application settings and sign-in portability are not promised.
- Use Electron main-owned drive/folder selection, validated IPC and opaque short-lived selection and review IDs. No renderer-supplied paths or shell commands. Bind the plan to the selected source volume, PC identity, committed manifest and selected history records, entries, destination and target volume. Recheck immediately before copying and reject a swap, stale plan, duplicate identity or unknown selection. Keep listing bounded and paginated. Serialize with backup/restore work.
- Resolve only within the explicitly selected physical volume and validated DataSafe Backups PC directory. Treat all metadata as untrusted. Validate the current pointer, manifest digest, identity and committed evidence. For history bind archived files to committed operation old entries and expected categories. Use relative paths derived from validated records. For changed letters, validate the original recorded path relationships lexically and map only the verified repository-relative portion to the selected root in memory. Never probe arbitrary old paths, rewrite records, or weaken existing write-side validation. Reject ambiguous, incomplete or pending transactions for guided recovery of the affected set. Do not silently hide a broken set.
- Disallow traversal, device names, alternate streams, unsafe aliases, links/reparse escapes, overlapping backup/target roots or writing to the backup volume. Support ordinary local Windows destinations including long paths where supported. Check target free space and filesystem limits. Use exclusive creation and no-replace finalization. Verify SHA-256 and length of each restored file against the recorded entry before reporting success. This detects corruption, not malicious replacement of an entire backup and its records. Avoid publishing partial files as complete; keep partial work clearly marked on interruption and preserve verified files. Never delete existing customer content or resume automatically.
- Maintain backward compatibility with existing UTC history and new offset names from commit 0758c8d. Present friendly local times from Windows, not Electron's default zone. Preserve legacy snapshot restore unchanged. No Windows/OS image restore, program installation, historical whole-PC reconstruction, ownership transfer or recovery from the sole failed backup medium.

## Recovery limits proposed after independent review

- Isolate damage where evidence is independent. Block the affected PC set for ambiguous identity, unresolved writes or untrusted current authority. A damaged historical file alone must not block an independently verified Latest Backup. Disable affected versions with an explanation. Never infer a safe version by guessing from filenames.
- If individual files are known to be missing or unreadable, list the omissions at review. Offer “Restore available files only” with a separate explicit acknowledgement when at least one safe file remains. Show an incomplete result even if every remaining file verifies. During copying isolate file failures but halt on volume changes, unsafe destinations or invalidated backup authority.
- Prefer a nonsynced local destination. Exclude known cloud-sync roots including registered OneDrive locations for this beta. Explain why and offer a local alternative. Warn that other sync or backup software may copy files from the destination; do not promise detection of all sync tools.

## Acceptance and handoff

Test with isolated disposable repositories and destinations, including absent local identity/config, another user name and drive letter, multiple PCs, existing files, latest folder and single-file restore, earlier and deleted versions, old and new time labels, damaged data, interrupted transfer, insufficient space, stale selection, drive swap, unsafe paths, repeated clicks and simultaneous backup. Verify hashes, unchanged backup tree and existing destinations, no config adoption, accurate messages and accessible recovery from first launch. Test packaging of all helpers and preserve the legacy regression suite. No destructive real-PC failure simulation.

Use subagent implementation, independent task reviews and whole-branch review including the time-zone change. Run the Windows verification workflow in verify-build mode only on the feature branch; no release, merge, signing, automatic installation or publication. Report tested scope and what still requires a real second PC. Builder chooses internal APIs, module boundaries, batching and test fixture mechanics within these constraints.
