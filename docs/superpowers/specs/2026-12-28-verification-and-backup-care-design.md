# Windows beta: verification performance and backup care

## Intent and boundaries

Make a reconnected drive faster to verify, show useful progress and correct local dates, and warn customers when automatic backups stay blocked. Keep Latest Backup and Earlier Versions browseable. Preserve recovery, retention, scheduling, rollback, compatibility and the existing beta restrictions. No format migration, publishing, installation, live schedule changes, remote reporting or unattended support submissions. Use disposable fixtures for writes. The PC's temporary 18:37 schedule is not a test fixture.

## Approaches

The customer prioritized integrity. Engineering recommendation: tune sequential reads and observe real work, retaining full content verification. A Windows change journal can describe recorded changes but cannot prove stored bytes remain intact. Never substitute journal records, metadata, prior hashes or sampling for reading files. Avoid parallel USB reads as a default: extra contention and simultaneous open files make performance and failure handling less predictable. Do not promise a fixed speedup.

## 1. Verify every byte efficiently

On 9c723f9, scheduled checks of 25 files (1,000,000,480 bytes) took 10.056 and 75.979 seconds in verification alone. That timer also includes authority and filesystem checks. Cache effects are plausible, not proven as the only cause.

Optimize the unchanged backup tree digest path first. Compare the existing reader with bounded, larger sequential buffers and explicit large reads using the same SHA-256, sharing restrictions, long-path handling and disposal on all exits. Keep other operations unchanged unless separately justified and tested. Preserve single-reader operation, exact length/type/metadata checks, unexpected-file detection, source evidence, lock, live volume, manifest, pre/post authority checks and interruption handling. Never reuse a partial digest or silently accept a read failure. Fail closed on disconnect or mismatch.

Record aggregate bytes actually read, read calls, time in reads, digest work and remaining verification overhead without paths or identifiers. Distinguish application reads from actual physical IO. Compare baseline and candidate on matched disposable 1 GB and small-file workloads across Windows PowerShell 5.1 and 7. Alternate order and report medians, read counts and cache limitations. Require identical hashes, fewer application reads on large files and no material regression before adopting the reader. Cover empty, partial final block, mid-read failure, same-size/timestamp corruption, missing/extra files, reparse points and authority changes. Confirm real cold USB behavior separately after build; do not eject a live drive or flush system caches.

## 2. Correct local times

Use Windows time-zone rules at each instant, not today's offset or an assumed zone. Preserve UTC storage, scheduled wall-clock times and existing filenames. Use a bounded, batched host conversion for displayed dates where needed; avoid shell launches per timestamp. Show labeled UTC if conversion fails. Audit dashboard, OneDrive card and result (including previous checks), backup history, recovery, settings and warnings. Reproduce the Alberta case: 2026-12-28T15:18:16.797Z must show 9:18:16 AM at UTC−06, not 8:18. Test winter, summer, historical changes, another zone, missing values and legacy data without changing the PC clock.

## 3. Progress and ETA

The current checking phase emits a single marker and suppresses subsequent estimates. Add bounded, monotonic verification progress with actual bytes/files checked versus known work; throttle updates including during large files. Keep scan and verification counts separate. Example: “Checking your backup · 420 MB of 1 GB checked”. Show remaining time for this phase only when supported by comparable clean verification history or sustained current throughput. Label its scope; never predict an unchanged outcome or promise whole-job completion early. Use separate bounded timing history by destination and source selection. Do not learn from errors, stalls or incomplete runs. Keep older history readable.

On save, refresh trustworthy estimates from genuine progress. If stale, show “Still saving your changes. Keep your drive connected.” without a frozen countdown. Never announce completion before confirmation. Keep dashboard and dialog consistent. Test the 39-second unchanged run, slow 109-second catch-up, changed 50 MB run where the estimate vanished around 56 seconds, cold start, out-of-order markers, stalls and disconnects.

## 4. Missed backup and direct support

For enabled automatic backups, record a blocked due check and escalate on a repeat check at least 30 minutes after the original due time, even with optional reminders off. Example: offline at 18:37 and 18:52, warn at 19:07 if still blocked. Count a single unresolved incident across checks, restarts and later slots. Do not escalate solely because verification is slow. Preserve immediate urgent alerts and existing optional reminders without duplicate alerts for the same condition. Explain the exception beside the reminder switch. Persist minimal backward-compatible incident evidence separately from backup success; do not change retry/dispatch permissions. Reset after verified recovery including verified unchanged, not mere reconnection. Respect explicit disable and schedule replacement without carrying stale alerts to another drive.

Show a persistent actionable dashboard warning, last verified time or no verified backup, reason and “Contact One Bite Technology”. Missing drive example: “Your backup is overdue. Reconnect your backup drive and leave this PC on and signed in. DataSafe will try again automatically.” Give accurate separate guidance for other blockers. Request one Windows alert per unresolved escalation, honor Windows suppression, and distinguish a requested notification from actual visibility. Route clicks to support from the live or background app; test activation after process exit and document any Windows limitations. Dashboard support must work independently of toast delivery. Never transmit logs or contact support without consent.

An earlier accepted reminder or urgent notification about the same blockage counts as the incident's alert. Escalate the dashboard at 30 minutes without another toast. An earlier failed notification does not count; allow one escalation request and retain the dashboard fallback. A distinct urgent failure must still surface.

Test enabled/disabled reminders, early recovery, repeat checks, delayed wake, restart, notification failure, urgent overlap, later recurrence, scheduled catch-up, and navigation without submitting anything.

## Delivery

Builder chooses internal interfaces, buffer size, sampling thresholds and fixture tooling within these boundaries. Test first, independently review each change and the whole branch, correct findings, and run Node and relevant Windows suites in both shells including recovery, automation, UI and packaging checks. Push only reviewed feature commits to codex/browseable-incremental-core. Dispatch build-windows-installer.yml in verify-build mode only. Verify SHA and publishing skipped; report timing evidence, limitations, run link and installer status. No release or installation.
