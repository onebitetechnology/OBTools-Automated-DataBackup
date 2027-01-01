param([string]$WindowsRoot = (Join-Path $PSScriptRoot '../../windows'))
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $WindowsRoot 'DataSafe.Transaction.ps1')
$root = Join-Path ([IO.Path]::GetTempPath()) ('datasafe-progress-' + [guid]::NewGuid().ToString('N'))
Ensure-DataSafeDirectory $root
try {
  $source = Join-Path $root 'source'
  Ensure-DataSafeDirectory $source
  [IO.File]::WriteAllBytes((Join-Path $source 'private.bin'), [byte[]]::new(5MB))
  $job = [PSCustomObject]@{ id='docs'; path=$source; name='Documents' }
  $samples = [Collections.Generic.List[object]]::new()
  $capture = { param($sample) $samples.Add($sample.Clone()); 'ignored output'; throw 'offline reporter' }
  $manifest = New-DataSafeSourceManifest @($job) -OnProgress $capture
  if ($samples.Count -eq 0) { throw 'Missing scan counters' }
  if ($manifest -is [array] -or $manifest.sourceErrors.Count -or $samples[-1].filesChecked -ne 1 -or $samples[-1].bytesScanned -ne 5MB) { throw 'Bad scan or leaked callback output' }

  $repo = Initialize-DataSafeRepository $root 'Progress PC' ([guid]::NewGuid().ToString('D'))
  $cap = Get-DataSafeFilesystemCapabilities 'NTFS'
  $cap | Add-Member TotalBytes ([long]20GB)
  $plan = New-DataSafeIncrementalPlan $repo $null $manifest $cap 100GB
  $tx = New-DataSafeTransaction $repo $plan
  $staged = Stage-DataSafeTransaction $tx -OnProgress $capture
  if (-not [object]::ReferenceEquals($tx,$staged) -or $staged.state -ne 'prepared') { throw 'Unexpected staging output' }
  if (-not ($samples | Where-Object { $_.activity -eq 'copying' -and $_.filesDone -eq 0 -and $_.bytesDone -gt 0 -and $_.bytesDone -lt $_.bytesTotal })) { throw 'Missing mid-file progress' }
  foreach ($activity in 'copying','verifying') {
    $last = @($samples | Where-Object { $_.activity -eq $activity })[-1]
    if ($last.filesDone -ne 1 -or $last.bytesDone -ne 5MB -or $last.bytesTotal -ne 5MB) { throw "Bad $activity counters" }
  }
  $null = Invoke-DataSafeTransaction $tx
  $gate = @{}
  $ticks = @(foreach ($ms in 0..2000) { if (Test-DataSafeWorkDue $gate scanning $ms) { $ms } })
  if (($ticks -join ',') -ne '0,1000,2000' -or -not (Test-DataSafeWorkDue $gate copying 2001)) { throw 'Burst throttling or transition failed' }
  'PASS scan, mid-file copy, verification, reporter isolation and burst throttle'
} finally {
  foreach ($owner in @($script:DataSafeTransactionOwners.Values)) {
    if ($null -ne $owner.Handle) { Release-DataSafeOperationLock $owner.Handle (ConvertTo-DataSafeExtendedPath $owner.LockPath) }
  }
  [IO.Directory]::Delete($root,$true)
}
