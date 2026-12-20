# Test guided recovery on Windows

Use a disposable Windows account, a spare drive containing only a test DataSafe
incremental backup (format 2), and a local, nonsynced destination on a different
volume. Never disconnect a working backup, change a customer's settings or
delete real files to simulate a failure.

### Guided restore capacity in this beta

For each PC, guided restore reads up to 4096 records in each of the manifests
and transactions folders, up to 32 MiB per record and 256 MiB combined across
both folders. These limits apply to backup metadata, not the size of your
personal files. Even healthy backups can exceed them as history grows.

On a disposable set above a limit, check that the PC is disabled, the limit is
identified and no damage or reconnect warning appears. Nothing should open
automatically. In File Explorer, open DataSafe Backups on the drive, then the
computer folder. Copy (don't move) files from Latest Backup to a new local
folder. Earlier Versions contains individual older copies, not full snapshots.
Manual copies lack guided hash verification. Do not delete backup records to
reduce the size.

### Recovery walkthrough

1. Prepare two completed test backups. In the first, include a nested file, an
   empty folder, a document containing “first” and another containing “keep”.
   In the test source only, change “first” to “second” and remove the “keep”
   document before the second backup. Record both backup times and file hashes.
   Put a marker in an existing **Recovered files** folder at the destination.
2. Choose **Restore files** on first launch or in Settings. Use Tab, Space and
   Enter to choose the drive and PC. Check the displayed dates against Windows
   local time. Use **Restore files or folders** to find the nested file.
   Select **Choose destination** → **Another location**. Back
   out at review: no files should appear. Repeat, check the proposed folder,
   count, size and free space, then confirm. Check the recovered file's hash.
3. Choose **Recover an earlier version** and **Another location** after
   selection. Restore the replaced “first” copy
   and the deleted “keep” copy. Check their labels and bytes. These are saved
   versions, not a snapshot of the entire PC.
4. Choose **Recover onto a new computer** and select all latest files. Expect
   “second”, the nested file and empty folder, but neither old copy. Verify
   each run used a new folder and preserved the marker and backup tree. No file
   should open automatically. **Open recovered folder** should show the result.
   This restores personal files, not Windows, installed programs or sign-ins.

### Keep both on the original test computer

1. Use a disposable protected folder outside sync roots with a new incremental
   backup on a different volume. Back up `Change me.txt`, then change its
   contents locally. Record both hashes.
2. Select that file, **Choose destination** → **Original location**. Expect no
   folder picker. Check the original folder and **Keep both** preview for
   `Change me (recovered).txt`. Cancel and verify neither file changed or appeared.
3. Repeat, create a test marker at the proposed name after review, then
   confirm. Verify both existing files survived and the restore did not claim
   success. Review again: check `Change me (recovered 2).txt`, confirm, and
   verify the displayed location and backed-up hash. Repeat with an earlier
   version and a nested folder. Check every skipped name before allowing a
   partial restore, then check verified, skipped and failed counts.
4. Let a review expire for five minutes and confirm it cannot copy. Try an
   older backup without source evidence or select more than 100 files.
   Expect an explanation and **Another location** with the selection intact.
   Verify **Recover onto a new computer** only offers a separate folder.

## What still needs a real second PC

Repeat steps 2–4 of the Recovery walkthrough on a separate Windows PC with a different account and drive
letter, without copying any DataSafe settings or connecting the original PC.
Start before backup setup. Check the physical drive picker, read-only media,
keyboard focus and access permissions. Confirm no backup job or ownership was
adopted. Record Windows version, time zone, drive types, counts and any skips.

## Intelligent moves

Do not downgrade after backing up with this version. Even a baseline without
moves can write a v4 transaction. Older workers may refuse to continue. Keep
all records and use a compatible version. File Explorer shows current names
in Latest Backup and physical archives for edits and deletions. It cannot
reconstruct former names if guided recovery is unavailable or over capacity.
Changing a protected root does not create historical aliases for the root.

With permission only, repeat separately on disposable NTFS, exFAT and FAT32
media. Record filesystem, build, shell, hashes, results and skips. Never
reformat a drive for this test.

1. Complete a baseline with unique files and an empty nested directory.
   Rename a folder and move one unchanged file. Back up again; check the
   moved count, zero copied payload bytes and unchanged hashes at new paths.
2. Move the file again, then edit it and reuse the original name for different
   content. Back up after each change. Disconnect only the test source.
3. From a fresh profile without setup, choose Recover an earlier version.
   Search for each former name, check “Moved or renamed” and restore into
   separate new folders by date. Verify names, bytes and the empty directory.
   Latest and replacement-PC recovery must show only current names.

### Legacy writer qualification

For each trusted old build, capture a JSON array of objects with `folder`
(Windows scripts directory) and full SHA-256 values `transaction`, `worker`,
`catalog` for DataSafe.Transaction.ps1, backup-engine.ps1 and
DataSafe.AppIntegration.ps1 respectively. Run Run-IntelligentMoveTests.ps1
with `-CasePattern Legacy -LegacyInventory <inventory.json>` in both shells.
This executes copies of trusted scripts; never use a third-party inventory.
Require explicit schema refusal and unchanged repository inventory for each
distinct combination. Missing builds or a bypass block qualification.

Local incremental builds (SHA-256 prefixes for identification; the first row
includes installed beta.70 and pre-change source, the last includes the
earliest CI beta.70 scripts; no inference from version alone):

| Transaction | Worker | Catalog |
|---|---|---|
| 2FF81EFD1E3AB021 | 14F246D57B962F4F | 6351007A54AFCA51 |
| AB0F33E1B4E5C5DB | 14F246D57B962F4F | 1BF8550FB5789185 |
| AB0F33E1B4E5C5DB | D0C7BE9982A54EE1 | 09640BDFEF79705E |
| BD0C7358AC3C0F84 | D0C7BE9982A54EE1 | 09640BDFEF79705E |
| AB0F33E1B4E5C5DB | D0C7BE9982A54EE1 | 40CD6DF900C01D85 |
| AB0F33E1B4E5C5DB | D0C7BE9982A54EE1 | 48A3E6457FE1B690 |
| 889F20BBDEB15131 | 6F90080BC50B896F | 6A89CE81A578D718 |

## Automated scope

The verify-build job runs Run-GuidedRestoreTests.ps1 and
Run-IntelligentMoveTests.ps1 in Windows PowerShell
and PowerShell 7 before packaging and again with
`-WindowsRoot dist/win-unpacked/resources/windows`. The packaged move smoke
selects Matches, Worker and Apply; interruption tests run against source.
The legacy inventory is a separate local qualification step. The disposable fixtures
write real transactions, remove the test source and config, and compare
recovered content and backup hashes. They simulate volume identities, changed
paths and failure conditions on one machine. The package audit compares the
shipped resources with source before smoke testing. Neither the worker tests
nor the audit exercise the full desktop UI on another computer.
