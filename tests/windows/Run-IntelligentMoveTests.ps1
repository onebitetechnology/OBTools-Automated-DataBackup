param([string]$WindowsRoot=(Join-Path $PSScriptRoot '../../windows'),[string]$CasePattern='.',[string]$LegacyInventory)
$ErrorActionPreference='Stop'
. (Join-Path $WindowsRoot 'DataSafe.Transaction.ps1')
. (Join-Path $PSScriptRoot 'AppIntegrationTestHelpers.ps1')

function Assert-Move($Condition,$Reason='Expected a unique move') { if (-not $Condition) { throw $Reason } }

if ('Worker' -match $CasePattern) {
  & (Get-Process -Id $PID).Path -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot Run-IncrementalEngineIntegrationTests.ps1) -WindowsRoot $WindowsRoot -CasePattern '^move qualification'
  if ($LASTEXITCODE -ne 0) { throw 'Move worker qualification failed' }
}

# Explicitly supplied local, trusted build inventory only. Run the old writer
# against a current committed journal, never against a real backup.
function Test-LegacyWriter($Reader) {
  $f=New-AppFixture $Reader.folder
  try {
    . (Join-Path $WindowsRoot 'DataSafe.AppIntegration.ps1')
    function Get-DataSafeAppVolumeUniqueId($ResolvedPath) { 'fixture-volume' }
    $id=Get-DataSafeComputerId (Join-Path $f.Root incremental-computer-id.json)
    $repo=Initialize-DataSafeRepository $f.Destination $f.Config.computerName $id
    $cap=Get-DataSafeFilesystemCapabilities NTFS
    $cap | Add-Member TotalBytes ([long]20GB)
    $jobs=$f.Config.jobs
    $manifest=New-DataSafeSourceManifest $jobs
    $plan=New-DataSafeIncrementalPlan $repo $null $manifest $cap 100GB -SourceEvidence @(Get-DataSafeSourceEvidence $jobs)
    $tx=New-DataSafeTransaction $repo $plan
    $null=Stage-DataSafeTransaction $tx
    $null=Invoke-DataSafeTransaction $tx
    Assert-Move ($tx.formatVersion -eq 4) 'Expected v4 authority'
    $scripts=@{'DataSafe.Transaction.ps1'=$Reader.transaction;'backup-engine.ps1'=$Reader.worker;'DataSafe.AppIntegration.ps1'=$Reader.catalog}
    foreach ($name in $scripts.Keys) {
      # Fixture creation appends the volume shim to the catalog copy.
      $path=if ($name -eq 'DataSafe.AppIntegration.ps1') { Join-Path $Reader.folder $name } else { Join-Path $f.Bin $name }
      Assert-Move ((Get-FileHash -LiteralPath $path).Hash -eq $scripts[$name]) "Reader mismatch: $name"
    }
    $f.Config.destination.PSObject.Properties.Remove('backupFormatVersion')
    $f.Config | Add-Member incrementalFormatVersion 2
    Write-DataSafeJson $f.ConfigPath $f.Config
    Write-DataSafeJson $f.StatusPath ([PSCustomObject]@{lastBackupAt=$null;lastBackupResult=$null;lastBackupMessage='';destinationStatus='Unknown';recentSnapshots=@()})
    $drive=[PSCustomObject]@{Root=$f.Destination}
    $before=Get-AppFixtureInventory $drive
    $result=& (Get-Process -Id $PID).Path -NoProfile -ExecutionPolicy Bypass -File (Join-Path $f.Bin backup-engine.ps1) -ConfigPath $f.ConfigPath -StatusPath $f.StatusPath -AllowNewDestination
    $code=$LASTEXITCODE
    $message=(Read-DataSafeJson $f.StatusPath).lastBackupMessage
    Assert-Move ((Get-AppFixtureInventory $drive) -ceq $before) 'Older worker changed repository'
    Assert-Move ($code -eq 1 -and $message -match 'transaction schema') "Expected older worker refusal: $code $message $result"
    Write-Host "PASS refused $($Reader.transaction) $($Reader.worker) $($Reader.catalog)"
  } finally { Remove-AppFixture $f }
}
if ($CasePattern -eq 'Legacy' -and !$LegacyInventory) { throw 'Legacy qualification requires -LegacyInventory' }
if ($LegacyInventory) {
  $readers=@(Get-Content -Raw -LiteralPath $LegacyInventory | ConvertFrom-Json | ForEach-Object { $_ } | Sort-Object transaction,worker,catalog -Unique)
  Assert-Move ($readers.Count -gt 0) 'Empty reader inventory'
  foreach ($reader in $readers) { Test-LegacyWriter $reader }
}

if ('Matches' -match $CasePattern) {
  $f=New-AppFixture $WindowsRoot
  try {
    . (Join-Path $f.Bin 'DataSafe.AppIntegration.ps1')
    $jobs=$f.Config.jobs
    $old=New-DataSafeSourceManifest $jobs
    $prior=@(Get-DataSafeSourceEvidence $jobs)
    Assert-Move ($prior.Count -eq 1 -and $prior[0].sourceId -ceq 'docs' -and $prior[0].root -ceq $f.Source -and $prior[0].volumeId -ceq 'fixture-volume') 'Wrong source binding'
    $a=Join-Path $f.Source a.txt
    $target=Join-Path $f.Source sub/b.txt
    $null=[IO.Directory]::CreateDirectory((Join-Path $f.Source sub))
    [IO.File]::Copy($a,$target)
    $copy=New-DataSafeSourceManifest $jobs
    [IO.File]::Delete($a)
    $new=New-DataSafeSourceManifest $jobs
    $now=@(Get-DataSafeSourceEvidence $jobs)
    $pairs=@(Get-DataSafeMovePairs $old $new $prior $now)
    Assert-Move ($pairs.Count -eq 1 -and $pairs[0].from -ceq 'a.txt' -and $pairs[0].to -ceq 'sub/b.txt')
    Assert-Move ($pairs[0].sourceId -ceq 'docs' -and $pairs[0].length -eq 10 -and $pairs[0].sha256 -ceq (Get-DataSafeSha256 $target)) 'Wrong fingerprint'
    Assert-Move (@(Get-DataSafeMovePairs $old $copy $prior $now).Count -eq 0) 'Surviving original'
    Assert-Move (@(Get-DataSafeMovePairs $old $new @() $now).Count -eq 0) 'Missing prior'
    Assert-Move (@(Get-DataSafeMovePairs $old $new $prior @()).Count -eq 0) 'Missing current'
    $jobs[0].id='other'
    Assert-Move (@(Get-DataSafeMovePairs $old (New-DataSafeSourceManifest $jobs) $prior (Get-DataSafeSourceEvidence $jobs)).Count -eq 0) 'Different job'
    $jobs[0].id='docs'
    $jobs[0].path=Join-Path $f.Root renamed
    [IO.Directory]::Move($f.Source,$jobs[0].path)
    Assert-Move (@(Get-DataSafeMovePairs $old (New-DataSafeSourceManifest $jobs) $prior (Get-DataSafeSourceEvidence $jobs)).Count -eq 0) 'Different root'
    [IO.Directory]::Move($jobs[0].path,$f.Source)
    $jobs[0].path=$f.Source
    Assert-Move (@(Get-DataSafeMovePairs $old $new $prior ($now+$now)).Count -eq 0) 'Duplicate binding'
    foreach ($field in 'root','sourceId','volumeId') {
      $other=$now[0].PSObject.Copy()
      $other.$field+='2'
      Assert-Move (@(Get-DataSafeMovePairs $old $new $prior $other).Count -eq 0) "Changed $field"
    }
    $twin=Join-Path $f.Source twin.txt
    [IO.File]::Copy($target,$twin)
    $twins=New-DataSafeSourceManifest $jobs
    Assert-Move (@(Get-DataSafeMovePairs $old $twins $prior $now).Count -eq 0) 'Current twins'
    Assert-Move (@(Get-DataSafeMovePairs $twins $old $now $prior).Count -eq 0) 'Previous twins'
    [IO.File]::Move($target,$a)
    $keptTwin=New-DataSafeSourceManifest $jobs
    Assert-Move (@(Get-DataSafeMovePairs $keptTwin $twins $prior $now).Count -eq 0) 'Unchanged twin'
    [IO.File]::Delete($twin)
    [IO.File]::Move($a,(Join-Path $f.Source A.txt))
    Assert-Move (@(Get-DataSafeMovePairs $old (New-DataSafeSourceManifest $jobs) $prior $now).Count -eq 0) 'Case alias'
    [IO.File]::Move($a,$target)
    [IO.File]::Move((Join-Path $f.Source b.txt),(Join-Path $f.Source aa.txt))
    $two=New-DataSafeSourceManifest $jobs
    [array]::Reverse($two.entries)
    [array]::Reverse($old.entries)
    $pairs=@(Get-DataSafeMovePairs $old $two $prior $now)
    Assert-Move (($pairs.from -join ',') -ceq 'a.txt,b.txt' -and ($pairs.to -join ',') -ceq 'sub/b.txt,aa.txt') 'Unstable order'
    [IO.File]::WriteAllText($target,'modified-a')
    Assert-Move (@(Get-DataSafeMovePairs $old (New-DataSafeSourceManifest $jobs) $prior $now).Count -eq 1) 'Edited file'
    [IO.File]::Move((Join-Path $f.Source aa.txt),(Join-Path $f.Source b.txt))
    Assert-Move (@(Get-DataSafeMovePairs $old (New-DataSafeSourceManifest $jobs) $prior $now).Count -eq 0) 'Only edit'
    [IO.File]::WriteAllText($target,'original-a')
    $missing=[PSCustomObject]@{id='missing';name='Offline';path=(Join-Path $f.Root missing)}
    $failed=New-DataSafeSourceManifest ($jobs+@($missing))
    Assert-Move (@(Get-DataSafeMovePairs $old (New-DataSafeSourceManifest $jobs) $prior $now).Count -eq 1) 'Missing control pair'
    Assert-Move ($failed.sourceErrors.Count -eq 1 -and @(Get-DataSafeMovePairs $old $failed $prior $now).Count -eq 0) 'Scan error'
    $jobs[0].path=$f.Source
    [IO.File]::Delete((Join-Path $f.Root volume.txt))
    Assert-Move (@(Get-DataSafeSourceEvidence $jobs).Count -eq 0) 'Guessed volume'
    Write-Host 'PASS Matches'
  } finally { Remove-AppFixture $f }
}

function Assert-MoveRejected([scriptblock]$Action,$Reason,$Pattern='.') {
  try { $null=& $Action } catch {
    if ($_.Exception -is [Management.Automation.CommandNotFoundException] -or $_.Exception.Message -notmatch $Pattern) { throw }
    return
  }
  throw "Accepted $Reason"
}

if ('Plan' -match $CasePattern) {
  $f=New-AppFixture $WindowsRoot
  try {
    . (Join-Path $f.Bin 'DataSafe.AppIntegration.ps1')
    $repo=Initialize-DataSafeRepository $f.Destination 'Move PC' ([guid]::NewGuid().ToString('D'))
    $jobs=$f.Config.jobs
    $cap=Get-DataSafeFilesystemCapabilities NTFS
    $cap | Add-Member TotalBytes ([long]20GB)
    $old=New-DataSafeSourceManifest $jobs
    $ev=@(Get-DataSafeSourceEvidence $jobs)
    $base=New-DataSafeIncrementalPlan $repo $null $old $cap 100GB -SourceEvidence $ev
    Assert-Move (!$base.BlockingErrors.Count) ($base.BlockingErrors -join ';')
    $first=New-DataSafeTransaction $repo $base
    $null=Stage-DataSafeTransaction $first
    [IO.File]::WriteAllText((Join-Path $f.Root volume.txt),'different-volume')
    Assert-MoveRejected { Invoke-DataSafeTransaction $first } 'source volume change after staging' 'volume changed'
    [IO.File]::WriteAllText((Join-Path $f.Root volume.txt),'fixture-volume')
    $null=Invoke-DataSafeTransaction $first
    foreach ($name in 'a','b') { [IO.File]::Move((Join-Path $f.Source "$name.txt"),(Join-Path $f.Source "new-$name.txt")) }
    $new=New-DataSafeSourceManifest $jobs
    $p=New-DataSafeIncrementalPlan $repo $old $new $cap 100GB -SourceEvidence $ev
    Assert-Move ($p.StageBytes -eq 0 -and !$p.DeletionReviewRequired -and @($p.Operations | Where-Object kind -eq move).Count -eq 2) "Missing moves: $($p.BlockingErrors)"
    Assert-Move ($first.formatVersion -eq 4 -and $first.state -eq 'committed') 'Missing v4 baseline'
    Assert-Move ($p.ScanCounts.moved -eq 2 -and $p.ScanCounts.added -eq 0 -and $p.DeletionCountsBySource[0].PreviousFileCount -eq 4) 'Wrong counts'
    $legacy=New-DataSafeIncrementalPlan $repo $old $new $cap 100GB
    Assert-Move ($legacy.DeletionReviewRequired -and $legacy.StageBytes -eq 20) 'Legacy discount'
    $tx=ConvertTo-DataSafePlannedTransaction $repo $p
    $path=Join-Path $repo.TransactionRoot ($tx.transactionId+'.json')
    $null=Assert-DataSafeTransactionSchema $tx $path
    foreach ($tamper in @(
      { $bad.operations[0].oldRelativePath='b.txt' }, { $bad.operations[0].relativePath='other' },
      { $bad.operations[0].expectedNewSha256='A'*64 }, { $bad.operations[0].newEntry.length++ },
      { $bad.operations[0].holdingPath=$bad.operations[1].holdingPath }, { $bad.operations=@($bad.operations[0]) },
      { $bad.stageBytes++ }, { $bad.operationSchemaVersion=1 }, { $bad.priorEvidence=@() }
      { $bad.operations[0].sequence++ }, { $bad.operations[0].oldCurrentPath=$bad.operations[1].oldCurrentPath }
    )) {
      $bad=ConvertFrom-DataSafeTransactionJson (ConvertTo-Json $tx -Depth 32)
      . $tamper
      Assert-MoveRejected { Assert-DataSafeTransactionSchema $bad $path } $tamper
    }
    $tx.priorEvidence[0].volumeId='fake'
    $tx.sourceEvidence[0].volumeId='fake'
    Assert-MoveRejected { Assert-DataSafePriorEvidence $repo $tx } 'injected prior identity' 'predecessor evidence'
    $noId=New-DataSafeIncrementalPlan $repo $old $new $cap 100GB -SourceEvidence @()
    Assert-Move (!$noId.BlockingErrors.Count -and $noId.DeletionReviewRequired -and $noId.StageBytes -eq 20) 'Absent volume identity'
    $other=Initialize-DataSafeRepository $f.Destination 'Legacy PC' ([guid]::NewGuid().ToString('D'))
    $v3=New-DataSafeTransaction $other (New-DataSafeIncrementalPlan $other $null $new $cap 100GB)
    $null=Stage-DataSafeTransaction $v3
    $legacyOwner=Get-DataSafeTransactionOwner $v3
    Assert-MoveRejected {
      Invoke-DataSafeTransaction $v3 { param($boundary) if ($boundary.Phase -ceq 'pointer') { throw 'legacy pointer interrupted' } }
    } 'legacy pointer interruption' 'legacy pointer interrupted'
    if ($legacyOwner.Handle) {
      Release-DataSafeOperationLock $legacyOwner.Handle (ConvertTo-DataSafeExtendedPath $legacyOwner.LockPath)
      $legacyOwner.Handle=$null
    }
    $recovered=Recover-DataSafeTransaction $other $legacyOwner.Path
    Assert-Move ($recovered.FinalState -ceq 'committed') 'Interrupted v3 authority lost'
    Assert-DataSafeTransactionTree $other $new -Metadata
    foreach ($name in 'a','b') { [IO.File]::Move((Join-Path $f.Source "new-$name.txt"),(Join-Path $f.Source "$name.txt")) }
    $upgrade=New-DataSafeIncrementalPlan $other $new (New-DataSafeSourceManifest $jobs) $cap 100GB -SourceEvidence $ev
    Assert-Move ($v3.formatVersion -eq 3 -and !$upgrade.BlockingErrors.Count -and $upgrade.DeletionReviewRequired -and $upgrade.StageBytes -eq 20) 'Missing predecessor evidence discounted'
    foreach ($name in 'a','b') { [IO.File]::Move((Join-Path $f.Source "$name.txt"),(Join-Path $f.Source "new-$name.txt")) }
    $occupied=$p.Operations[0].currentPath
    [IO.File]::WriteAllText($occupied,'foreign')
    Assert-Move ((New-DataSafeIncrementalPlan $repo $old $new $cap 100GB -SourceEvidence $ev).BlockingErrors.Count -gt 0) 'Occupied destination'
    [IO.File]::Delete($occupied)
    [IO.File]::WriteAllText((Join-Path $f.Source new-b.txt),'edit')
    $mixed=New-DataSafeIncrementalPlan $repo $old (New-DataSafeSourceManifest $jobs) $cap 100GB -SourceEvidence $ev
    Assert-Move ($mixed.StageBytes -eq 4 -and !$mixed.DeletionReviewRequired -and $mixed.ScanCounts.moved -eq 1) 'Mixed edit'
    [IO.File]::Delete((Join-Path $f.Source c.txt))
    $mass=New-DataSafeIncrementalPlan $repo $old (New-DataSafeSourceManifest $jobs) $cap 100GB -SourceEvidence $ev
    Assert-Move ($mass.DeletionReviewRequired -and $mass.DeletionCountsBySource[0].DeletedFileCount -eq 2) 'True deletions'
    Write-Host 'PASS Plan'
  } finally { Remove-AppFixture $f }
}

function Test-MoveBoundary([string]$Stop,[switch]$Reverse,[switch]$Mixed,[string]$BeforeUndo='manifest') {
  $f=New-AppFixture $WindowsRoot
  $lease=$null
  try {
    . (Join-Path $f.Bin 'DataSafe.AppIntegration.ps1')
    $repo=Initialize-DataSafeRepository $f.Destination 'Move PC' ([guid]::NewGuid().ToString('D'))
    $jobs=$f.Config.jobs
    $cap=Get-DataSafeFilesystemCapabilities NTFS
    $cap | Add-Member TotalBytes ([long]20GB)
    $ev=@(Get-DataSafeSourceEvidence $jobs)
    if ($Mixed) {
      Ensure-DataSafeDirectory (Join-Path $f.Source 'Album\Nested\Empty')
      [IO.File]::WriteAllText((Join-Path $f.Source 'Album\Nested\x'),'photo')
    } elseif ($Stop -ne 'source') {
      foreach ($name in 'b.txt','c.txt','d.txt') { [IO.File]::Delete((Join-Path $f.Source $name)) }
    }
    $old=New-DataSafeSourceManifest $jobs
    $first=New-DataSafeTransaction $repo (New-DataSafeIncrementalPlan $repo $null $old $cap 100GB -SourceEvidence $ev)
    $null=Stage-DataSafeTransaction $first
    $null=Invoke-DataSafeTransaction $first
    $renamed=Join-Path $f.Source 'renamed.txt'
    [IO.File]::Move((Join-Path $f.Source a.txt),$renamed)
    [IO.File]::SetLastWriteTimeUtc($renamed,[datetime]::UtcNow.AddDays(-1))
    if ($Mixed) {
      [IO.Directory]::Move((Join-Path $f.Source Album),(Join-Path $f.Source Pictures))
      [IO.File]::Move((Join-Path $f.Source b.txt),(Join-Path $f.Source 'Pictures\b.txt'))
      [IO.File]::WriteAllText((Join-Path $f.Source c.txt),'edited')
      [IO.File]::Delete((Join-Path $f.Source d.txt))
    }
    $new=New-DataSafeSourceManifest $jobs
    $plan=New-DataSafeIncrementalPlan $repo $old $new $cap 100GB -SourceEvidence $ev
    Assert-Move (!$plan.BlockingErrors.Count) ($plan.BlockingErrors -join ';')
    $tx=New-DataSafeTransaction $repo $plan
    $lease=Get-DataSafeTransactionOwner $tx
    $null=Stage-DataSafeTransaction $tx
    $moves=@($tx.operations | Where-Object kind -eq move)
    Assert-Move ($moves.Count -eq $(if ($Mixed) {3} else {1}))
    $leaf=$moves[0]
    foreach ($m in $moves) { Assert-Move (!$m.stagedPath -and !$m.historyPath -and (Get-DataSafeSha256 $m.oldCurrentPath) -ceq $m.expectedOldSha256) }
    if ($Stop -in 'source','offline') {
      if ($Stop -eq 'source') {
        [IO.File]::WriteAllText($renamed,'changed')
        Assert-MoveRejected { Invoke-DataSafeTransaction $tx } 'source edit' 'changed'
      } else {
        Assert-MoveRejected { Invoke-DataSafeTransaction $tx {param($event) if ($event.Phase -ceq 'applying') { throw 'fixture interruption' }} } $Stop 'fixture interruption'
        [IO.Directory]::Move($f.Source,($f.Source+'-offline'))
      }
      Assert-DataSafeTransactionTree $repo $old -Metadata
      Release-DataSafeOperationLock $lease.Handle (ConvertTo-DataSafeExtendedPath $lease.LockPath)
      $lease.Handle=$null
      foreach ($attempt in 1,2) {
        $result=Recover-DataSafeTransaction $repo $lease.Path
        Assert-Move ($result.FinalState -ceq 'rolledBack') $Stop
        Assert-DataSafeTransactionTree $repo $old -Metadata
        Assert-Move ((Get-DataSafePendingTransactionEvidence $repo).Pending.Count -eq 0) 'Journal still pending'
      }
      if ($Stop -eq 'offline') { [IO.Directory]::Move(($f.Source+'-offline'),$f.Source) }
      else { Assert-Move ([IO.File]::ReadAllText($renamed) -ceq 'changed') 'Lost source edit' }
      $retry=New-DataSafeSourceManifest $jobs
      $next=New-DataSafeTransaction $repo (New-DataSafeIncrementalPlan $repo $old $retry $cap 100GB -SourceEvidence $ev)
      $lease=Get-DataSafeTransactionOwner $next
      $null=Stage-DataSafeTransaction $next
      Assert-Move ((Invoke-DataSafeTransaction $next).FinalState -ceq 'committed') 'Retry failed'
      Assert-DataSafeTransactionTree $repo $retry -Metadata
      Write-Host "PASS move $Stop rollback twice and retry"
      return
    }
    $fault=$Stop
    if ($Stop -ceq 'emptyHolding') { $fault=$(if ($Reverse) {'rollingBack'} else {'applying'}) }
    if ($Stop -eq 'authority') { $fault='pointer' }
    if ($Stop -in 'foreign','duplicate','missing','substitute','volume','parent') { $fault='hold-filesystem' }
    $hook={param($event) if ($event.Phase -ceq $fault) { throw 'fixture interruption' }}
    if ($Reverse) {
      Assert-MoveRejected { Invoke-DataSafeTransaction $tx {param($event) if ($event.Phase -ceq $BeforeUndo) { throw 'fixture interruption' }} } $BeforeUndo 'fixture interruption'
      if ($Stop -ceq 'foreignRollback') {
        $other=$leaf.holdingPath+'.foreign'
        [IO.File]::WriteAllText($other,'not ours')
        $before=Get-DataSafeSha256 $lease.Path
        Assert-MoveRejected { Undo-DataSafeTransaction $tx } $Stop 'holding'
        Assert-Move ((Get-DataSafeSha256 $lease.Path) -ceq $before -and [IO.File]::ReadAllText($other) -ceq 'not ours' -and (Get-DataSafeSha256 $leaf.holdingPath) -ceq $leaf.expectedOldSha256) 'Rollback changed unknown content'
        return
      }
      if ($Stop -ceq 'rollbackWrite') {
        $saveJournal=${function:Save-DataSafeOwnedTransaction}
        try {
          function Save-DataSafeOwnedTransaction($Owner) {
            & $saveJournal $Owner
            throw 'first rollback write'
          }
          Assert-MoveRejected { Undo-DataSafeTransaction $tx } $Stop 'first rollback write'
        } finally { ${function:Save-DataSafeOwnedTransaction}=$saveJournal }
        $saved=Read-DataSafeTransaction $lease.Path
        Assert-Move ($saved.state -ceq 'rollingBack' -and $null -eq $saved.mutationIntent) 'Rollback decision was not atomic'
      } else { Assert-MoveRejected { Undo-DataSafeTransaction $tx $hook } $Stop 'fixture interruption' }
    } elseif ($Stop) {
      Assert-MoveRejected { Invoke-DataSafeTransaction $tx $hook } $Stop 'fixture interruption'
    } else { $null=Invoke-DataSafeTransaction $tx }
    if ($lease.Handle) { Release-DataSafeOperationLock $lease.Handle (ConvertTo-DataSafeExtendedPath $lease.LockPath); $lease.Handle=$null }
    if ($Stop -ceq 'emptyHolding') {
      Ensure-DataSafeDirectory ([IO.Path]::GetDirectoryName($leaf.holdingPath))
      $before=Get-AppFixtureInventory $f
      Assert-MoveRejected { Get-DataSafePendingTransactionEvidence $repo } $Stop 'holding'
      Assert-MoveRejected { Recover-DataSafeTransaction $repo $lease.Path } $Stop 'holding'
      Assert-Move ((Get-AppFixtureInventory $f) -ceq $before) 'Removed unowned empty holding directory'
      if (!$Reverse) {
        $tx.holdingCreated=$true
        Assert-MoveRejected { Assert-DataSafeTransactionSchema $tx $lease.Path } 'premature holding creation claim' 'holding creation'
      }
      Write-Host "PASS empty holding blocked during $fault"
      return
    }
    if ($Stop -eq 'authority') {
      $tx.sourceEvidence[0].volumeId='inconsistent'
      $tx.priorEvidence[0].volumeId='inconsistent'
      Write-DataSafeAtomicJson $lease.Path $tx
      $before=Get-AppFixtureInventory $f
      Assert-MoveRejected { Recover-DataSafeTransaction $repo $lease.Path } $Stop 'predecessor evidence'
      Assert-Move ((Get-AppFixtureInventory $f) -ceq $before) 'Changed evidence after publication'
      return
    }
    if ($fault -eq 'hold-filesystem') {
      Assert-Move ((Get-DataSafePendingTransactionEvidence $repo).Pending.Count -eq 1)
      switch ($Stop) {
        volume {
          [IO.File]::WriteAllText((Join-Path $f.Root volume.txt),'replacement-volume')
          $before=Get-AppFixtureInventory $f
          Assert-MoveRejected { Recover-DataSafeTransaction $repo $lease.Path } $Stop 'volume changed'
          Assert-Move ((Get-AppFixtureInventory $f) -ceq $before) 'Mutated another volume'
          return
        }
        parent {
          $dir=[IO.Path]::GetDirectoryName($leaf.holdingPath)
          [IO.Directory]::Move($dir,(Join-Path $f.Root 'saved'))
          [IO.File]::WriteAllText($dir,'unrelated')
        }
        foreign { [IO.File]::WriteAllText(($leaf.holdingPath+'.other'),'foreign') }
        duplicate { [IO.File]::Copy($leaf.holdingPath,$leaf.currentPath) }
        missing { [IO.File]::Move($leaf.holdingPath,(Join-Path $f.Root 'missing')) }
        substitute { [IO.File]::Move($leaf.holdingPath,(Join-Path $f.Root 'saved')); [IO.File]::WriteAllText($leaf.holdingPath,'unrelated') }
      }
      if ($Stop -ne $fault) {
        $before=Get-AppFixtureInventory $f
        Assert-MoveRejected { Recover-DataSafeTransaction $repo $lease.Path } $Stop
        Assert-MoveRejected { Get-DataSafePendingTransactionEvidence $repo } $Stop
        Assert-Move ((Get-AppFixtureInventory $f) -ceq $before) 'Changed ambiguous evidence'
        return
      }
    }
    if ($Stop -notin 'apply-journal','applying') { [IO.Directory]::Move($f.Source,($f.Source+'-offline')) }
    foreach ($attempt in 1,2) {
      $result=Recover-DataSafeTransaction $repo $lease.Path
      Assert-Move ($result.FinalState -ceq $(if ($Reverse) {'rolledBack'} else {'committed'})) $Stop
      Assert-DataSafeTransactionTree $repo $(if ($Reverse) {$old} else {$new}) -Metadata
      foreach ($m in $moves) {
        $remaining=@($m.currentPath,$m.oldCurrentPath,$m.holdingPath | Where-Object { Test-DataSafeFile $_ })
        Assert-Move ($remaining.Count -eq 1 -and (Get-DataSafeSha256 $remaining[0]) -ceq $m.expectedOldSha256) $Stop
      }
    }
    Write-Host "PASS move $Stop reverse=$Reverse mixed=$Mixed"
  } finally {
    if ($lease -and $lease.Handle) { Release-DataSafeOperationLock $lease.Handle (ConvertTo-DataSafeExtendedPath $lease.LockPath) }
    Remove-AppFixture $f
  }
}
if ('FileOnly' -match $CasePattern) {
  $f=New-AppFixture $WindowsRoot
  try {
    $target=Join-Path $f.Root relocated
    Assert-MoveRejected { Move-DataSafeSameVolume $f.Source $target -FileOnly } 'directory as moved leaf' 'file required'
    Assert-Move ((Test-DataSafeDirectory $f.Source) -and !(Test-DataSafeDirectory $target))
  } finally { Remove-AppFixture $f }
}
if ('Apply' -match $CasePattern -or 'ApplySource' -match $CasePattern) { Test-MoveBoundary source }
if ('Apply' -match $CasePattern -or 'ApplyOffline' -match $CasePattern) { Test-MoveBoundary offline }
if ('Apply' -match $CasePattern) {
  Test-MoveBoundary -Mixed
  Test-MoveBoundary undoPlace-filesystem -Mixed -Reverse
}
if ('Crash' -match $CasePattern) {
  foreach ($gap in 'hold-filesystem','place-filesystem','foreign','duplicate','missing','substitute','apply-journal','applying','hold-intent','hold-parent-filesystem','hold','place-intent','place','metadata-intent','metadata-attributes-cleared','metadata-time-filesystem','metadata-filesystem','metadata','manifest','pointer','committed') { Test-MoveBoundary $gap }
  foreach ($gap in 'rollingBack','undoPlace-intent','undoPlace-filesystem','undoPlace','undoHold-intent','undoHold-filesystem','undoHold','rollbackMetadata-intent','metadata-time-filesystem','rolledBack') { Test-MoveBoundary $gap -Reverse }
}
if ('CrashVolume' -match $CasePattern) { Test-MoveBoundary volume; Test-MoveBoundary parent }
if ('CrashEmptyHolding' -match $CasePattern) {
  Test-MoveBoundary emptyHolding
  Test-MoveBoundary emptyHolding -Reverse -BeforeUndo applying
}
if ('CrashRollbackWrite' -match $CasePattern) {
  foreach ($phase in 'hold-intent','hold-parent-filesystem','hold-filesystem','place-intent','place-filesystem') {
    Test-MoveBoundary rollbackWrite -Reverse -BeforeUndo $phase
  }
}
if ('CrashAuthority' -match $CasePattern) { Test-MoveBoundary authority }
if ('CrashCleanup' -match $CasePattern) {
  Test-MoveBoundary holding-removed
  Test-MoveBoundary holding-removed -Reverse
}
if ('CrashUndo' -match $CasePattern) {
  Test-MoveBoundary foreignRollback -Reverse -BeforeUndo hold-filesystem
  Test-MoveBoundary rollingBack -Reverse -BeforeUndo hold-intent
  Test-MoveBoundary undoHold-filesystem -Reverse -BeforeUndo hold-filesystem
  Test-MoveBoundary undoHold-intent -Reverse -BeforeUndo place-intent
  Test-MoveBoundary undoPlace-filesystem -Reverse -BeforeUndo place-filesystem
  Test-MoveBoundary undoPlace-parent-filesystem -Reverse
  foreach ($gap in 'metadata-attributes-cleared','metadata-filesystem','metadata') { Test-MoveBoundary $gap -Reverse }
}
