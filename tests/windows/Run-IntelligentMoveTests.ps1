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
    $jobs[0].path=Join-Path $f.Root missing
    $failed=New-DataSafeSourceManifest $jobs
    Assert-Move ($failed.sourceErrors.Count -eq 1 -and @(Get-DataSafeMovePairs $old $failed $prior $now).Count -eq 0) 'Scan error'
    $jobs[0].path=$f.Source
    [IO.File]::Delete((Join-Path $f.Root volume.txt))
    Assert-Move (@(Get-DataSafeSourceEvidence $jobs).Count -eq 0) 'Guessed volume'
    Write-Host 'PASS Matches'
  } finally { Remove-AppFixture $f }
}
