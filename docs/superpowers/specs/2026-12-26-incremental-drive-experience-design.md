# Faster Windows incremental backups and guided replacement

## Intent and approaches

Make the tested Windows incremental beta faster without relaxing integrity, and guide nontechnical customers from a missing drive to a working schedule. Keep existing browseable Latest Backup and Earlier Versions, retention, restore, legacy operation, beta restrictions and manual access. No format migration, remote reporting, live task changes, publishing or installation in this work.

The customer chose performance first, guided replacement with schedule choice, then clearer results and ETA in one verification build. A different volume must not inherit permission just because its letter matches. Forcing customers through legacy selection or rebuilding the schedule by hand also fails the goal. Prefer explicit reuse after verification to silent redirection. Engineering choice: eliminate proven duplicate work before considering a new journal format or caching file hashes across mutations. Label measured progress rather than guessing from source scan time.

## 1. Performance and integrity

Baseline: 25 files / 1 GB; one same-size 50 MB edit took 76 s end-to-end, including 36.2 s applying, 174 hash calls, 29 schema validations and 11 journal writes. Timers overlap. Compare identical disposable inputs and history before and after, not against a different USB layout.

The normal forward path checks the committed tree immediately after publishing the pointer and again inside the state transition. Consolidate only where the transition necessarily validates the same authority and complete tree before durable success. Retain independent pre-publication verification, preconditions, post-publication failure detection, recovery and rollback checks. Examine repeated recovery-record processing; reduce redundant serialization or validation computation only with equivalent evidence. Preserve strict disk readback, schema checks, mutation intents, flushes and atomicity. Do not cache hashes by size/time or across writes, callbacks, unlocks or recovery. Leave any unsafe optimization out and explain it.

Test corrupted files and pointers, interruptions on either side of publication, rollback, rename/move, history and restore equivalence, unchanged and changed backups, and compare measured counters and timings under both PowerShell versions. Require a demonstrable reduction in repeated work; no fixed time promise.

## 2. Guided replacement and schedule reuse

On missing or mismatched incremental destination, keep backup blocked. Offer Reconnect original drive, Set up replacement drive and Get help. Allow an explicitly chosen different letter. Existing authorized drive returning with its original identity and valid enrollment resumes normal operation; no automatic switch back once a replacement is active. Distinguish remembered sets by label, letter, folder, computer and last verified date where available.

A separate incremental setup path must not require a legacy switch. Preview the selected removable drive, capacity/free space, real incremental folder, enabled sources and automation effect. Explain that the new backup starts separately, history stays on the old drive, and nothing is erased. Require explicit destination confirmation and existing beta safeguards. Check eligibility, space including reserve, fresh Windows volume identity and catalog, bound to the reviewed selection, before enrollment and again before writes. Reject ambiguous, unsupported, disconnected, swapped or changed selections. For existing backups offer the matching remembered set or guided recovery, not silent adoption or overwrite. Cancel before confirmation leaves the configuration intact. Preserve the original record and recovery access.

Use the existing serialized controller, authorization and task verification paths. Keep the old schedule as a proposal, never as permission to write to a new destination. No automatic writes until verified first manual backup and explicit schedule consent. Failed or interrupted setup must remain recoverable without authorizing either an unintended drive or an unverified schedule. Retry after failed first backup. Preserve the pending choice across restart and dismissal. Prevent task races and block unresolved scheduled intents.

After fresh verified success, including a matching already-replaced drive with the stale schedule seen in the pilot, offer:

> Your new backup drive is ready. Continue daily at 10:52 AM on DataSafe Test (E:)?
> Continue with previous schedule (recommended) | Review or change schedule | Keep automatic backups off

Use actual local time, frequency/day, reminder preference, sources and drive. Continue explicitly confirms the displayed choices; revalidate before enabling. Review opens prefilled settings and requires save/confirmation. Off explicitly revokes old automation via supported controls. Dismiss leaves automation blocked for this drive, with an actionable reminder. Do not claim success until persistence and task verification succeed. For absent, invalid or incompatible proposals use normal schedule setup, not fabricated defaults. Surface clear retry/help for failures. No immediate replay of missed runs from the old enrollment.

Test reused letters, duplicate names, low space, existing backups, returning original, stale consent, cancellation, disconnects, restarts, failed task operations, source changes and all three decisions using disposable fixtures and simulated task controls.

Engineering decision after review: successful confirmation of the replacement is the cutoff. Persist a blocked pending replacement before authorizing any new work. Even if its first backup fails, reconnecting the original cannot silently resume its schedule. Offer explicit switch-back and schedule review. Before confirmation, a returning original still follows its existing valid schedule.

## 3. Results and timing

Show a short outcome first: “1 file updated (50 MB). Your previous version is available.” Only promise history when confirmed. Preserve accurate counts for added, moved, deleted, metadata-only and unchanged files, warnings and failed verification. Keep exact bytes in diagnostics. Use a consistent decimal formatter for backup summaries: 0 bytes, 1 byte, 1 KB, 1.5 MB, 50 MB, 1 GB, 1 TB. Round sensibly at unit boundaries and avoid raw large byte strings, misleading zeros or invalid values.

Remove repeated “Saving changes” by separating activity from “Keep your drive connected.” Retain final confirmation and stale-data safeguards. For shorter transfers use comparable clean destination history when available, or a shorter stable sampling window with enough distinct measurements and sustained progress for a copy-only estimate. When unreliable show measured progress (e.g. “20 MB of 50 MB copied”) rather than a speculative total. No countdown on unchanged checks. Cover the observed 16-second copy and 36-second save, bursts, stalls, mismatched history, zero sizes, and terminal states on both dashboard and dialog.

## 4. OneDrive setup check

The observed manual action returned a skipped beta result, exit 0 and no ordinary stdout. The host misclassified this as fresh success and persisted the fallback. A wording-only fix would still mislead. Use a real, read-only local probe for an explicit interactive check, keeping unattended beta checks disabled and legacy background policy intact. No new Microsoft login, cloud permissions, uploads, network verification or control of OneDrive. Online proof of uploaded contents, quota or provider errors is separate future work.

Label the card “OneDrive setup” and the button “Check OneDrive setup”. Move unrelated retention information out of the card; keep it in Settings. Use a short, time-stamped result and a next action, not an account address, list of paths or process output. Example for a positive local result:

> OneDrive is running. Desktop and Documents are in OneDrive.
> To check upload progress, select the OneDrive cloud icon near the Windows clock.
> Open OneDrive | Get help

Report only detected facts: installation (including per-machine), configured account, running client and known folder locations. Do not claim a session is signed in, a folder protected or files uploaded from registry entries. When evidence is partial or conflicting, name the missing step (start OneDrive, check account setup, check a folder or contact support). Do not launch OneDrive without user choice. Normalize and deduplicate roots case-insensitively with trailing separators removed, handle multiple accounts and use directory boundaries; missing paths must not count. Test the PowerShell conditional grouping in root collection. Keep sensitive values out of rendered messages and new logs.

Use a structured, validated result for this request and merge only the cloud field in the host, never rewrite backup state from the probe. Do not persist a new successful check time on skip, stale/malformed output, empty success, unsupported systems or failure. Show that this check could not be completed, a retry/help action, and clearly distinguish any earlier valid result. Treat old free-text reports including “Exited with code 0.” as requiring a fresh check. Test the actual beta entry point, exit-zero skip, errors, duplicates, absent/stopped/running client, incomplete folders and status preservation. Dashboard and dialog agree.

## Delivery

Implement and independently review each stage and the combined changes. Run Node regressions, Windows worker tests on Windows PowerShell and PowerShell 7, and feature branch verify-build only. Report exact commit, run link, remaining limits and follow-up USB tests. Internal module boundaries, fixture design and conservative timing thresholds are engineering decisions.
