param([string]$WindowsRoot=(Join-Path $PSScriptRoot '../../windows'),[string]$CasePattern='.')
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
. (Join-Path $WindowsRoot 'DataSafe.Transaction.ps1')
. (Join-Path $WindowsRoot 'DataSafe.AppIntegration.ps1')
. (Join-Path $PSScriptRoot 'AppIntegrationTestHelpers.ps1')
$passes=0; $failures=New-Object 'System.Collections.Generic.List[string]'; $fixtures=New-Object 'System.Collections.Generic.List[object]'
function Assert-True([bool]$Value,[string]$Message) { if (-not $Value) { throw $Message } }
function Test-Case([string]$CaseName,[scriptblock]$Body) {
  if ($CaseName -notmatch $CasePattern) { return }
  try { & $Body; $script:passes++; Write-Host "PASS: $CaseName" } catch { $script:failures.Add("${CaseName}: $($_.Exception.Message)"); Write-Host "FAIL: $CaseName : $($_.Exception.Message)" }
}
function New-Fixture { $f=New-AppFixture $WindowsRoot; $fixtures.Add($f); return $f }
function New-Repository($f,[string]$Name='Catalog PC',[string]$Id=([guid]::NewGuid().ToString('D')),[switch]$Foreign) {
  if (-not $Foreign) { Write-DataSafeJson (Join-Path $f.Root incremental-computer-id.json) ([PSCustomObject]@{formatVersion=1;computerId=$Id}) }
  return Initialize-DataSafeRepository $f.Destination $Name $Id
}
function Add-Backup($f,$repo,[switch]$Pending,[switch]$RollbackRetained,[string]$PostArchiveRollback='') {
  $pointer=Read-DataSafeCurrentPointer $repo
  $old=if ($null -ne $pointer) { Read-DataSafeManifest (Join-Path $repo.MetadataRoot $pointer.manifestPath) } else { $null }
  $manifest=New-DataSafeSourceManifest @([PSCustomObject]@{id='docs';path=$f.Source;relativeDestination=@('Docs')})
  $plan=New-DataSafeIncrementalPlan $repo $old $manifest (Get-DataSafeDestinationCapabilities $repo.Root) (Get-DataSafeFreeBytes $repo.Root)
  Assert-True ($plan.BlockingErrors.Count -eq 0 -and -not $plan.DeletionReviewRequired) 'Fixture plan requires deletion approval or has blocking errors.'
  $tx=New-DataSafeTransaction $repo $plan; $null=Stage-DataSafeTransaction $tx
  $owner=Get-DataSafeTransactionOwner $tx
  if ($PostArchiveRollback) {
    $stopped=$false
    try {
      $null=Invoke-DataSafeTransaction $tx { param($boundary)
        # Stop only after ALL old objects have actually been archived, including
        # the parent directories (the core archives deepest-first).
        if ($boundary.Phase -ceq 'archived' -and @($tx.operations | Where-Object {$null -ne $_.historyPath -and $_.archiveState -cne 'done'}).Count -eq 0) { throw 'catalog fixture stopped after archive' }
      }
    } catch { if ($_.Exception.Message -notmatch 'catalog fixture stopped after archive') { throw }; $stopped=$true }
    Assert-True $stopped 'Actual archived boundary not reached.'
    foreach ($op in @($tx.operations | Where-Object {$null -ne $_.historyPath})) {
      Assert-True (Test-DataSafeTransactionObject $op.historyPath $op.oldEntry) 'Actual old history object not archived.'
    }
    if ($PostArchiveRollback -cin @('rollingBack','missing-stage')) {
      if ($PostArchiveRollback -ceq 'rollingBack') { Set-DataSafeTransactionState $tx rollingBack }
      else { [IO.File]::Delete(@($tx.operations | Where-Object {$null -ne $_.stagedPath})[0].stagedPath) }
      Release-DataSafeOperationLock $owner.Handle (ConvertTo-DataSafeExtendedPath $owner.LockPath); $owner.Handle=$null
      $result=Recover-DataSafeTransaction $repo (Join-Path $repo.TransactionRoot ($tx.transactionId+'.json'))
      Assert-True ($result.FinalState -ceq 'rolledBack') 'Recovery did not roll back.'
    } elseif ($PostArchiveRollback -cne 'retained') {
      $result=Undo-DataSafeTransaction $tx
      Assert-True ($result.FinalState -ceq 'rolledBack') 'Undo did not roll back.'
    }
  }
  if ($RollbackRetained -or $PostArchiveRollback -ceq 'retained') {
    # Real rollback with a Windows sharing violation during qualified cleanup:
    # reads/hashing remain allowed, deletion does not. No journal is fabricated.
    $staged=@($tx.operations | Where-Object {$null -ne $_.stagedPath})[0].stagedPath
    $handle=[IO.File]::Open($staged,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite)
    try { $result=Undo-DataSafeTransaction $tx } finally { $handle.Dispose() }
    Assert-True ($result.FinalState -ceq 'rolledBack' -and @($result.Warnings | Where-Object {$_.Code -ceq 'StagingCleanupFailed'}).Count -eq 1) 'Qualified rollback did not retain staging after sharing violation.'
  } elseif (-not $Pending -and -not $PostArchiveRollback) { $null=Invoke-DataSafeTransaction $tx }
  if ($null -ne $owner.Handle) { Release-DataSafeOperationLock $owner.Handle (ConvertTo-DataSafeExtendedPath $owner.LockPath); $owner.Handle=$null }
  return $tx
}
function Read-Unchanged($f) {
  $before=Get-AppFixtureInventory $f; $catalog=Invoke-AppCatalog $f
  Assert-True ((Get-AppFixtureInventory $f) -ceq $before) 'Catalog changed path/type/content-hash inventory.'
  Assert-True (($catalog | ConvertTo-Json -Depth 30 -Compress) -notlike ('*'+$f.Root.Replace('\','\\')+'*')) 'Catalog leaked an absolute fixture path.'
  return $catalog
}
function New-ReplacementFixture {
    $f=New-Fixture
    $f.Config.destination=[PSCustomObject]@{mode='driveLetter';driveLetter='Q';selectedPath='Q:\';id=[guid]::NewGuid().ToString();backupFormatVersion=1}
    Write-DataSafeJson $f.ConfigPath $f.Config
    [IO.File]::AppendAllText((Join-Path $f.Bin DataSafe.AppIntegration.ps1), @'

function Get-DataSafeReplacementMedia($Root) { [PSCustomObject]@{Label='USB';VolumeUniqueId='fixture-volume'} }
function Get-DataSafeAppVolumeUniqueId($ResolvedPath) { if ($ResolvedPath.EndsWith('source')) {'fixture-source'} else {'fixture-volume'} }
'@)
    return $f
}
try {
  Test-Case 'replacement media accepts a single external USB Fixed disk only' {
    $usb=[PSCustomObject]@{BusType='USB';IsSystem=$false;IsBoot=$false}
    Assert-True (Test-DataSafeReplacementMedia Fixed @($usb)) 'External USB Fixed was rejected'
    Assert-True (Test-DataSafeReplacementMedia Removable @()) 'Removable was rejected'
    Assert-True (!(Test-DataSafeReplacementMedia Fixed @())) 'Missing disk was accepted'
    Assert-True (!(Test-DataSafeReplacementMedia Fixed @($usb,$usb))) 'Ambiguous disk was accepted'
    foreach ($bad in @(
      [PSCustomObject]@{BusType='NVMe';IsSystem=$false;IsBoot=$false}
      [PSCustomObject]@{BusType='USB';IsSystem=$true;IsBoot=$false}
      [PSCustomObject]@{BusType='USB';IsSystem=$false;IsBoot=$true}
    )) {
      Assert-True (!(Test-DataSafeReplacementMedia Fixed @($bad))) "Unsafe disk was accepted: $bad"
    }
  }
  Test-Case 'replacement preview rejects a repository added during planning' {
    $f=New-ReplacementFixture
    [IO.File]::AppendAllText((Join-Path $f.Bin DataSafe.AppIntegration.ps1), @'

$script:originalDigest=(Get-Command Get-DataSafeAppOpaqueId).ScriptBlock
function Get-DataSafeAppOpaqueId($Value) {
  if ($Value.StartsWith('{"roots":')) {
    $null=Initialize-DataSafeRepository (Resolve-DataSafeDestination $null) 'Other PC' ([guid]::NewGuid().ToString())
  }
  & $script:originalDigest $Value
}
'@)
    $null=Invoke-AppCatalog $f InspectReplacement -ExpectedExit 1
    Assert-True (Test-DataSafeDirectory (Join-Path $f.Destination 'DataSafe Backups\Other PC')) 'Fixture did not add a repository'
  }
  Test-Case 'replacement preview reports space remaining after planning' {
    $f=New-ReplacementFixture
    [IO.File]::AppendAllText((Join-Path $f.Bin DataSafe.AppIntegration.ps1), @'

$script:remaining=100GB
function Get-DataSafeFreeBytes($Root) { $script:remaining }
$script:originalDigest=(Get-Command Get-DataSafeAppOpaqueId).ScriptBlock
function Get-DataSafeAppOpaqueId($Value) {
  $script:remaining=1
  & $script:originalDigest $Value
}
'@)
    $review=Invoke-AppCatalog $f InspectReplacement
    Assert-True ($review.freeBytes -eq 1) 'Preview returned stale free space'
  }
  Test-Case 'replacement preview budgets a new repository without creating it' {
    $f=New-ReplacementFixture
    $before=Get-AppFixtureInventory $f
    $review=Invoke-AppCatalog $f InspectReplacement
    Assert-True ($review.segment -ceq 'Catalog PC') 'Wrong computer folder'
    Assert-True ($review.catalog.repositories.Count -eq 0 -and $review.sourceDigest.Length -eq 64) 'Missing preview evidence'
    Assert-True ($review.requiredBytes -gt (5GB + 1MB + 40)) 'Missing reserve or metadata'
    Assert-True ((Get-AppFixtureInventory $f) -ceq $before) 'Preview wrote to disk'
    $repo=New-Repository $f
    $before=Get-AppFixtureInventory $f
    $existing=Invoke-AppCatalog $f InspectReplacement
    Assert-True ($existing.catalog.repositories.Count -eq 1) 'Existing repository missed'
    Assert-True ((Get-AppFixtureInventory $f) -ceq $before) 'Existing backup was changed'
    $f.Config.destination.selectedPath='Q:\nested'
    Write-DataSafeJson $f.ConfigPath $f.Config
    $null=Invoke-AppCatalog $f InspectReplacement -ExpectedExit 1
  }
  Test-Case 'replacement estimate cannot authorize a transaction' {
    $f=New-Fixture
    $current=New-DataSafeSourceManifest @([PSCustomObject]@{id='docs';path=$f.Source;relativeDestination=@('Docs')})
    $estimate=New-DataSafeIncrementalPlan $null $null $current (Get-DataSafeDestinationCapabilities $f.Destination) 0 -EstimateRoot (Join-Path $f.Destination PC)
    Assert-True ($estimate.PeakRequiredBytes -gt 5GB -and !$estimate.PSObject.Properties['Operations'] -and !$estimate.PSObject.Properties['TransactionId']) 'Estimate leaked executable plan or omitted reserve'
  }
  # Break caught: valid qualified post-archive rollback residue strands catalog
  # and app backup, or a permissive fix admits unknown history descendants.
  foreach ($scenario in @('replace','delete','directory-delete','directory-to-file','file-to-directory','retained','rollingBack','missing-stage')) {
    Test-Case "post-archive rollback $scenario preserves authority and future manual app backup" {
      $f=New-Fixture; $repo=New-Repository $f
      $sourcePath=Join-Path $f.Source a.txt
      if ($scenario -cin @('directory-delete','directory-to-file')) {
        [IO.File]::Delete($sourcePath); $null=[IO.Directory]::CreateDirectory((Join-Path $sourcePath nested))
        [IO.File]::WriteAllText((Join-Path $sourcePath 'nested/child.txt'),'old nested bytes')
      }
      $committed=Add-Backup $f $repo
      $pointerPath=Join-Path $repo.MetadataRoot current-manifest.json
      $pointerBefore=[IO.File]::ReadAllText($pointerPath)
      $latestBefore=Get-AppFixtureInventory ([PSCustomObject]@{Root=$repo.LatestRoot})
      $oldManifest=$committed.currentManifest
      if ($scenario -cin @('directory-delete','directory-to-file')) {
        [IO.File]::Delete((Join-Path $sourcePath 'nested/child.txt'))
        [IO.Directory]::Delete((Join-Path $sourcePath nested)); [IO.Directory]::Delete($sourcePath)
        if ($scenario -ceq 'directory-to-file') { [IO.File]::WriteAllText($sourcePath,'new file replacing directory') }
      } elseif ($scenario -ceq 'delete') { [IO.File]::Delete($sourcePath) }
      elseif ($scenario -ceq 'file-to-directory') {
        [IO.File]::Delete($sourcePath); $null=[IO.Directory]::CreateDirectory((Join-Path $sourcePath nested))
        [IO.File]::WriteAllText((Join-Path $sourcePath 'nested/new.txt'),'new nested bytes')
      } else { [IO.File]::WriteAllText($sourcePath,'replacement bytes') }
      $mode=if ($scenario -cin @('retained','rollingBack','missing-stage')) {$scenario} else {'undo'}
      $tx=Add-Backup $f $repo -PostArchiveRollback $mode
      $journal=Read-DataSafeTransaction (Join-Path $repo.TransactionRoot ($tx.transactionId+'.json'))
      Assert-True ($journal.state -ceq 'rolledBack') 'Fixture is not a real terminal rollback.'
      Assert-True ([IO.File]::ReadAllText($pointerPath) -ceq $pointerBefore) 'Rollback changed prior pointer bytes.'
      Assert-True ((Get-AppFixtureInventory ([PSCustomObject]@{Root=$repo.LatestRoot})) -ceq $latestBefore) 'Rollback changed Latest paths, types or file hashes.'
      # Qualified independent tree oracle checks bytes, entry types and metadata.
      Assert-DataSafeTransactionTree $repo $oldManifest -Metadata -TimestampToleranceTicks $journal.timestampToleranceTicks
      $residue=@(Get-DataSafeAppTreeEntries $repo.HistoryRoot)
      Assert-True ($residue.Count -gt 0 -and @($residue | Where-Object {-not (Test-DataSafeDirectory $_)}).Count -eq 0) 'Fixture did not retain ordinary archive directories.'
      $c=Read-Unchanged $f; $r=$c.repositories[0]
      $expected=if ($scenario -ceq 'retained') {'recovery-required'} else {'committed'}
      Assert-True ($c.state -ceq $expected -and $r.capabilities.manualBackup -and $r.capabilities.browse -eq ($scenario -cne 'retained')) "Valid post-archive rollback became $($c.state), expected $expected."
      Assert-True ($r.currentTransactionId -ceq $committed.transactionId -and @($r.locations | Where-Object {$_.transactionId -ceq $tx.transactionId}).Count -eq 0) 'Rolled-back attempt advertised as committed history.'
      if ($r.capabilities.browse) {
        $before=Get-AppFixtureInventory $f
        $resolved=Invoke-AppCatalog $f ResolveLocation $repo.ComputerId $r.locations[0].locationId
        Assert-True ($resolved.path -ceq $repo.LatestRoot -and (Get-AppFixtureInventory $f) -ceq $before) 'Rollback Latest resolution mutated inventory or returned a different path.'
      }
      # The normal copied app worker must recover retained staging if needed and
      # commit the still-selected source changes; no installed state is touched.
      Write-DataSafeJson $f.StatusPath ([PSCustomObject]@{lastBackupAt=$null;lastBackupResult=$null;lastBackupMessage='';destinationStatus='Unknown';recentSnapshots=@()})
      $start=New-Object Diagnostics.ProcessStartInfo
      $start.FileName=(Get-Process -Id $PID).Path; $start.UseShellExecute=$false; $start.CreateNoWindow=$true
      $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
      $start.Arguments='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -ConfigPath "{1}" -StatusPath "{2}" -ManualBetaRun -AppOperationId {3} -AllowNewDestination' -f (Join-Path $f.Bin backup-engine.ps1),$f.ConfigPath,$f.StatusPath,([guid]::NewGuid().ToString('D'))
      $process=[Diagnostics.Process]::Start($start); $stdout=$process.StandardOutput.ReadToEnd(); $stderr=$process.StandardError.ReadToEnd(); $process.WaitForExit()
      Assert-True ($process.ExitCode -eq 0) "Subsequent manual worker failed: $stdout $stderr"
      $status=Read-DataSafeJson $f.StatusPath
      Assert-True ($status.lastBackupResult -ceq 'success') 'Subsequent worker did not report success.'
      $c=Read-Unchanged $f
      Assert-True ($c.state -ceq 'committed' -and $c.repositories[0].capabilities.browse -and $c.repositories[0].capabilities.manualBackup -and $c.repositories[0].currentTransactionId -cne $committed.transactionId) 'Subsequent backup not catalog-authorized.'
      Assert-True (@($c.repositories[0].locations | Where-Object {$_.transactionId -ceq $tx.transactionId}).Count -eq 0) 'Future commit exposed rolled-back history.'
      $pointer=Read-DataSafeCurrentPointer $repo
      Assert-DataSafeTransactionTree $repo (Read-DataSafeManifest (Join-Path $repo.MetadataRoot $pointer.manifestPath)) -Metadata
    }
  }
  Test-Case 'post-archive rollback residue does not authorize unknown files directories types or reparses' {
    $f=New-Fixture; $repo=New-Repository $f; $null=Add-Backup $f $repo
    [IO.File]::WriteAllText((Join-Path $f.Source a.txt),'replacement bytes')
    $tx=Add-Backup $f $repo -PostArchiveRollback undo
    $oldFile=@($tx.operations | Where-Object {$null -ne $_.historyPath -and $_.oldEntry.entryType -ceq 'file'})[0].historyPath
    $ancestor=[IO.Path]::GetDirectoryName($oldFile)
    foreach ($variant in @('unknown-file','unowned-directory','old-file-directory','ancestor-file','reparse')) {
      $target=if ($variant -ceq 'old-file-directory') {$oldFile} elseif ($variant -cin @('ancestor-file','reparse')) {$ancestor} else {Join-Path $ancestor $variant}
      if ($variant -cin @('ancestor-file','reparse')) { [IO.Directory]::Delete($ancestor) }
      if ($variant -cin @('unknown-file','ancestor-file')) { [IO.File]::WriteAllText($target,'unowned') }
      elseif ($variant -ceq 'reparse') { $null=New-Item -ItemType Junction -Path $target -Target $f.Source }
      else { $null=[IO.Directory]::CreateDirectory($target) }
      try {
        $c=Read-Unchanged $f
        Assert-True ($c.state -ceq 'invalid' -and -not $c.repositories[0].capabilities.browse -and -not $c.repositories[0].capabilities.manualBackup) "Rollback accepted $variant."
      } finally {
        if ($variant -cin @('unknown-file','ancestor-file')) { [IO.File]::Delete($target) } else { [IO.Directory]::Delete($target) }
        if ($variant -cin @('ancestor-file','reparse')) { $null=[IO.Directory]::CreateDirectory($ancestor) }
      }
    }
    $c=Read-Unchanged $f; Assert-True ($c.state -ceq 'committed') 'Restored known residue is not valid.'
  }
  Test-Case 'missing identity is read-only and never generated, even on an empty destination' {
    $f=New-Fixture; $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'identity-missing' -and $null -eq $c.currentComputerId) 'Missing identity was not explicit.'
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $f.Root incremental-computer-id.json))) 'Identity generated by discovery.'
  }
  Test-Case 'catalog shows the actual folder when PC names collide' {
    $f=New-Fixture
    $null=New-Repository $f -Foreign
    $repo=New-Repository $f
    $record=(Read-Unchanged $f).repositories | Where-Object ownedByCurrentComputer
    Assert-True ($record.folderName -ceq [IO.Path]::GetFileName($repo.Root) -and $record.folderName -cne $record.computerName) 'Wrong PC folder.'
  }
  Test-Case 'committed authoritative manifest uses backup-created time, opaque locations and no fabricated commit clock' {
    $f=New-Fixture; $repo=New-Repository $f; $tx=Add-Backup $f $repo; $c=Read-Unchanged $f; $r=$c.repositories[0]
    Assert-True ($c.state -ceq 'committed' -and $r.currentTransactionId -ceq $tx.transactionId) 'Lost authoritative commit identity.'
    $expectedOffset=[TimeZoneInfo]::Local.GetUtcOffset([DateTimeOffset]::Parse($tx.currentManifest.createdUtc))
    Assert-True ($r.createdOffsetMinutes -eq $expectedOffset.TotalMinutes) 'Wrong Windows offset at backup creation.'
    Assert-True ($null -eq $r.committedAt -and $null -eq $c.latestCommittedAt -and $r.backupCreatedAt -ceq $tx.currentManifest.createdUtc) 'Invented/mislabelled timestamp.'
    Assert-True ($r.capabilities.browse -and $r.capabilities.manualBackup -and -not $r.capabilities.legacyRestore -and -not $r.capabilities.manualVerify -and -not $r.capabilities.automaticRetention) 'Unsafe v2 capabilities.'
    $location=$r.locations[0]; Assert-True (-not $location.partial -and $location.kind -ceq 'latest') 'Latest incorrectly partial.'
    $resolved=Invoke-AppCatalog $f ResolveLocation $repo.ComputerId $location.locationId
    Assert-True ($resolved.path -ceq $repo.LatestRoot) 'Wrong private resolved path.'
    $null=Invoke-AppCatalog $f ResolveLocation $repo.ComputerId '..\..\Windows' 1
    $latestFile=Join-Path $repo.LatestRoot 'Docs/a.txt'
    [IO.File]::Delete($latestFile); $null=[IO.Directory]::CreateDirectory($latestFile)
    $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'invalid' -and -not $c.repositories[0].capabilities.manualBackup) 'Committed Latest type substitution was accepted.'
  }
  Test-Case 'same-name foreign PC and legacy layout coexist without adoption' {
    $f=New-Fixture; $repo=New-Repository $f; $null=Add-Backup $f $repo
    $other=New-Repository $f 'Catalog PC' ([guid]::NewGuid().ToString('D')) -Foreign; $null=Add-Backup $f $other
    $null=[IO.Directory]::CreateDirectory((Join-Path $f.Destination 'Legacy/snapshots/old')); [IO.File]::WriteAllText((Join-Path $f.Destination 'Legacy/snapshots/old/file.txt'),'legacy bytes')
    $c=Read-Unchanged $f; Assert-True ($c.repositories.Count -eq 2) 'Same-name repository lost.'
    $foreign=@($c.repositories | Where-Object { -not $_.ownedByCurrentComputer })
    Assert-True ($foreign.Count -eq 1 -and $foreign[0].capabilities.browse -and -not $foreign[0].capabilities.manualBackup) 'Foreign ownership authorized mutation.'
  }
  Test-Case 'missing local identity still permits foreign browsing without adoption' {
    $f=New-Fixture; $repo=New-Repository $f -Foreign; $null=Add-Backup $f $repo; $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'identity-missing' -and $null -eq $c.currentComputerId -and $c.repositories[0].capabilities.browse -and -not $c.repositories[0].capabilities.manualBackup) 'Missing identity wrongly adopted or blocked safe browsing.'
  }
  Test-Case 'duplicate repository UUID denies mutation and resolution' {
    $f=New-Fixture; $repo=New-Repository $f
    $other=Initialize-DataSafeRepository $f.Destination 'Other PC' ([guid]::NewGuid().ToString('D'))
    Write-DataSafeJson (Join-Path $other.MetadataRoot repository.json) ([PSCustomObject]@{formatVersion=2;computerId=$repo.ComputerId;computerName='Other PC'})
    $c=Read-Unchanged $f; Assert-True ($c.state -ceq 'invalid' -and @($c.repositories | Where-Object { $_.capabilities.manualBackup }).Count -eq 0) 'Duplicate identity allowed mutation.'
  }
  Test-Case 'truly empty initialized repository differs from absent pointer with populated data' {
    $f=New-Fixture; $repo=New-Repository $f; $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'empty' -and $c.repositories[0].capabilities.manualBackup) 'Empty repository not enrollable.'
    $null=Add-Backup $f $repo; [IO.File]::Delete((Join-Path $repo.MetadataRoot current-manifest.json)); $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'invalid' -and -not $c.repositories[0].capabilities.manualBackup) 'Populated pointer-less repository reported empty.'
  }
  foreach ($target in @('pointer','manifest')) {
    Test-Case "corrupt $target is invalid and read-only" {
      $f=New-Fixture; $repo=New-Repository $f; $null=Add-Backup $f $repo
      $pointer=Read-DataSafeCurrentPointer $repo
      $path=if ($target -eq 'pointer') { Join-Path $repo.MetadataRoot current-manifest.json } else { Join-Path $repo.MetadataRoot $pointer.manifestPath }
      [IO.File]::WriteAllText($path,'{broken'); $c=Read-Unchanged $f
      Assert-True ($c.state -ceq 'invalid' -and -not $c.repositories[0].capabilities.browse) 'Corrupt authority exposed browse.'
    }
  }
  Test-Case 'valid single pending journal is read-only recovery-required and permits owned manual recovery' {
    $f=New-Fixture; $repo=New-Repository $f; $null=Add-Backup $f $repo
    [IO.File]::WriteAllText((Join-Path $f.Source a.txt),'changed'); $null=Add-Backup $f $repo -Pending
    $c=Read-Unchanged $f; Assert-True ($c.state -ceq 'recovery-required' -and $c.repositories[0].capabilities.manualBackup -and -not $c.repositories[0].capabilities.browse) 'Pending state fabricated complete backup or prevented explicit recovery.'
  }
  foreach ($transition in @('file-to-directory','directory-to-file')) {
    foreach ($pendingState in @('prepared','rolledBack-retained')) {
      Test-Case "pending type replacement $transition $pendingState preserves owned recovery" {
        $f=New-Fixture; $repo=New-Repository $f
        $sourcePath=Join-Path $f.Source a.txt
        if ($transition -ceq 'directory-to-file') {
          [IO.File]::Delete($sourcePath); $null=[IO.Directory]::CreateDirectory((Join-Path $sourcePath nested))
          [IO.File]::WriteAllText((Join-Path $sourcePath 'nested/child.txt'),'old nested content')
        }
        $committed=Add-Backup $f $repo
        if ($transition -ceq 'file-to-directory') {
          [IO.File]::Delete($sourcePath); $null=[IO.Directory]::CreateDirectory((Join-Path $sourcePath nested))
          [IO.File]::WriteAllText((Join-Path $sourcePath 'nested/child.txt'),'new nested content')
        } else {
          # The exact fixture-owned files/directories are removed bottom-up.
          [IO.File]::Delete((Join-Path $sourcePath 'nested/child.txt'))
          [IO.Directory]::Delete((Join-Path $sourcePath nested)); [IO.Directory]::Delete($sourcePath)
          [IO.File]::WriteAllText($sourcePath,'new replacement file')
        }
        $tx=Add-Backup $f $repo -Pending -RollbackRetained:($pendingState -ceq 'rolledBack-retained')
        $journal=Read-DataSafeTransaction (Join-Path $repo.TransactionRoot ($tx.transactionId+'.json'))
        $expectedState=if ($pendingState -ceq 'prepared') {'prepared'} else {'rolledBack'}
        Assert-True ($journal.state -ceq $expectedState) 'Fixture did not reach qualified pending state.'
        $latestPath=Join-Path $repo.LatestRoot 'Docs/a.txt'
        Assert-True ((Test-DataSafeDirectory $latestPath) -eq ($transition -ceq 'directory-to-file')) 'Fixture no longer has the old committed object type.'
        $c=Read-Unchanged $f; $r=$c.repositories[0]
        Assert-True ($c.state -ceq 'recovery-required' -and $r.state -ceq 'recovery-required' -and $r.capabilities.manualBackup -and -not $r.capabilities.browse) "Valid $transition $pendingState blocked owned recovery: $($c.state)"
        Assert-True ($r.currentTransactionId -ceq $committed.transactionId) 'Pending projection replaced committed authority.'
        [IO.File]::WriteAllText((Join-Path $repo.LatestRoot unowned.txt),'unknown')
        $c=Read-Unchanged $f
        Assert-True ($c.state -ceq 'invalid' -and -not $c.repositories[0].capabilities.manualBackup) 'Pending allowed-type union admitted an unknown path.'
      }
    }
  }
  foreach ($name in @('.transaction-0123456789abcdef0123456789abcdef.tmp','.datasafe-0123456789abcdef0123456789abcdef.tmp')) {
    Test-Case "exact abandoned writer temporary $name warns without becoming authority" {
      $f=New-Fixture; $repo=New-Repository $f; $tx=Add-Backup $f $repo
      [IO.File]::WriteAllText((Join-Path $repo.TransactionRoot $name),'{partial'); $c=Read-Unchanged $f
      Assert-True ($c.state -ceq 'committed' -and $c.repositories[0].currentTransactionId -ceq $tx.transactionId -and @($c.warnings | Where-Object { $_.Code -ceq 'UnpublishedJournalTemporary' }).Count -eq 1) "Atomic temporary not distinguished: $(ConvertTo-Json $c -Depth 12 -Compress)"
    }
  }
  foreach ($name in @('unknown.json','.transaction-0123456789ABCDEF0123456789ABCDEF.tmp','.transaction-bad.tmp')) {
    Test-Case "malformed transaction name $name is invalid" {
      $f=New-Fixture; $repo=New-Repository $f; [IO.File]::WriteAllText((Join-Path $repo.TransactionRoot $name),'{}'); $c=Read-Unchanged $f
      Assert-True ($c.state -ceq 'invalid' -and -not $c.repositories[0].capabilities.manualBackup) 'Unknown journal treated as empty.'
    }
  }
  Test-Case 'clean scan does not authorize damaged older journals or missing and extra history entries' {
    $f=New-Fixture; $repo=New-Repository $f; $first=Add-Backup $f $repo
    [IO.File]::WriteAllText((Join-Path $f.Source a.txt),'replacement contents')
    $second=Add-Backup $f $repo
    $path=Join-Path $repo.TransactionRoot ($first.transactionId+'.json')
    $stamp=[IO.File]::GetLastWriteTimeUtc($path)
    $bytes=[IO.File]::ReadAllBytes($path)
    $json=[IO.File]::ReadAllText($path)
    Assert-True ((Read-Unchanged $f).state -ceq 'committed') 'Invalid history fixture.'
    [IO.File]::WriteAllText($path,($json -replace '^\s*\{','{"state":"committed",'))
    Assert-True ((Read-Unchanged $f).state -ceq 'invalid') 'Duplicate old journal key accepted.'
    [IO.File]::WriteAllBytes($path,$bytes)
    [IO.File]::SetLastWriteTimeUtc($path,$stamp)
    Assert-True ((Read-Unchanged $f).state -ceq 'committed') 'Restored journal invalid before UTF-8 damage.'
    $damaged=$bytes.Clone()
    $damaged[[Array]::IndexOf($bytes,[byte]34)+1]=255
    [IO.File]::WriteAllBytes($path,$damaged)
    [IO.File]::SetLastWriteTimeUtc($path,$stamp)
    Assert-True ((Read-Unchanged $f).state -ceq 'invalid') 'Same-size and timestamp invalid UTF-8 accepted.'
    $journal=ConvertFrom-DataSafeTransactionJson $json
    $ops=$journal.operations
    Assert-True ($ops.Count -gt 0) 'Expected a committed operation.'
    $journal.operations=@()
    [IO.File]::WriteAllText($path,(ConvertTo-Json $journal -Depth 32))
    Assert-True ((Read-Unchanged $f).state -ceq 'invalid') 'Missing historical operation accepted.'
    $journal.operations=$ops+@($ops[0])
    [IO.File]::WriteAllText($path,(ConvertTo-Json $journal -Depth 32))
    Assert-True ((Read-Unchanged $f).state -ceq 'invalid') 'Extra historical operation accepted.'
    [IO.File]::WriteAllBytes($path,$bytes)
    Assert-True ((Read-Unchanged $f).state -ceq 'committed') 'Restored history still invalid.'
    $archive=($second.operations | Where-Object relativePath -ceq 'a.txt').historyPath
    $original=[IO.File]::ReadAllBytes($archive)
    [IO.File]::WriteAllBytes($archive+'.extra',$original)
    Assert-True ((Read-Unchanged $f).state -ceq 'invalid') 'Extra archived file accepted.'
  }
  Test-Case 'unknown repository and history objects require attention' {
    $f=New-Fixture; $repo=New-Repository $f; $null=Add-Backup $f $repo
    [IO.File]::WriteAllText((Join-Path $repo.HistoryRoot surprise.txt),'unknown'); $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'invalid') 'Unknown history silently ignored.'
    [IO.File]::WriteAllText((Join-Path $f.Destination 'DataSafe Backups/unknown.txt'),'unknown'); $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'invalid' -and @($c.repositories | Where-Object { $_.capabilities.manualBackup }).Count -eq 0) 'Unknown repository entry permits mutation.'
  }
  Test-Case 'legacy history label shows local time and identifies the actual UTC folder' {
    $tx=[pscustomobject]@{previousBackupTimestamp='2026-12-18T15:52:45.1205138Z';displayHistoryFolder='Backup from 2026-12-18 15-52-45 (2)'}
    $local=[datetimeoffset]::Parse('2026-12-18T15:52:45Z').ToLocalTime()
    $expected=$local.ToString('yyyy-MM-dd HH-mm-ss "UTC"zzz',[Globalization.CultureInfo]::InvariantCulture).Replace(':','')
    $label=Get-DataSafeHistoryLabel $tx
    Assert-True ($label.Contains($expected) -and $label.Contains($tx.displayHistoryFolder)) 'Missing local time or original folder.'
  }
  Test-Case 'changed and deleted history groups are partial and bound to validated journals' {
    $f=New-Fixture; $repo=New-Repository $f; $null=Add-Backup $f $repo
    [IO.File]::WriteAllText((Join-Path $f.Source a.txt),'changed'); [IO.File]::Delete((Join-Path $f.Source b.txt)); $tx=Add-Backup $f $repo
    $c=Read-Unchanged $f; $history=@($c.repositories[0].locations | Where-Object { $_.partial })
    Assert-True ($history.Count -eq 2 -and @($history.kind | Sort-Object) -join ',' -ceq 'deleted,previous') 'Missing partial history groups.'
    Assert-True ($history[0].label.StartsWith($tx.displayHistoryFolder+' - ')) 'New folder label differs from its path.'
    foreach ($location in $history) { $r=Invoke-AppCatalog $f ResolveLocation $repo.ComputerId $location.locationId; Assert-True ($r.path.StartsWith($repo.HistoryRoot+'\') -and $location.transactionId -ceq $tx.transactionId) 'History escaped validated repository.' }
    $archived=@($tx.operations | Where-Object {$null -ne $_.historyPath -and $_.oldEntry.entryType -ceq 'file'})[0].historyPath
    [IO.File]::Delete($archived); $null=[IO.Directory]::CreateDirectory($archived); $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'invalid') 'History file replaced with directory retained browse authority.'
  }
  Test-Case 'ResolveLocation rejects fresh volume mismatch and substituted reparse boundary' {
    $f=New-Fixture; $repo=New-Repository $f; $null=Add-Backup $f $repo; $c=Read-Unchanged $f; $id=$c.repositories[0].locations[0].locationId
    [IO.File]::WriteAllText((Join-Path $f.Root volume.txt),'replacement'); $null=Invoke-AppCatalog $f ResolveLocation $repo.ComputerId $id 1
    $c=Read-Unchanged $f; Assert-True ($c.state -ceq 'invalid' -and -not $c.volumeMatch) 'Reused drive accepted.'
    [IO.File]::WriteAllText((Join-Path $f.Root volume.txt),'fixture-volume')
    $saved=Join-Path $repo.Root saved-latest; [IO.Directory]::Move($repo.LatestRoot,$saved)
    $null=New-Item -ItemType Junction -Path $repo.LatestRoot -Target $f.Source
    try { $null=Invoke-AppCatalog $f ResolveLocation $repo.ComputerId $id 1; $c=Read-Unchanged $f; Assert-True ($c.state -ceq 'invalid') 'Reparse accepted.' }
    finally { [IO.Directory]::Delete($repo.LatestRoot); [IO.Directory]::Move($saved,$repo.LatestRoot) }
  }
  Test-Case 'InspectVolume needs no enrollment and disconnected inspection does not initialize' {
    $f=New-Fixture; $f.Config.destination.PSObject.Properties.Remove('backupFormatVersion'); Write-DataSafeJson $f.ConfigPath $f.Config
    $before=Get-AppFixtureInventory $f; $v=Invoke-AppCatalog $f InspectVolume
    Assert-True ($v.connected -and $v.volumeUniqueId -ceq 'fixture-volume' -and (Get-AppFixtureInventory $f) -ceq $before) 'InspectVolume mutated or required enrollment.'
    [IO.Directory]::Delete($f.Destination); $c=Read-Unchanged $f
    Assert-True ($c.connection -ceq 'disconnected' -and $c.state -ceq 'disconnected') 'Unavailable drive misreported.'
  }
  Test-Case 'corrupt local identity is invalid rather than missing or adopted' {
    $f=New-Fixture; [IO.File]::WriteAllText((Join-Path $f.Root incremental-computer-id.json),'{broken'); $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'invalid' -and $null -eq $c.currentComputerId) 'Corrupt identity treated as enrollable missing identity.'
  }
  Test-Case 'missing authoritative manifest is invalid rather than empty' {
    $f=New-Fixture; $repo=New-Repository $f; $null=Add-Backup $f $repo; $pointer=Read-DataSafeCurrentPointer $repo
    [IO.File]::Delete((Join-Path $repo.MetadataRoot $pointer.manifestPath)); $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'invalid') 'Missing authoritative manifest reported empty.'
  }
  Test-Case 'multiple valid pending journals are ambiguous and cannot authorize recovery' {
    $f=New-Fixture; $repo=New-Repository $f; $null=Add-Backup $f $repo -Pending; $null=Add-Backup $f $repo -Pending
    $c=Read-Unchanged $f; Assert-True ($c.state -ceq 'invalid' -and -not $c.repositories[0].capabilities.manualBackup) 'Multiple pending transactions authorized mutation.'
  }
  Test-Case 'exact writer temporary directory is unknown not an unpublished ordinary file' {
    $f=New-Fixture; $repo=New-Repository $f
    $null=[IO.Directory]::CreateDirectory((Join-Path $repo.TransactionRoot '.datasafe-0123456789abcdef0123456789abcdef.tmp'))
    $c=Read-Unchanged $f; Assert-True ($c.state -ceq 'invalid') 'Temporary directory accepted as writer evidence.'
  }
  Test-Case 'unknown latest-tree and metadata objects deny browse and mutation' {
    $f=New-Fixture; $repo=New-Repository $f; $null=Add-Backup $f $repo
    [IO.File]::WriteAllText((Join-Path $repo.LatestRoot surprise.txt),'unknown'); $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'invalid' -and -not $c.repositories[0].capabilities.browse) 'Unknown latest object accepted.'
    [IO.File]::WriteAllText((Join-Path $repo.MetadataRoot surprise.txt),'unknown'); $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'invalid') 'Unknown metadata object accepted.'
  }
  Test-Case 'unbound internal-root catalog is diagnostic only and cannot resolve an app location' {
    $f=New-Fixture; $repo=New-Repository $f
    $f.Config.destination.PSObject.Properties.Remove('backupFormatVersion')
    $f.Config.destination.PSObject.Properties.Remove('volumeUniqueId')
    $f.Config | Add-Member incrementalFormatVersion 2
    Write-DataSafeJson $f.ConfigPath $f.Config
    $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'empty' -and $c.volumeMatch -eq $false -and -not $c.repositories[0].capabilities.manualBackup) 'Unbound internal config authorized app mutation.'
    Assert-True (@($c.warnings | Where-Object {$_.Code -ceq 'UnboundVolume'}).Count -eq 1) 'Missing diagnostic binding warning.'
    $null=Add-Backup $f $repo; $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'committed' -and -not $c.repositories[0].capabilities.browse) 'Unbound internal config authorized app browsing.'
    $null=Invoke-AppCatalog $f ResolveLocation $repo.ComputerId $c.repositories[0].locations[0].locationId 1
  }
  Test-Case 'unknown journal rejection retains preceding exact temporary warning evidence' {
    $f=New-Fixture; $repo=New-Repository $f
    $temporary=Join-Path $repo.TransactionRoot '.transaction-0123456789abcdef0123456789abcdef.tmp'
    [IO.File]::WriteAllText($temporary,'{partial'); [IO.File]::WriteAllText((Join-Path $repo.TransactionRoot z-unknown.txt),'unknown')
    $caught=$null
    try { $null=Get-DataSafePendingTransactionEvidence $repo } catch { $caught=$_ }
    Assert-True ($null -ne $caught -and $caught.Exception.Message -match 'unknown transaction entry') 'Unknown entry was not rejected.'
    $warnings=$caught.Exception.Data['DataSafePendingWarnings']
    Assert-True ($null -ne $warnings -and @($warnings).Count -eq 1 -and $warnings[0].Code -ceq 'UnpublishedJournalTemporary' -and $warnings[0].Message.Contains($temporary)) 'Rejected discovery lost preceding qualified temporary warning.'
    $c=Read-Unchanged $f
    Assert-True ($c.state -ceq 'invalid' -and @($c.warnings | Where-Object {$_.Code -ceq 'UnpublishedJournalTemporary'}).Count -eq 1) 'Invalid catalog dropped retained temporary evidence.'
    # Exercise the actual worker's failure path too, not merely the shared
    # helper's exception payload. All writes remain inside this owned fixture.
    Write-DataSafeJson $f.StatusPath ([PSCustomObject]@{lastBackupAt=$null;lastBackupResult=$null;lastBackupMessage='';destinationStatus='Unknown';recentSnapshots=@()})
    $start=New-Object Diagnostics.ProcessStartInfo
    $start.FileName=(Get-Process -Id $PID).Path; $start.UseShellExecute=$false; $start.CreateNoWindow=$true
    $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
    $start.Arguments='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -ConfigPath "{1}" -StatusPath "{2}" -ManualBetaRun -AppOperationId {3} -AllowNewDestination' -f (Join-Path $f.Bin backup-engine.ps1),$f.ConfigPath,$f.StatusPath,([guid]::NewGuid().ToString('D'))
    $process=[Diagnostics.Process]::Start($start); $stdout=$process.StandardOutput.ReadToEnd(); $stderr=$process.StandardError.ReadToEnd(); $process.WaitForExit()
    Assert-True ($process.ExitCode -eq 1) "Worker failed to block unknown journal: $stdout $stderr"
    $status=Read-DataSafeJson $f.StatusPath
    Assert-True (@($status.warnings | Where-Object {$_.Code -ceq 'UnpublishedJournalTemporary' -and $_.Message.Contains($temporary)}).Count -eq 1) 'Actual worker dropped temporary warning on failed discovery.'
  }
} finally {
  foreach ($owner in @($script:DataSafeTransactionOwners.Values)) { if ($null -ne $owner.Handle) { Release-DataSafeOperationLock $owner.Handle (ConvertTo-DataSafeExtendedPath $owner.LockPath); $owner.Handle=$null } }
  foreach ($f in $fixtures) { Remove-AppFixture $f }
}
foreach ($failure in $failures) { Write-Host "FAIL: $failure" }
Write-Host "$passes passed; $($failures.Count) failed; 0 skipped."
if ($failures.Count) { exit 1 }
