# DataSafe dashboard and scanner follow-up

## Intent and approaches

Make drive trouble actionable once, let customers see that discovery is working, and explain exactly what was and was not checked. The user chose local OneDrive discovery over blanket exclusion. A blanket exception for OneDrive paths would not establish locality. Retain the existing worker and conservative failure behavior; add a narrow metadata-only route. Reuse existing dashboard actions rather than a second decision system.

Keep the scanner manual, read-only and limited to the current user's existing local scope. No downloads of cloud files, provider refreshes, network enumeration, link traversal, private content, raw paths in reports, or changes to backup data, selections, schedules or sync settings. No new installation dependencies. Support Windows PowerShell 5.1 and PowerShell 7, standard and deep scans, and the existing preview restrictions. Use disposable synthetic fixtures only; no live scan, install or publish.

## Customer behavior

1. One coherent dashboard warning for a mismatched or absent drive plus missed backups. Give the next step, due/last verified information when known, drive choices and one support route. Hide internal identifiers from everyday advice. Preserve other issues, replacement verification, schedule reuse, help and accessibility. Never promise an automatic restart when blocked. Provide padding, gaps and wrapping on small or scaled windows.
2. Give immediate feedback, a moving activity indicator, elapsed seconds and real activity labels, not an invented percent. Stop remains available. Clear timers and pending progress on every terminal path; show plain retry/help instructions after timeout. Keep existing scan budgets and privacy.
3. Prioritize detected apps and data. Show text with color badges, collapse unconfirmed apps with no evidence and keep inaccessible data visible. Describe bookmark collections, local mail archives and offline mail caches in plain language. Explain partial results by cause without revealing personal details. Included means saved selection only; no backup, recoverability or cloud sync guarantee.
4. Use registered current-user OneDrive roots only where they intersect existing scan scope. A root above redirected Documents on another fixed local drive may be checked as an ancestor only; never enumerate its siblings or expand scope. Confirm every ancestor and candidate using Windows metadata; reject unknown tags, links, recall, offline, partial and unsafe locations before descent. Avoid enumeration that could populate cloud folders. Never open OneDrive data streams, including profile mappings. Preserve strict settings checks, exclusion rules, count/size budgets and deduplication. If reliable information is unavailable, report a scoped limitation, not absence. No change to what is backed up.

## Verification and delivery

Exercise the observed three-warning state and mixed failures at 1080×760 and larger sizes with long labels. Verify cancellation, stale replies and safe handling of local, unavailable and ambiguous cloud entries. Domain-specific helper layout and styling are builder choices. Independent review for each task and the combined branch. Push only the reviewed feature commit, verify remote identity, and dispatch verify-build on Windows; confirm publishing skipped. Installed PC testing is separate.
