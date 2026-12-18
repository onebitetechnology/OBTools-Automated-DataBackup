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
   local time. Use **Restore files or folders** to find the nested file. Back
   out at review: no files should appear. Repeat, check the proposed folder,
   count, size and free space, then confirm. Check the recovered file's hash.
3. Choose **Recover an earlier version**. Restore the replaced “first” copy
   and the deleted “keep” copy. Check their labels and bytes. These are saved
   versions, not a snapshot of the entire PC.
4. Choose **Recover onto a new computer** and select all latest files. Expect
   “second”, the nested file and empty folder, but neither old copy. Verify
   each run used a new folder and preserved the marker and backup tree. No file
   should open automatically. **Open recovered folder** should show the result.
   This restores personal files, not Windows, installed programs or sign-ins.

## What still needs a real second PC

Repeat steps 2–4 on a separate Windows PC with a different account and drive
letter, without copying any DataSafe settings or connecting the original PC.
Start before backup setup. Check the physical drive picker, read-only media,
keyboard focus and access permissions. Confirm no backup job or ownership was
adopted. Record Windows version, time zone, drive types, counts and any skips.

## Automated scope

The verify-build job runs Run-GuidedRestoreTests.ps1 in Windows PowerShell
and PowerShell 7 before packaging and again with
`-WindowsRoot dist/win-unpacked/resources/windows`. The disposable fixtures
write real transactions, remove the test source and config, and compare
recovered content and backup hashes. They simulate volume identities, changed
paths and failure conditions on one machine. The package audit compares the
shipped resources with source before smoke testing. Neither the worker tests
nor the audit exercise the full desktop UI on another computer.
