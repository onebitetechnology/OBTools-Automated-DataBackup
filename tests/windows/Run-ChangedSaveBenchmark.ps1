param(
  [string]$WindowsRoot=(Join-Path $PSScriptRoot '../../windows'),
  [ValidateRange(1,99)][int]$Runs=3,
  [switch]$Smoke
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
. (Join-Path $WindowsRoot DataSafe.Transaction.ps1)
. (Join-Path $PSScriptRoot AppIntegrationTestHelpers.ps1)

function Invoke-ChangedSample {
  $f=New-AppFixture $WindowsRoot
  try {
    Write-DataSafeJson $f.StatusPath ([PSCustomObject]@{lastBackupAt=$null;lastBackupAttemptAt=$null;lastBackupResult=$null;lastBackupMessage='';destinationStatus='Unknown';recentSnapshots=@()})
    # Match the metrics suite's disposable capacity model, preserving actual free bytes.
    [IO.File]::AppendAllText((Join-Path $f.Bin DataSafe.AppIntegration.ps1),@'

$script:realCapabilities=(Get-Command Get-DataSafeDestinationCapabilities).ScriptBlock
function Get-DataSafeDestinationCapabilities($Path) {
  $capability=& $script:realCapabilities $Path
  $capability.TotalBytes=[long]128GB
  return $capability
}
'@)
    # Decimal MB: 50 + 30 + 23 x 40 = 1000. Smoke uses four tiny files.
    $count=if ($Smoke) { 4 } else { 25 }
    $unit=if ($Smoke) { 1 } else { 1000000 }
    $random=[Random]::new(42)
    for ($i=0;$i -lt $count;$i++) {
      $size=if (!$i) { 50 } elseif ($i -eq 1) { 30 } else { 40 }
      $buffer=[byte[]]::new($size*$unit)
      $random.NextBytes($buffer)
      $name=[char](97+$i)
      $path=Join-Path $f.Source "$name.txt"
      [IO.File]::WriteAllBytes($path,$buffer)
      [IO.File]::SetLastWriteTimeUtc($path,[datetime]'2025-01-01Z')
    }
    $edit=Join-Path $f.Source a.txt
    $prior=Get-DataSafeSha256 $edit
    $seed=Invoke-AppVerificationWorker $f
    if ($seed.outcome -cne 'committed') { throw 'Seed failed.' }
    $stream=[IO.File]::Open($edit,'Open','ReadWrite')
    try {
      $byte=$stream.ReadByte()
      $stream.Position=0
      $stream.WriteByte($byte -bxor 1)
    } finally { $stream.Dispose() }
    [IO.File]::SetLastWriteTimeUtc($edit,[datetime]'2025-01-01Z')
    $latest=Get-DataSafeSha256 $edit
    $timer=[Diagnostics.Stopwatch]::StartNew()
    $lines=& (Get-Process -Id $PID).Path -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $f.Bin backup-engine.ps1) -ConfigPath $f.ConfigPath -StatusPath $f.StatusPath -ManualBetaRun -AppOperationId ([guid]::NewGuid().ToString()) -MeasureBackup
    $timer.Stop()
    $rows=@($lines -like '__OB_METRICS__:*"applyMs"*')
    $markers=@($lines -like '__OB_RESULT__:*')
    if ($LASTEXITCODE -or $rows.Count -ne 1 -or $markers.Count -ne 1) { throw "Unexpected changed worker: $lines" }
    $result=ConvertFrom-DataSafeTransactionJson $markers[0].Substring('__OB_RESULT__:'.Length)
    if ($result.outcome -cne 'committed' -or $result.copyBytes -ne 50*$unit -or $result.scanCounts.unchanged -ne ($count-1)) { throw "Wrong changed sample: $markers" }
    $sample=ConvertFrom-Json $rows[0].Substring('__OB_METRICS__:'.Length)
    $sample | Add-Member elapsedMs $timer.ElapsedMilliseconds
    foreach ($pass in 'changed','unchanged') {
      if ($pass -eq 'unchanged') {
        $repeat=Invoke-AppVerificationWorker $f
        if ($repeat.outcome -cne 'committed' -or $repeat.copyBytes -ne 0 -or $repeat.scanCounts.unchanged -ne $count) { throw 'Unexpected repeat work.' }
      }
      $repo=(Read-AppFixtureAuthority $f.Root).repository
      $history=@(Get-ChildItem -LiteralPath $repo.HistoryRoot -Recurse -File -Force)
      if ($history.Count -ne 1) { throw "Expected only one earlier version after $pass." }
      $restore=Join-Path $f.Root restored
      [IO.File]::Copy($history[0].FullName,$restore,$true)
      if ((Get-DataSafeSha256 $restore) -ne $prior) { throw 'Wrong earlier bytes.' }
      [IO.File]::Copy((Join-Path $repo.LatestRoot 'Docs\a.txt'),$restore,$true)
      if ((Get-DataSafeSha256 $restore) -ne $latest) { throw 'Wrong latest bytes.' }
    }
    Write-Host "changedSameSize smoke=$Smoke $(ConvertTo-Json $sample -Compress)"
    return $sample
  } finally { Remove-AppFixture $f }
}

$samples=@(1..$Runs | ForEach-Object { Invoke-ChangedSample })
$median=[ordered]@{}
foreach ($field in $samples[0].PSObject.Properties.Name) {
  $values=@($samples | ForEach-Object { $_.$field } | Sort-Object)
  $median[$field]=($values[[math]::Floor(($Runs-1)/2)]+$values[[math]::Floor($Runs/2)])/2
}
Write-Host "changedSameSize median n=$Runs smoke=$Smoke $(ConvertTo-Json $median -Compress)"
foreach ($sample in $samples) {
  if ($sample.commitCheckCount -ne 1) { throw "Expected one post-pointer commit check; got $($sample.commitCheckCount)." }
}
