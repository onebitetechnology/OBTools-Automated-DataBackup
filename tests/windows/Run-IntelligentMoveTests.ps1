param([string]$WindowsRoot=(Join-Path $PSScriptRoot '../../windows'),[string]$CasePattern='.')
$ErrorActionPreference='Stop'
. (Join-Path $WindowsRoot 'DataSafe.Transaction.ps1')
. (Join-Path $PSScriptRoot 'AppIntegrationTestHelpers.ps1')

function Assert-Move($Condition,$Reason='Expected a unique move') { if (-not $Condition) { throw $Reason } }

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
    Assert-MoveRejected { New-DataSafeTransaction $repo $p } 'move execution before recovery support' 'Move execution'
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
    $null=Invoke-DataSafeTransaction $v3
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
