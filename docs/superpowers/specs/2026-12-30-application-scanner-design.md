# Apps & Email: read-only discovery

## Intent and approaches

Help a home user spot important local browser and email data that could be lost with a PC. Quick fixed-folder checks miss relocated mail. Always searching entire drives would cost time and expose unrelated data. The approved choice is intelligent discovery with a separate optional Deep Scan. Phase 1 estimates what is selected and explains recovery limits; it never verifies a backup or guarantees account access.

Windows desktop, Windows PowerShell 5.1 and PowerShell 7, existing Electron and Node; no new dependencies. Manual, current Windows user only. No writes to customer files, logs, settings, backup data or scheduled tasks. No network, elevation, app launch, private content or credential access. No automatic inclusion, backup, restore, release or installation. Use disposable fixtures only in testing.

## Customer experience

Add Apps & Email beside the existing Protected items controls. Keep the existing pickers unchanged. Opening the panel explains scope. Scan checks known locations, Deep Scan repeats that check and searches more places after a clear scope notice. Show running mode, Stop, Close, retry and a readable empty or partial result. No USB required. Each supported app gets an installation signal independent of data presence, counts by data kind, estimated local size in familiar units, saved selection status and a short recovery note/next action. Avoid naming personal files, accounts or profiles. Include a route to existing support, without attaching results.

Use Included only for data covered by saved, enabled source selections, Not included for known unselected data, Needs review for mixed/uncertain selection or cache-only mail, Unable to check for inaccessible or incomplete assessment. Never confuse a missing app with inaccessible locations. Explain unsaved edits are excluded. A browser can have bookmarks selected while other profile data is not. A profile copy alone doesn't guarantee passwords; guide users to check sync themselves. Outlook PST files can be reopened in a compatible app; OST caches are not portable archives. Thunderbird local mail and settings may need reconnection. Don't claim that all cloud mail is stored locally.

## Discovery and limits (implementation choices)

Use an isolated hidden Windows worker with bounded output and time. Support Chrome, Edge, Brave, Firefox, Opera, Thunderbird, Classic Outlook and New Outlook. Check known executable or registration markers independently of standard data roots; distinguish evidence from unknown. Discover multiple profiles, local mail folders, Outlook PST archives, OST indicators, signatures and templates. Include redirected local Documents and profile locations from Firefox/Thunderbird profiles.ini. Limit reads to filesystem metadata, installation/configuration markers and bounded profile directory mappings, never browsing history, message contents, account databases, passwords or tokens. Estimate logical local file bytes, not compressed storage or guaranteed backup size; omit known caches, mark incomplete counts and avoid overlapping totals.

Deep Scan searches the current user's local profile and local redirected Documents for additional PST archive files and recognizable profile markers. Exclude unrelated users, other drives outside those roots, network paths, backup repositories, links/junctions and cloud placeholders. No universal disk search. Never follow paths outside allowed roots via profile mappings. Report limitations instead of silently treating skipped data as safe. Keep check results in memory; only allowlisted categories, flags, counts and sizes reach the UI. Don't expose arbitrary paths or commands through the renderer. Cap work and support cancellation; late results must not replace newer results.

Both modes use the same boundary: the current local user profile plus local Windows Documents, LocalAppData and RoamingAppData roots, even when redirected to a different fixed volume. No arbitrary mapped profile outside these roots; report it as needing review without probing it. Deep enumeration is limited to the user profile and Documents; known app checks also use AppData. Check installation separately using known local installation paths or registry markers. Display Outlook archives once in a shared Outlook data group, without guessing ownership or counting twice for Classic and New Outlook.

## Verification

Use synthetic directories and mocked Windows discovery evidence, including inaccessible, redirected, duplicate and unsafe locations. Check privacy, coverage boundaries, non-mutation, cancellation, supported shells, IPC, packaging and accessible UI. Independent subagent review per task and combined review. No change to backup engine, legacy picker behavior or destination enrollment.
