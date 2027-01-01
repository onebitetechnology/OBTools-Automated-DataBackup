param([string]$WindowsRoot = (Join-Path $PSScriptRoot '../../windows'))
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
. (Join-Path $WindowsRoot 'DataSafe.Transaction.ps1')
. (Join-Path $PSScriptRoot 'AppIntegrationTestHelpers.ps1')

function Assert-ApplyMetrics($rows,$Measured,$Interrupt,$BrokenReport) {
  $apply=@($rows -like '*"applyMs"*')
  if ($BrokenReport -and $apply.Count) { throw 'Reporting fault was not exercised.' }
  if (!$Measured -or $BrokenReport) { return }
  if ($apply.Count -ne 1) { throw 'Expected one final-save metrics record.' }
  $data=ConvertFrom-Json $apply[0].Substring('__OB_METRICS__:'.Length)
  $fields=@('applyMs','journalValidationMs','journalValidationCount','journalWriteMs','journalWriteCount','hashMs','hashCount','commitCheckMs','commitCheckCount')
  if (Compare-Object $fields @($data.PSObject.Properties.Name) -CaseSensitive) { throw 'Unexpected final-save fields.' }
  foreach ($key in $fields) {
    $value=$data.$key
    if ($Interrupt -and $key -eq 'commitCheckCount' -and $value -ne 0) { throw 'Unexpected commit check before promotion.' }
    if (($value -isnot [int] -and $value -isnot [long]) -or $value -lt 0 -or ($key -like '*Count' -and !$value -and !($Interrupt -and $key -eq 'commitCheckCount'))) { throw "Invalid $key." }
  }
  Write-Host $apply[0]
  if (!$Interrupt -and $data.commitCheckCount -ne 1) { throw "Expected one post-pointer commit check; got $($data.commitCheckCount)." }
}

function Test-JournalPublication($Journal,$JournalPath) {
  $probe=@{count=0;fault=''}
  function ConvertTo-Json {
    $text=Microsoft.PowerShell.Utility\ConvertTo-Json @args
    if ([object]::ReferenceEquals($args[1],$Journal)) {
      $probe.count++
      if ($probe.fault -eq 'oversize') { return $text + (' ' * [int]$Journal.metadataOverheadBytes) }
    }
    return $text
  }
  $reader=${function:Read-DataSafeTransactionDocument}
  function Read-DataSafeTransactionDocument($Path,$ExpectedPath) {
    if ($probe.fault -eq 'whitespace') { [IO.File]::AppendAllText($Path,' ') }
    if ($probe.fault -eq 'substitute') {
      # Change createdUtc without changing the transaction ID or byte count.
      $original=[IO.File]::ReadAllText($Path)
      $changed=$original.Replace($Journal.createdUtc,'2020-01-02T00:00:00.0000000Z')
      if ($changed -ceq $original -or $changed.Length -ne $original.Length) { throw 'Invalid timestamp substitution.' }
      [IO.File]::WriteAllText($Path,$changed)
    }
    if ($probe.fault -eq 'corrupt') { [IO.File]::WriteAllText($Path,'{') }
    $document=& $reader $Path $ExpectedPath
    if ($probe.fault -eq 'interrupt') { throw 'Fixture interrupted replacement.' }
    return $document
  }
  Write-DataSafeTransactionJournal $Journal $JournalPath
  if ($probe.count -ne 1) { throw "Expected one journal serialization, got $($probe.count)." }
  $before=Get-DataSafeSha256 $JournalPath
  $Journal.createdUtc='2020-01-01T00:00:00.0000000Z'
  $null=Assert-DataSafeTransactionSchema $Journal $JournalPath
  foreach ($fault in 'collision','locked','oversize','interrupt','corrupt','whitespace','substitute') {
    $probe.fault=$fault
    $held=$null
    if ($fault -eq 'locked') { $held=[IO.File]::Open($JournalPath,'Open','Read','None') }
    $failure=$null
    try { Write-DataSafeTransactionJournal $Journal $JournalPath -CreateOnly:($fault -eq 'collision') }
    catch { $failure=$_.Exception.Message }
    finally { if ($held) { $held.Dispose() } }
    if (!$failure -or (Get-DataSafeSha256 $JournalPath) -cne $before) { throw "Journal authority lost: $fault" }
    if ($fault -eq 'oversize' -and $failure -notmatch 'allowance') { throw $failure }
    if ($fault -eq 'interrupt' -and $failure -notmatch 'Fixture interrupted') { throw $failure }
    if ($fault -in 'whitespace','substitute' -and $failure -notmatch 'payload') { throw $failure }
    if ([IO.Directory]::GetFiles([IO.Path]::GetDirectoryName($JournalPath),'*.tmp').Length) { throw "Temporary leaked: $fault" }
  }
  Write-Host 'PASS one serialization and seven journal publication failures'
}

function Test-FinalSave([switch]$Measured,[switch]$Interrupt,[switch]$BrokenReport) {
  $f=New-AppFixture $WindowsRoot
  try {
    Write-DataSafeJson $f.StatusPath ([PSCustomObject]@{lastBackupAt=$null;lastBackupAttemptAt=$null;lastBackupResult=$null;lastBackupMessage='';destinationStatus='Unknown';recentSnapshots=@()})
    $module=Join-Path $f.Bin 'DataSafe.AppIntegration.ps1'
    # Model a 128 GiB destination in the disposable worker. Keep actual free
    # space, volume identity, filesystem capabilities and all reserve checks.
    [IO.File]::AppendAllText($module,@'

$script:realCapabilities=(Get-Command Get-DataSafeDestinationCapabilities).ScriptBlock
function Get-DataSafeDestinationCapabilities($Path) {
  $capability=& $script:realCapabilities $Path
  $capability.TotalBytes=[long]128GB
  return $capability
}
'@)
    if ($Interrupt) {
      [IO.File]::AppendAllText($module,"`nfunction Invoke-DataSafeOwnedPromotion { throw 'Fixture promotion interrupted.' }`n")
    }
    if ($BrokenReport) {
      [IO.File]::AppendAllText($module,"`nfunction Write-DataSafeApplyMetrics { throw 'Fixture metrics unavailable.' }`n")
    }
    $options=@('-ManualBetaRun','-AppOperationId',[guid]::NewGuid().ToString())
    if ($Measured) { $options+='-MeasureBackup' }
    $lines=& (Get-Process -Id $PID).Path -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $f.Bin backup-engine.ps1) -ConfigPath $f.ConfigPath -StatusPath $f.StatusPath @options
    $markers=@($lines -like '__OB_RESULT__:*')
    if ($markers.Count -ne 1 -or ($LASTEXITCODE -eq 0) -eq [bool]$Interrupt) { throw "Unexpected worker exit: $lines" }
    $result=ConvertFrom-DataSafeTransactionJson $markers[0].Substring('__OB_RESULT__:'.Length)
    $rows=@($lines -like '__OB_METRICS__:*')
    if (!$Measured -and $rows.Count) { throw 'Unrequested diagnostics.' }
    Assert-ApplyMetrics $rows $Measured $Interrupt $BrokenReport
    if ($Interrupt) {
      if ($result.outcome -cne 'failed' -or $result.message -notmatch 'Fixture promotion interrupted') { throw "Lost transaction failure: $lines" }
      if (Get-ChildItem -LiteralPath $f.Destination -Recurse -Force -Filter current-manifest.json) { throw 'Failed apply published a pointer.' }
      return
    }
    if ($result.outcome -cne 'committed') { throw 'Unexpected backup outcome.' }
    $authority=Read-AppFixtureAuthority $f.Root
    $repo=$authority.repository
    if ($Measured -and !$BrokenReport) {
      $baseline=@{transactionId=$result.transactionId;currentManifestId='sha256:'+$authority.pointer.sha256;computerId=$repo.ComputerId;folderName=[IO.Path]::GetFileName($repo.Root);volumeUniqueId='fixture-volume';sourceFingerprint=('a'*64)}
      $clean=$baseline.Clone()
      $clean.verifiedAt=$result.verifiedAt
      $clean.destinationId=$f.Config.destination.id
      $status=ConvertFrom-DataSafeTransactionJson ([IO.File]::ReadAllText($f.StatusPath))
      $status | Add-Member appBackups @{$f.Config.destination.id=@{lastClean=$clean}}
      Write-DataSafeJson $f.StatusPath $status
      $options+=@('-VerifyBaseline',[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $baseline -Compress))))
      $lines=& (Get-Process -Id $PID).Path -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $f.Bin backup-engine.ps1) -ConfigPath $f.ConfigPath -StatusPath $f.StatusPath @options
      $rows=@($lines -like '__OB_METRICS__:*"verificationMs"*')
      if ($LASTEXITCODE -or $rows.Count -ne 1) { throw "Expected measured verification: $lines" }
      $data=ConvertFrom-Json $rows[0].Substring('__OB_METRICS__:'.Length)
      $fields=@('verificationMs','verificationBytes','verificationReads','verificationReadMs','verificationHashMs','verificationOtherMs')
      if (Compare-Object $fields @($data.PSObject.Properties.Name) -CaseSensitive) { throw 'Unexpected verification fields.' }
      foreach ($key in $fields) {
        if (($data.$key -isnot [int] -and $data.$key -isnot [long]) -or $data.$key -lt 0) { throw "Invalid $key." }
      }
      if ($data.verificationBytes -ne 40 -or $data.verificationReads -ne 8 -or
          $data.verificationMs -ne ($data.verificationReadMs+$data.verificationHashMs+$data.verificationOtherMs)) { throw 'Wrong verification totals.' }
      Write-Host $rows[0]
    }
    $journal=Read-DataSafeTransaction (Join-Path $repo.TransactionRoot ($result.transactionId+'.json'))
    if ($journal.state -cne 'committed' -or $authority.pointer.transactionId -cne $journal.transactionId) { throw 'Inconsistent commit.' }
    $null=Assert-DataSafeCurrentPointer $repo $authority.pointer $journal.currentManifest
    foreach ($name in 'a','b','c','d') {
      $restore=Join-Path $f.Root "$name.restored"
      [IO.File]::Copy((Join-Path $repo.LatestRoot "Docs\$name.txt"),$restore)
      if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($restore)) -cne [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("original-$name"))) { throw 'Restored bytes changed.' }
    }
    if ($Measured -and !$BrokenReport) { Test-JournalPublication $journal (Join-Path $repo.TransactionRoot ($result.transactionId+'.json')) }
  } finally { Remove-AppFixture $f }
}

Test-FinalSave -Measured
Test-FinalSave
Test-FinalSave -Measured -BrokenReport
Test-FinalSave -Interrupt
Test-FinalSave -Measured -Interrupt
Test-FinalSave -Measured -Interrupt -BrokenReport
