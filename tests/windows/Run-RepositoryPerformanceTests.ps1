param(
  [Parameter(Mandatory=$true)][string]$BaselineWindowsRoot,
  [string]$CandidateWindowsRoot,
  [switch]$Smoke
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
if (!$CandidateWindowsRoot) { $CandidateWindowsRoot=Join-Path $PSScriptRoot '../../windows' }
. (Join-Path $PSScriptRoot 'RepositoryPerformanceHelpers.ps1')
. (Join-Path $BaselineWindowsRoot 'DataSafe.Transaction.ps1')
. (Join-Path $BaselineWindowsRoot 'DataSafe.AppIntegration.ps1')
. (Join-Path $PSScriptRoot 'AppIntegrationTestHelpers.ps1')
function Get-DataSafeAppVolumeUniqueId([string]$ResolvedPath) { 'fixture-volume' }

# Every observation gate must fail closed; do not time invalid workloads.
$valid=@{depth=5;after=5;catalogMs=1;inspectMs=1;workerMs=1;transactions=5;reads=5;conversions=5;
  copied=0;badState='invalid';pendingState='recovery-required';recovery='none'}
$changed=@{applyMs=1;workerMs=1;before=1;after=2;previous=1;original='A';archived='A';
  edited='B';latest='B';copied=50000000;recovery='none'}
foreach ($case in @(
  @{inspectMs=0},@{inspectMs=$null},
  @{catalogMs=$null},@{depth=4},@{after=6},@{copied=1},@{badState='committed'},
  @{pendingState='committed'},@{recovery='committed'},@{archived='B'},@{latest='A'},@{applyMs=$null}
)) {
  $key=@($case.Keys)[0]
  $bad=$valid.Clone()
  $kind='History'
  if ($key -in 'archived','latest','applyMs') { $bad=$changed.Clone(); $kind='Save' }
  if ($key -eq 'inspectMs' -and $null -eq $case[$key]) { $bad.Remove($key) } else { $bad[$key]=$case[$key] }
  try { Assert-RepositorySample $bad $kind 5 }
  catch { if ($_.Exception.Message -like 'Invalid sample:*') { continue }; throw }
  throw "Invalid sample accepted: $key"
}
Assert-RepositorySample $valid History 5
Assert-RepositorySample $changed Save 1
Write-Host 'PASS: 12 invalid samples rejected and 2 controls accepted.'

$pairs=if ($Smoke) { 1 } else { 3 }
$depths=if ($Smoke) { 1 } else { 1,5,30 }
$roots=@{baseline=$BaselineWindowsRoot;candidate=$CandidateWindowsRoot}
Write-Host "PowerShell $($PSVersionTable.PSVersion); pairs=$pairs; warm OS cache, fresh processes, local temporary storage and fixture volume identity."
Write-Host 'History: 1 changed 10-byte file per commit, instrumented catalog and verified unchanged. Save: one byte changed in 50000000 bytes at depth 1. Timing excludes setup and probes; apply is inside worker.'
foreach ($depth in @($depths)+@('Save')) {
  $rows=@{baseline=@();candidate=@()}
  $seeds=@{}
  $fixtures=@()
  try {
    if ($depth -ne 'Save') {
      foreach ($side in 'baseline','candidate') {
        $fixture=New-AppFixture $roots[$side]
        $fixtures+=$fixture
        $seeds[$side]=Initialize-RepositorySample $fixture $depth
        Enable-CatalogCounters $fixture
      }
    }
    for ($pair=1;$pair -le $pairs;$pair++) {
      $order=if ($pair%2) { 'baseline','candidate' } else { 'candidate','baseline' }
      foreach ($side in $order) {
        if ($depth -eq 'Save') {
          $fixture=New-AppFixture $roots[$side]
          try {
            $seed=Initialize-RepositorySample $fixture 1 -Large
            $row=Measure-SaveSample $seed
          } finally { Remove-AppFixture $fixture }
        } else {
          $row=Measure-HistorySample $seeds[$side]
        }
        $row.pair=$pair
        $row.side=$side
        $rows[$side]+=$row
      }
    }
    foreach ($side in 'baseline','candidate') {
      $keys='applyMs','workerMs'
      if ($depth -ne 'Save') {
        $probe=Test-HistoryProbes $seeds[$side]
        foreach ($row in $rows[$side]) {
          $row.badState=$probe.badState
          $row.pendingState=$probe.pendingState
          Assert-RepositorySample $row History $depth
        }
        $keys='catalogMs','inspectMs','transactions','reads','conversions','workerMs'
      }
      $median=@{}
      foreach ($row in $rows[$side]) { Write-Host "PASS raw $depth $(ConvertTo-Json $row -Compress)" }
      foreach ($key in $keys) {
        $values=@($rows[$side] | ForEach-Object { $_[$key] } | Sort-Object)
        $median[$key]=$values[($pairs-1)/2]
      }
      Write-Host "Median $depth $side $(ConvertTo-Json $median -Compress)"
    }
  } finally {
    foreach ($fixture in $fixtures) { Remove-AppFixture $fixture }
  }
}
