# DataSafe repository performance — 2026-12-29

Compared 211da3d with a20ba30 on one Windows PC. With 30 committed records,
the median unchanged run fell by 15.8% in Windows PowerShell and 4.3% in
PowerShell 7. The 50 MB changed run fell by 10.0% and 8.2% respectively.
No measured time median regressed. Small differences may be noise.

## Medians (milliseconds and counts)

Shell | Depth | Version | Catalog | Inspection | Worker | Apply | Transactions | Reads | Conversions
---|---|---|---:|---:|---:|---:|---:|---:|---:
5.1.26100.10248 | 1 | baseline | 691 | 1228 | 2514 | - | 1 | 5 | 8
5.1.26100.10248 | 1 | candidate | 685 | 1139 | 2429 | - | 1 | 5 | 6
5.1.26100.10248 | 5 | baseline | 1480 | 1913 | 4472 | - | 5 | 13 | 52
5.1.26100.10248 | 5 | candidate | 1341 | 1773 | 4019 | - | 5 | 13 | 26
5.1.26100.10248 | 30 | baseline | 5636 | 6066 | 15108 | - | 30 | 63 | 327
5.1.26100.10248 | 30 | candidate | 4871 | 5309 | 12717 | - | 30 | 63 | 151
5.1.26100.10248 | Save | baseline | - | - | 9496 | 5158 | - | - | -
5.1.26100.10248 | Save | candidate | - | - | 8547 | 4585 | - | - | -
7.7.0 | 1 | baseline | 607 | 1057 | 2386 | - | 1 | 5 | 8
7.7.0 | 1 | candidate | 594 | 1045 | 2350 | - | 1 | 5 | 6
7.7.0 | 5 | baseline | 1588 | 2041 | 5141 | - | 5 | 13 | 52
7.7.0 | 5 | candidate | 1524 | 1975 | 4844 | - | 5 | 13 | 26
7.7.0 | 30 | baseline | 6755 | 7219 | 15857 | - | 30 | 63 | 327
7.7.0 | 30 | candidate | 6291 | 6744 | 15169 | - | 30 | 63 | 151
7.7.0 | Save | baseline | - | - | 10537 | 5849 | - | - | -
7.7.0 | Save | candidate | - | - | 9669 | 5390 | - | - | -

Catalog is instrumented; inspection includes process overhead. Worker is a
separate unchanged or changed run; apply is part of the changed run.
Counts are per catalog inspection, not per backup. Do not add these times.

## Method and limits

Run tests/windows/Run-RepositoryPerformanceTests.ps1 with -BaselineWindowsRoot
pointing at an export of 211da3d:windows, first in powershell.exe, then pwsh
(-NoProfile -ExecutionPolicy Bypass -File). Three alternating pairs per workload,
fresh worker processes, warm OS cache, local temporary storage and a simulated
volume identity. Setup and damage probes excluded. 48 observations passed.
The history fixture changes one 10-byte file per commit. Unchanged runs copied
zero bytes and retained the pointer. Both versions rejected same-length,
timestamp-preserving journal damage and detected pending recovery. Save uses
a separate one-record fixture with one changed byte in 50,000,000 bytes;
both old and new hashes were verified independently, with one earlier version.
Results are not a USB throughput estimate. History cost still grows with depth.

Both shells passed 124 interruption cases, 46 catalog cases, 16 recovery cases,
20 restore integrity cases, 30 engine and 19 app integration cases, plus
move, guided restore, read verification and final regression checks.
Node: 375 passed, two fixture-dependent skips. A pre-existing limitation remains:
the catalog can report committed after manual removal of an archived file.
It checks unexpected objects but is not proof of complete archive availability.

## Raw timing observations (ms, in pair order)

Shell | Depth | Version | Catalog | Inspection | Worker | Apply
---|---|---|---|---|---|---
5.1.26100.10248 | 1 | baseline | 711, 690, 691 | 1953, 1228, 1141 | 2564, 2514, 2504 | -
5.1.26100.10248 | 1 | candidate | 680, 685, 695 | 1598, 1124, 1139 | 2436, 2429, 2423 | -
5.1.26100.10248 | 5 | baseline | 1480, 1481, 1463 | 2516, 1913, 1901 | 4472, 4519, 4424 | -
5.1.26100.10248 | 5 | candidate | 1354, 1341, 1341 | 2193, 1771, 1773 | 3993, 4028, 4019 | -
5.1.26100.10248 | 30 | baseline | 5672, 5636, 5634 | 6500, 6066, 6063 | 15108, 15145, 15094 | -
5.1.26100.10248 | 30 | candidate | 4885, 4871, 4863 | 5762, 5309, 5296 | 12698, 12717, 12786 | -
5.1.26100.10248 | Save | baseline | - | - | 9496, 9466, 9517 | 5158, 5143, 5184
5.1.26100.10248 | Save | candidate | - | - | 8578, 8539, 8547 | 4604, 4581, 4585
7.7.0 | 1 | baseline | 719, 600, 607 | 1725, 1046, 1057 | 2456, 2370, 2386 | -
7.7.0 | 1 | candidate | 668, 594, 594 | 1594, 1042, 1045 | 2397, 2300, 2350 | -
7.7.0 | 5 | baseline | 1714, 1587, 1588 | 2663, 2039, 2041 | 5141, 5165, 5137 | -
7.7.0 | 5 | candidate | 1581, 1516, 1524 | 2507, 1969, 1975 | 4866, 4763, 4844 | -
7.7.0 | 30 | baseline | 7623, 6525, 6755 | 9154, 7013, 7219 | 15844, 15975, 15857 | -
7.7.0 | 30 | candidate | 6823, 6291, 6284 | 7815, 6744, 6737 | 15169, 14925, 15186 | -
7.7.0 | Save | baseline | - | - | 10537, 10061, 10827 | 5849, 5441, 5917
7.7.0 | Save | candidate | - | - | 9667, 9669, 9681 | 5328, 5390, 5394
