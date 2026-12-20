param([string]$WindowsRoot=(Join-Path $PSScriptRoot '../../windows'),[string]$CasePattern='.')
$ErrorActionPreference='Stop'
. (Join-Path $WindowsRoot 'DataSafe.Transaction.ps1')
. (Join-Path $PSScriptRoot 'AppIntegrationTestHelpers.ps1')
. (Join-Path $WindowsRoot 'DataSafe.RecoveryIndex.ps1')

function Assert-Guided($Condition,$Reason) { if (-not $Condition) { throw $Reason } }
function Test-GuidedBytes([string]$Path,[string]$Value) {
  return [Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($Path),[Text.Encoding]::UTF8.GetBytes($Value))
}
function Get-DataSafeRecoveryVolume([string]$DriveRoot) {
  Assert-AppFixtureRoot ([IO.Path]::GetDirectoryName($DriveRoot)) | Out-Null
  return [IO.File]::ReadAllText((Join-Path ([IO.Path]::GetDirectoryName($DriveRoot)) volume.txt))
}
function Add-GuidedCommit($Fixture,$Repo,$Previous=$null,[switch]$Moves) {
  $current=New-DataSafeSourceManifest $Fixture.Config.jobs $Previous
  $options=@{}
  if ($Moves) { $options.SourceEvidence=@(Get-DataSafeSourceEvidence $Fixture.Config.jobs) }
  $plan=New-DataSafeIncrementalPlan $Repo $Previous $current (Get-DataSafeDestinationCapabilities $Repo.Root) (Get-DataSafeFreeBytes $Repo.Root) @options
  $tx=New-DataSafeTransaction $Repo $plan
  $null=Stage-DataSafeTransaction $tx
  $null=Invoke-DataSafeTransaction $tx
  return $current
}
function Test-GuidedIndex {
  $f=New-AppFixture $WindowsRoot
  try {
    $id=[guid]::NewGuid().ToString('D')
    $r=Initialize-DataSafeRepository $f.Destination 'Catalog PC' $id
    $empty='empty['+[char]0x732b+']'
    $null=[IO.Directory]::CreateDirectory((Join-Path $f.Source $empty))
    $null=[IO.Directory]::CreateDirectory((Join-Path $f.Source sub))
    $nested=Join-Path $f.Source 'sub/a.txt'
    [IO.File]::Move((Join-Path $f.Source a.txt),$nested)
    $first=Add-GuidedCommit $f $r
    [IO.File]::Delete((Join-Path $f.Source b.txt))
    [IO.File]::WriteAllText($nested,'new-a')
    $null=Add-GuidedCommit $f $r $first
    $other=Initialize-DataSafeRepository $f.Destination 'Catalog PC' ([guid]::NewGuid().ToString('D'))
    $null=Add-GuidedCommit $f $other
    [IO.File]::Delete($f.ConfigPath)
    Remove-DataSafeDirectoryTree $f.Source
    $drive=Join-Path $f.Root replacement
    [IO.Directory]::Move($f.Destination,$drive)
    $null=[IO.Directory]::CreateDirectory($r.Root)
    [IO.File]::WriteAllText((Join-Path $r.Root sentinel),'occupied')
    $root=$r.Root.Replace($f.Destination,$drive)
    $pointer=Join-Path $root '.datasafe/current-manifest.json'
    $p=ConvertFrom-DataSafeTransactionJson ([IO.File]::ReadAllText($pointer))
    $journal=Join-Path $root ('.datasafe/transactions/'+$p.transactionId+'.json')
    foreach ($file in [IO.Directory]::GetFiles((Split-Path $journal))) {
      $raw=[IO.File]::ReadAllText($file)
      [IO.File]::WriteAllText($file,$raw.Replace($f.Destination.Replace('\','\\'),'Q:\\Users\\Former\\drive'))
      $rewritten=ConvertFrom-DataSafeTransactionJson ([IO.File]::ReadAllText($file))
      $oldRoot='Q:\Users\Former\drive\DataSafe Backups\Catalog PC'
      Assert-Guided ($rewritten.repositoryRoot -ceq $oldRoot) 'Fixture repository was not relocated'
      foreach ($op in $rewritten.operations) {
        foreach ($field in 'currentPath','oldCurrentPath','historyPath','stagedPath') {
          if ($null -ne $op.$field) { Assert-Guided ($op.$field.StartsWith($oldRoot+'\')) "Unchanged $field" }
        }
      }
    }
    $before=Get-AppFixtureInventory $f
    # Intercept both PS drive resolution and the common .NET I/O boundary.
    $idx=& {
      $attempts=[Collections.Generic.List[string]]::new()
      $extend=(Get-Command ConvertTo-DataSafeExtendedPath).ScriptBlock
      function Assert-SelectedPath([string]$Path) {
        $ordinary=ConvertFrom-DataSafeExtendedPath $Path
        foreach ($forbidden in 'Q:\',$f.Destination,$f.Source) {
          if ($ordinary.StartsWith($forbidden,[StringComparison]::OrdinalIgnoreCase)) {
            $attempts.Add($ordinary)
            throw 'Access to recorded drive or profile'
          }
        }
      }
      function ConvertTo-DataSafeExtendedPath([string]$Path) {
        Assert-SelectedPath $Path
        & $extend $Path
      }
      function Join-Path([string]$Path,[string]$ChildPath) {
        Assert-SelectedPath $Path
        Microsoft.PowerShell.Management\Join-Path $Path $ChildPath
      }
      $index=Get-DataSafeRecoveryIndex $drive
      Assert-Guided ($attempts.Count -eq 0) "Probed recorded roots: $attempts"
      $index
    }
    Assert-Guided (@($idx.pcs | Where-Object { $_.state -eq 'ready' -and $_.name -eq 'Catalog PC' }).Count -eq 2) 'Independent same-name PCs must be readable'
    $pc=$idx.pcs | Where-Object computerId -eq $id
    $latest=@($pc.entries | Where-Object group -eq latest)
    Assert-Guided ($latest.Count -eq 5 -and $latest.relativePath -contains $empty -and $latest.relativePath -notcontains 'b.txt') 'Latest mixed in history or omitted directories'
    Assert-Guided (($latest | Where-Object relativePath -eq 'sub/a.txt').size -eq 5) 'Wrong latest revision'
    $deleted=$pc.entries | Where-Object version -eq deleted
    $old=$pc.entries | Where-Object version -eq replaced
    Assert-Guided ($deleted.relativePath -eq 'b.txt' -and $old.relativePath -eq 'sub/a.txt' -and $old.size -eq 10 -and $old.available) 'Wrong history'
    $history=Get-DataSafeRecoveryPage $idx @{computerId=$id;group='history';source='Docs'}
    Assert-Guided ($history.rows.key -contains $old.key) 'History browse hid nested version under unchanged folder'
    $query=@{computerId=$id;group='latest';source='Docs';search='['}
    $page=Get-DataSafeRecoveryPage $idx $query
    Assert-Guided ($page.rows.Count -eq 1 -and $page.rows[0].relativePath -eq $empty -and ($page | ConvertTo-Json -Depth 8) -notmatch 'physicalPath|sha256|[A-Z]:') 'Literal search or projection'
    Assert-Guided ((Get-AppFixtureInventory $f) -ceq $before) 'Discovery wrote to fixture'
    $pc.entries=@(1..201 | ForEach-Object {
      $row=$latest[0].PSObject.Copy(); $row.key="k$_"; $row.relativePath="sub/$_"; $row
    })
    $query.search=''; $query.folder='sub'
    $keys=@()
    foreach ($count in 100,100,1) {
      $page=Get-DataSafeRecoveryPage $idx $query
      Assert-Guided ($page.rows.Count -eq $count) 'Page boundary'
      $keys+=$page.rows.key; $query.cursor=$page.nextCursor
    }
    Assert-Guided (($keys | Sort-Object -Unique).Count -eq 201 -and $null -eq $query.cursor) 'Missing, repeated or endless pages'
    $raw=[IO.File]::ReadAllText($journal)
    $tx=ConvertFrom-DataSafeTransactionJson $raw
    $utc='Backup from '+[datetimeoffset]::Parse($first.createdUtc).UtcDateTime.ToString('yyyy-MM-dd HH-mm-ss')
    [IO.Directory]::Move((Join-Path $root ('Earlier Versions/'+$tx.displayHistoryFolder)),(Join-Path $root ('Earlier Versions/'+$utc)))
    [IO.File]::WriteAllText($journal,$raw.Replace($tx.displayHistoryFolder,$utc))
    $legacy=(Get-DataSafeRecoveryIndex $drive).pcs | Where-Object computerId -eq $id
    $archived=$legacy.entries | Where-Object version -eq deleted
    Assert-Guided ($archived.available -and $archived.localLabel -ceq $deleted.localLabel) 'UTC and offset labels disagree'
    [IO.File]::Delete($archived.physicalPath)
    $partial=(Get-DataSafeRecoveryIndex $drive).pcs | Where-Object computerId -eq $id
    Assert-Guided ($partial.state -eq 'ready' -and -not ($partial.entries | Where-Object version -eq deleted).available) 'Missing history blocked latest or was hidden'
    foreach ($damage in 'Deleted Files','Previous Versions','committed','current-manifest','duplicate') {
      $file=$journal
      if ($damage -eq 'current-manifest') { $file=$pointer }
      if ($damage -eq 'duplicate') { $file=Join-Path ($other.Root.Replace($f.Destination,$drive)) '.datasafe/repository.json' }
      $saved=[IO.File]::ReadAllText($file)
      $changed=switch ($damage) {
        'Deleted Files' { $saved.Replace($damage,'Previous Versions') }
        'Previous Versions' { $saved.Replace($damage,'..') }
        'committed' { $saved.Replace($damage,'applying') }
        'current-manifest' { $saved.Replace($p.sha256,('A'*64)) }
        'duplicate' { $saved.Replace($other.ComputerId,$id) }
      }
      [IO.File]::WriteAllText($file,$changed)
      $blocked=@((Get-DataSafeRecoveryIndex $drive).pcs | Where-Object state -eq blocked)
      Assert-Guided ($blocked.Count -eq $(if ($damage -eq 'duplicate') {2} else {1}) -and $blocked[0].issues.Count) "Failed isolation: $damage"
      [IO.File]::WriteAllText($file,$saved)
    }
  } finally { Remove-AppFixture $f }
}
if ('Tilde' -match $CasePattern) {
  $f=New-AppFixture $WindowsRoot
  try {
    $r=Initialize-DataSafeRepository $f.Destination 'Catalog PC' ([guid]::NewGuid().ToString('D'))
    $books=Join-Path $f.Root 'Books ~ Notes'
    [IO.Directory]::Move($f.Source,$books)
    $f.Config.jobs[0].path=$books
    $f.Config.jobs[0].relativeDestination=@('My Books','Notes')
    $null=Add-GuidedCommit $f $r
    $pc=(Get-DataSafeRecoveryIndex $f.Destination).pcs[0]
    Assert-Guided ($pc.state -eq 'ready' -and $pc.entries[0].source -ceq 'My Books/Notes') 'Lost literal tilde or nested source'
    $reason=try { Assert-DataSafeRecoverySources @{sources=@(@{path='Q:\BOOKS~1\Notes'})} } catch { $_.Exception.Message }
    Assert-Guided ($reason -match 'alias') 'Accepted short alias'
    Write-Host 'PASS Tilde'
  } finally { Remove-AppFixture $f }
}
if ('Capacity' -match $CasePattern) {
  $f=New-AppFixture $WindowsRoot
  try {
    $r=Initialize-DataSafeRepository $f.Destination 'Catalog PC' ([guid]::NewGuid().ToString('D'))
    $null=Add-GuidedCommit $f $r
    function Assert-Capacity($limit) {
      $pc=(Get-DataSafeRecoveryIndex $f.Destination).pcs[0]
      Assert-Guided ($pc.state -eq 'capacity' -and !$pc.entries.Count -and $pc.issues[0] -match $limit -and $pc.issues[0] -notmatch 'reconnect|incomplete|damaged') "Wrong $limit guidance: $($pc.issues)"
    }
    $extra=Join-Path $r.ManifestRoot ([guid]::NewGuid().ToString()+'.json')
    $stream=[IO.File]::Create($extra)
    try { $stream.SetLength(32MB+1) } finally { $stream.Dispose() }
    Assert-Capacity '32 MiB'
    for ($i=0;$i -lt 4095;$i++) {
      [IO.File]::Create((Join-Path $r.ManifestRoot ([guid]::NewGuid().ToString()+'.json'))).Dispose()
    }
    Assert-Capacity '4096'
    Assert-Guided ((Get-DataSafeRecoveryBudget 32MB 32MB) -eq 0) 'Rejected exact budget'
    $reason=try { Get-DataSafeRecoveryBudget 1 2 } catch { $_.Exception.Message }
    Assert-Guided ($script:RecoveryCapacityIssues[$reason] -match '256 MiB') 'Missing combined budget guidance'
    Write-Host 'PASS Capacity'
  } finally { Remove-AppFixture $f }
}
if ('Index' -match $CasePattern) { Test-GuidedIndex; Write-Host 'PASS Index' }

function Assert-Rejected([scriptblock]$Action) {
  try { $null=& $Action } catch { return }
  throw "Unexpectedly accepted: $Action"
}
function Test-GuidedCopy {
  $f=New-AppFixture $WindowsRoot
  try {
    $id=[guid]::NewGuid().ToString('D')
    $r=Initialize-DataSafeRepository $f.Destination 'Catalog PC' $id
    $out=$f.Root+'\target'
    $null=[IO.Directory]::CreateDirectory("$out\Recovered files")
    [IO.File]::WriteAllText("$out\Recovered files\a.txt",'existing')
    $null=[IO.Directory]::CreateDirectory("$($f.Source)\empty")
    $null=[IO.Directory]::CreateDirectory("$($f.Source)\sub")
    [IO.File]::WriteAllText("$($f.Source)\sub\a.txt",'nested')
    $null=[IO.Directory]::CreateDirectory("$($f.Source)\gone")
    [IO.File]::WriteAllText("$($f.Source)\gone\old.txt",'older')
    $first=Add-GuidedCommit $f $r
    [IO.File]::Delete("$($f.Source)\gone\old.txt")
    [IO.Directory]::Delete("$($f.Source)\gone")
    [IO.File]::Delete("$($f.Source)\b.txt")
    [IO.File]::WriteAllText("$($f.Source)\a.txt",'latest')
    $null=Add-GuidedCommit $f $r $first
    Remove-DataSafeDirectoryTree $f.Source
    [IO.File]::Delete($f.ConfigPath)
    $drive=@{Root=$f.Destination}
    $original=Get-AppFixtureInventory $drive
    $idx=Get-DataSafeRecoveryIndex $f.Destination
    $entries=$idx.pcs[0].entries
    $latest=@($entries | Where-Object group -eq latest)
    $a=$latest | Where-Object relativePath -eq a.txt
    $selection=@{computerId=$id;group='latest';all=$true;keys=@()}
    $targetVolume='another'
    function Get-DataSafeRecoveryTargetVolume($Path) { $targetVolume }
    function Get-DataSafeRecoverySyncRoots { $f.Root+'\sync' }
    $missing=@(1..101 | ForEach-Object {
      $entry=$a.psobject.Copy()
      $entry.available=$false; $entry.relativePath="missing$_.txt"; $entry.key="missing$_"
      $entry
    })
    try {
      $idx.pcs[0].entries=@($a)+$missing
      $report=(New-DataSafeRecoveryPlan $idx $selection $out).summary
      Assert-Guided ($report.canRun -and $report.fileCount -eq 1 -and $report.skipped -eq 101 -and $report.issues[100] -match 'missing101.txt - Missing') 'Omission 101 lost'
      foreach ($e in $missing) { $e.relativePath=('longfolder/' * 500)+$e.relativePath }
      $report=(New-DataSafeRecoveryPlan $idx $selection $out).summary
      Assert-Guided (-not $report.canRun -and $report.issues[-1] -match 'smaller selection') 'Oversized omissions allowed'
    } finally { $idx.pcs[0].entries=$entries }
    foreach ($scriptFile in 'DataSafe.RecoveryIndex.ps1','DataSafe.RecoveryCopy.ps1','guided-restore.ps1') {
      [IO.File]::Copy((Join-Path $WindowsRoot $scriptFile),(Join-Path $f.Bin $scriptFile))
    }
    [IO.File]::AppendAllText("$($f.Bin)\DataSafe.RecoveryCopy.ps1",@'
function Get-DataSafeRecoveryVolume { 'fixture-volume' }
function Get-DataSafeRecoveryTargetVolume { 'fixture-out' }
function Get-DataSafeRecoverySyncRoots {}
'@)
    function Request($req) {
      $path="$($f.Root)\request.json"
      [IO.File]::WriteAllText($path,($req | ConvertTo-Json -Depth 10))
      $result=& (Get-Process -Id $PID).Path -NoProfile -ExecutionPolicy Bypass -File "$($f.Bin)\guided-restore.ps1" -RequestPath $path
      $record=@($result | Where-Object { $_ -like '__OB_RESULT__:*' })
      Assert-Guided ($record.Count -eq 1) "Missing worker result: $result"
      $response=ConvertFrom-Json ($record[0].Substring(14))
      Assert-Guided (-not (Get-DataSafeProperty $response error)) "Worker failure: $record"
      $response
    }
    $req=@{action='discover';driveRoot=$f.Destination}
    $found=Request $req
    $req.action='list'; $req.volumeId=$found.volumeId; $req.authorityDigest=$found.pcs[0].authorityDigest
    $req.computerId=$id; $req.group='latest'
    $roots=Request $req
    Assert-Guided ($roots.rows[0].source -eq 'Docs' -and $roots.rows[0].relativePath -eq '') 'No drive navigation'
    $req.action='plan'; $req.targetParent=$out; $req.all=$false; $req.keys=@($roots.rows[0].key)
    $planned=Request $req
    $result=Request @{action='run';plan=$planned.plan;allowPartial=$false}
    Assert-Guided ($result.verified -eq 4 -and (Test-GuidedBytes "$($result.outputFolder)\Docs\a.txt" 'latest')) 'Worker run'
    $req.all=$true; $req.keys=@()
    $planned=Request $req
    $allResult=Request @{action='run';plan=$planned.plan;allowPartial=$false}
    $docs="$($allResult.outputFolder)\Docs"
    Assert-Guided ($allResult.status -eq 'complete' -and $allResult.verified -eq 4 -and
      [IO.Directory]::GetFiles($allResult.outputFolder,'*','AllDirectories').Count -eq 4 -and
      [IO.Directory]::Exists("$docs\empty")) 'Worker all-latest set'
    $expected=@{'a.txt'='latest';'c.txt'='original-c';'d.txt'='original-d';'sub\a.txt'='nested'}
    foreach ($name in $expected.Keys) {
      Assert-Guided (Test-GuidedBytes "$docs\$name" $expected[$name]) "Wrong latest: $name"
    }
    $req.action='list'; $req.group='history'; $req.source='Docs'; $req.all=$false
    $history=Request $req
    $local=[datetimeoffset]::Parse($first.createdUtc).ToLocalTime().ToString('yyyy-MM-dd HH-mm-ss "UTC"zzz',[Globalization.CultureInfo]::InvariantCulture).Replace(':','')
    $req.action='plan'
    foreach ($case in @(@{name='a.txt';version='replaced';value='original-a'},@{name='b.txt';version='deleted';value='original-b'})) {
      $row=@($history.rows | Where-Object relativePath -eq $case.name)
      Assert-Guided ($row.Count -eq 1 -and $row[0].version -eq $case.version -and $row[0].localLabel -ceq $local) 'Wrong worker history label'
      $req.keys=@($row[0].key)
      $planned=Request $req
      $saved=Request @{action='run';plan=$planned.plan;allowPartial=$false}
      Assert-Guided ($saved.status -eq 'complete' -and $saved.verified -eq 1 -and
        (Test-GuidedBytes "$($saved.outputFolder)\Docs\$($case.name)" $case.value)) 'Wrong worker history bytes'
    }
    Assert-Guided ((Get-AppFixtureInventory $drive) -ceq $original -and -not [IO.File]::Exists($f.ConfigPath) -and
      -not [IO.Directory]::Exists($f.Source) -and (Test-GuidedBytes "$out\Recovered files\a.txt" 'existing')) 'Worker changed backup, original location or existing files'
    $before=Get-AppFixtureInventory $f
    $review=New-DataSafeRecoveryPlan $idx $selection $out
    Assert-Guided ((Get-AppFixtureInventory $f) -ceq $before -and $review.summary.fileCount -eq 4 -and $review.summary.bytes -eq 32) 'Preview wrote or included history'
    $targetVolume='fixture-volume'
    Assert-Rejected { New-DataSafeRecoveryPlan $idx $selection $out }
    $targetVolume='swapped'
    Assert-Rejected { Invoke-DataSafeRecoveryPlan $review.plan $false }
    $targetVolume='another'
    $null=[IO.Directory]::CreateDirectory("$($f.Root)\sync")
    Assert-Rejected { New-DataSafeRecoveryPlan $idx $selection "$($f.Root)\sync" }
    [IO.Directory]::Move($out,$out+'2')
    $null=[IO.Directory]::CreateDirectory($out)
    Assert-Rejected { Invoke-DataSafeRecoveryPlan $review.plan $false }
    [IO.Directory]::Delete($out)
    [IO.Directory]::Move($out+'2',$out)
    $done=Invoke-DataSafeRecoveryPlan $review.plan $false
    $folder=$done.outputFolder
    Assert-Guided ($done.status -eq 'complete' -and $done.verified -eq 4 -and $done.failed -eq 0 -and $done.skipped -eq 0 -and [IO.Directory]::Exists("$folder\Docs\empty") -and [IO.File]::ReadAllText("$folder\Docs\a.txt") -ceq 'latest' -and [IO.File]::ReadAllText("$folder\Docs\sub\a.txt") -ceq 'nested' -and [IO.File]::ReadAllText("$out\Recovered files\a.txt") -ceq 'existing') 'Latest recovery or isolation'
    Assert-Rejected { Invoke-DataSafeRecoveryPlan $review.plan $false }
    $sub=@($latest | Where-Object relativePath -like 'sub*')
    $pick=@{computerId=$id;group='latest';all=$false;keys=$sub.key}
    $review=New-DataSafeRecoveryPlan $idx $pick $out
    Assert-Guided ($review.summary.fileCount -eq 1) 'Overlapping selections'
    foreach ($e in ($entries | Where-Object group -eq history)) {
      $pick.group='history'; $pick.keys=@($e.key)
      $review=New-DataSafeRecoveryPlan $idx $pick $out
      $done=Invoke-DataSafeRecoveryPlan $review.plan $false
      if ($e.relativePath -like 'gone*') {
        Assert-Guided ($review.summary.partialHistory -eq ($e.kind -eq 'directory') -and $done.verified -eq 1 -and [IO.File]::ReadAllText("$($done.outputFolder)\Docs\gone\old.txt") -ceq 'older') 'Partial archived folder'
      } else {
        Assert-Guided ($done.verified -eq 1 -and [IO.File]::ReadAllText("$($done.outputFolder)\Docs\$($e.relativePath)") -eq ('original-'+$e.relativePath[0])) 'Historical bytes'
      }
    }
    & {
      function Get-DataSafeFreeBytes($Path) { 1 }
      Assert-Guided (-not (New-DataSafeRecoveryPlan $idx $selection $out).summary.canRun) 'Full disk'
    }
    & {
      function Get-DataSafeDestinationCapabilities { Get-DataSafeFilesystemCapabilities FAT32 }
      $a.size=4294967296L
      try {
        $fat=New-DataSafeRecoveryPlan $idx $selection $out
        Assert-Guided ($fat.summary.skipped -eq 1 -and $fat.summary.issues[0] -match 'too large') 'FAT32 overflow'
      } finally { $a.size=6 }
    }
    $long=$out+'\'+('x'*130)
    $null=[IO.Directory]::CreateDirectory($long)
    $review=New-DataSafeRecoveryPlan $idx $selection $long
    $interrupted=& {
      function Write-Host { throw 'interruption' }
      Invoke-DataSafeRecoveryPlan $review.plan $false
    }
    Assert-Guided ($interrupted.verified -eq 1 -and $interrupted.failed -eq 3 -and $interrupted.status -eq 'incomplete') 'Interrupted copy totals'
    $retry=Invoke-DataSafeRecoveryPlan (New-DataSafeRecoveryPlan $idx $selection $long).plan $false
    Assert-Guided ($retry.verified -eq 4 -and $retry.outputFolder -ne $interrupted.outputFolder -and (Test-DataSafeDirectory $interrupted.outputFolder)) 'Long path retry'
    $review=New-DataSafeRecoveryPlan $idx $selection $out
    [IO.File]::WriteAllText($a.physicalPath,'broken')
    $done=Invoke-DataSafeRecoveryPlan $review.plan $false
    Assert-Guided ($done.verified -eq 3 -and $done.failed -eq 1 -and $done.status -eq 'incomplete' -and -not [IO.File]::Exists("$($done.outputFolder)\Docs\a.txt")) 'Hash mismatch published'
    $locked=[IO.File]::Open($a.physicalPath,'Open','Read','None')
    try {
      $review=New-DataSafeRecoveryPlan $idx $selection $out
      Assert-Guided ($review.summary.skipped -eq 1) 'Locked file'
    } finally { $locked.Dispose() }
    [IO.File]::Delete($a.physicalPath)
    $idx=Get-DataSafeRecoveryIndex $f.Destination
    $pick.group='latest'; $pick.keys=@($a.key)
    Assert-Guided (-not (New-DataSafeRecoveryPlan $idx $pick $out).summary.canRun) 'No available files'
    $review=New-DataSafeRecoveryPlan $idx $selection $out
    Assert-Rejected { Invoke-DataSafeRecoveryPlan $review.plan $false }
    $done=Invoke-DataSafeRecoveryPlan $review.plan $true
    Assert-Guided ($done.verified -eq 3 -and $done.skipped -eq 1 -and $done.failed -eq 0 -and $done.status -eq 'incomplete') 'Omission misreported'
    $review=New-DataSafeRecoveryPlan $idx $selection $out
    [IO.File]::WriteAllText("$($r.Root)\.datasafe\current-manifest.json",'{}')
    Assert-Rejected { Invoke-DataSafeRecoveryPlan $review.plan $true }
  } finally { Remove-AppFixture $f }
}
if ('Friendly' -match $CasePattern) {
  . (Join-Path $WindowsRoot 'DataSafe.RecoveryCopy.ps1')
  $names=@(
    @{source='Manual Items/Photos-job-1';sourceId='job-1'}
    @{source='Manual Items/photos-job-2';sourceId='job-2'}
    @{source='Manual Items/Photos';sourceId='custom'}
    @{source='Manual Items/CON-job-3';sourceId='job-3'}
    @{source='Manual Items/Notes-job-4';sourceId='custom'}
  )
  Set-DataSafeRecoveryNames $names
  Assert-Guided (($names.source -join '|') -ceq 'Manual Items/Photos (2)|Manual Items/photos (3)|Manual Items/Photos|Manual Items/CON-job-3|Manual Items/Notes-job-4') 'Merged, unsafe or renamed custom source'
  $f=New-AppFixture $WindowsRoot
  try {
    $id=[guid]::NewGuid().ToString('D')
    $r=Initialize-DataSafeRepository $f.Destination 'Catalog PC' $id
    $job=$f.Config.jobs[0]
    $job.id='job-1797516968409'
    $job.relativeDestination=@('Manual Items','Photos-job-1797516968409')
    $first=Add-GuidedCommit $f $r
    [IO.File]::Delete("$($f.Source)\b.txt")
    $null=Add-GuidedCommit $f $r $first
    $idx=Get-DataSafeRecoveryIndex $f.Destination
    $row=(Get-DataSafeRecoveryPage $idx @{computerId=$id;group='history'}).rows[0]
    Assert-Guided ($row.source -ceq 'Manual Items/Photos') 'Technical name shown in history'
    function Get-DataSafeRecoveryTargetVolume($Path) { 'another' }
    function Get-DataSafeRecoverySyncRoots { $f.Root+'\sync' }
    $review=New-DataSafeRecoveryPlan $idx @{computerId=$id;group='history';all=$false;keys=@($row.key)} $f.Root
    $done=Invoke-DataSafeRecoveryPlan $review.plan $false
    Assert-Guided (Test-GuidedBytes "$($done.outputFolder)\Manual Items\Photos\b.txt" 'original-b') 'Recovered folder name or bytes'
    Write-Host 'PASS Friendly'
  } finally { Remove-AppFixture $f }
}
if ('DirectoryMoves' -match $CasePattern) {
  & {
    function Folder($Kind,$Path) {
      $dir=@{entryType='directory';sourceId='docs';relativePath=$Path}
      @{kind=$Kind;sourceId='docs';relativePath=$Path;oldEntry=$(if ($Kind -eq 'delete') {$dir});newEntry=$(if ($Kind -eq 'add') {$dir})}
    }
    function Leaf($From,$To) {
      $file=@{entryType='file';sourceId='docs';relativePath=$From}
      if (!$To) { return @{kind='delete';sourceId='docs';relativePath=$From;oldEntry=$file;newEntry=$null} }
      @{kind='move';sourceId='docs';oldRelativePath=$From;relativePath=$To;oldEntry=$file;newEntry=@{entryType='file';sourceId='docs';relativePath=$To}}
    }
    $tx=@{formatVersion=4;operations=@(
      Folder delete old
      Folder add new
      Leaf old/a new/a
      Leaf old/b new/b
      Folder delete renamed
      Folder add renamedTarget
      Leaf renamed/a renamedTarget/b
      Folder delete split
      Folder add left
      Folder add right
      Leaf split/a left/a
      Leaf split/b right/b
      Folder delete partial
      Folder add remaining
      Leaf partial/a remaining/a
      Leaf partial/b
      Folder delete gone
      Leaf gone/a
      Folder delete empty
      Folder add vacant
      Folder delete changed
      Folder delete changed/empty
      Folder add target
      Folder add target/different
      Leaf changed/a target/a
      Folder delete first
      Folder delete second
      Folder add merged
      Leaf first/a merged/a
      Leaf second/b merged/b
    )}
    $tx.previousManifest=@{entries=@($tx.operations.oldEntry | Where-Object { $_ })}
    $tx.currentManifest=@{entries=@($tx.operations.newEntry | Where-Object { $_ })}
    $keys=Get-DataSafeMovedDirectoryKeys $tx
    Assert-Guided ($keys.Count -eq 1 -and $keys.Contains(('docs'+[char]0+'old'))) "Expected only old to be moved: $keys"
    $legacy=Get-DataSafeMovedDirectoryKeys @{formatVersion=3}
    Assert-Guided ($legacy.Count -eq 0) 'Unexpected legacy folder move'
    Write-Host 'PASS DirectoryMoves'
  }
}
if ('Moves' -match $CasePattern) {
  . (Join-Path $WindowsRoot 'DataSafe.RecoveryCopy.ps1')
  & {
    $f=New-AppFixture $WindowsRoot
    try {
      . (Join-Path $f.Bin 'DataSafe.AppIntegration.ps1')
      $id=[guid]::NewGuid().ToString('D')
      $r=Initialize-DataSafeRepository $f.Destination 'Catalog PC' $id
      $src=$f.Source
      [IO.File]::Delete("$src\c.txt")
      $null=[IO.Directory]::CreateDirectory("$src\old\nested\empty")
      [IO.File]::Move("$src\a.txt","$src\old\nested\a.txt")
      $a=Add-GuidedCommit $f $r -Moves
      [IO.Directory]::Move("$src\old","$src\middle")
      $b=Add-GuidedCommit $f $r $a -Moves
      [IO.File]::Move("$src\middle\nested\a.txt","$src\c.txt")
      $c=Add-GuidedCommit $f $r $b -Moves
      $null=[IO.Directory]::CreateDirectory("$src\old\nested")
      [IO.File]::WriteAllText("$src\old\nested\a.txt",'different')
      [IO.File]::WriteAllText("$src\c.txt",'edited')
      $edit=Add-GuidedCommit $f $r $c -Moves
      [IO.File]::Delete("$src\c.txt")
      $null=Add-GuidedCommit $f $r $edit -Moves
      [IO.File]::Delete($f.ConfigPath)
      Remove-DataSafeDirectoryTree $src
      $drive=Join-Path $f.Root replacement
      [IO.Directory]::Move($f.Destination,$drive)
      function Get-DataSafeRecoveryTargetVolume { 'another' }
      function Get-DataSafeRecoverySyncRoots { $f.Root+'\sync' }
      function Get-DataSafeAppVolumeUniqueId { throw 'Live evidence probe' }
      $before=Get-AppFixtureInventory $f
      $idx=Get-DataSafeRecoveryIndex $drive
      $pc=$idx.pcs[0]
      $rows=@($pc.entries | Where-Object { $_.version -eq 'moved' -and $_.kind -eq 'file' })
      Assert-Guided ($rows.Count -eq 2) "Missing former names: $($pc.issues)"
      $first=$rows | Where-Object relativePath -eq 'old/nested/a.txt'
      $second=$rows | Where-Object relativePath -eq 'middle/nested/a.txt'
      Assert-Guided ($first.createdUtc -ceq $a.createdUtc -and $second.createdUtc -ceq $b.createdUtc -and $first.key -ne $second.key) 'Wrong dates or keys'
      $latest=@(Resolve-DataSafeRecoverySelection $pc @{group='latest';all=$true;keys=@()})
      Assert-Guided (!($latest | Where-Object version -ne latest) -and @($latest | Where-Object relativePath -eq 'middle/nested/a.txt').Count -eq 0) 'Alias in latest'
      Assert-Guided (Test-GuidedBytes ($latest | Where-Object relativePath -eq 'old/nested/a.txt').physicalPath 'different') 'Current name overwritten'
      $folder=$pc.entries | Where-Object { $_.relativePath -eq 'old' -and $_.group -eq 'history' }
      Assert-Guided ($folder.version -ceq 'moved' -and $folder.available) "Old folder should be moved, got $($folder.version)"
      $nested=$pc.entries | Where-Object { $_.relativePath -eq 'old/nested' -and $_.group -eq 'history' }
      Assert-Guided ($nested.version -ceq 'moved') 'Nested folder move not recognized'
      $pick=@{computerId=$id;group='history';all=$false;keys=@($folder.key,$second.key)}
      $review=New-DataSafeRecoveryPlan $idx $pick $f.Root
      $done=Invoke-DataSafeRecoveryPlan $review.plan $false
      $out=$done.outputFolder
      $restoredA="$out\Docs (2)\old\nested\a.txt"
      Assert-Guided (Test-GuidedBytes $restoredA 'original-a') 'Wrong former A'
      Assert-Guided ([IO.Directory]::Exists("$out\Docs (2)\old\nested\empty") -and (Test-GuidedBytes "$out\Docs\middle\nested\a.txt" 'original-a')) 'Missing second date or empty folder'
      $null=Remove-DataSafeDirectoryTree $out
      Assert-Guided ((Get-AppFixtureInventory $f) -ceq $before) 'Restore changed backup'
      $root=$r.Root.Replace($f.Destination,$drive)
      $pointer=Read-DataSafeRecoveryRecord "$root\.datasafe\current-manifest.json"
      $journal="$root\.datasafe\transactions\$($pointer.transactionId).json"
      $original=[IO.File]::ReadAllText($journal)
      $forged=ConvertFrom-DataSafeTransactionJson $original
      $forged.priorEvidence[0].volumeId='wrong-volume'
      Write-DataSafeJson $journal $forged
      Assert-Guided ((Get-DataSafeRecoveryIndex $drive).pcs[0].state -eq 'blocked') 'Forged predecessor evidence'
      [IO.File]::WriteAllText($journal,$original)
      [IO.File]::WriteAllText($first.physicalPath,'corrupted!')
      $pick.keys=@($first.key)
      $review=New-DataSafeRecoveryPlan $idx $pick $f.Root
      $bad=Invoke-DataSafeRecoveryPlan $review.plan $false
      Assert-Guided ($bad.status -eq 'failed' -and !$bad.verified) 'Corrupt target succeeded'
      Write-Host 'PASS Moves'
    } finally { Remove-AppFixture $f }
  }
}
if ('OriginalSingle' -match $CasePattern) {
  . (Join-Path $WindowsRoot 'DataSafe.RecoveryCopy.ps1')
  & {
    $f=New-AppFixture $WindowsRoot
    try {
      $single="$($f.Source)\a.txt"
      function Get-DataSafeAppVolumeUniqueId($ResolvedPath) {
        if ($ResolvedPath -eq $single) { return 'source-volume' }
        'fixture-volume'
      }
      function Get-DataSafeRecoveryTargetVolume($Path) {
        if ($Path -eq $f.Source) { return 'source-volume' }
        'fixture-volume'
      }
      function Get-DataSafeRecoverySyncRoots {}
      $ctx=@{configPath=$f.ConfigPath;identityPath="$($f.Root)\pc.json"}
      $id=Get-DataSafeComputerId $ctx.identityPath
      $f.Config.jobs[0].type='file'
      $f.Config.jobs[0].path=$single
      Write-DataSafeJson $f.ConfigPath $f.Config
      $r=Initialize-DataSafeRepository $f.Destination 'Catalog PC' $id
      $null=Add-GuidedCommit $f $r -Moves
      [IO.File]::Delete($single)
      $idx=Get-DataSafeRecoveryIndex $f.Destination
      $row=$idx.pcs[0].entries[0]
      $selection=@{computerId=$id;group='latest';all=$false;keys=@($row.key)}
      $row.relativePath='elsewhere'
      Assert-Rejected { New-DataSafeRecoveryPlan $idx $selection -OriginalContext $ctx }
      $row.relativePath='a.txt'
      $review=New-DataSafeRecoveryPlan $idx $selection -OriginalContext $ctx
      $roundTrip=ConvertFrom-DataSafeTransactionJson ($review.plan | ConvertTo-Json -Depth 8)
      $result=Invoke-DataSafeRecoveryPlan $roundTrip $false
      Assert-Guided ($result.status -eq 'complete' -and (Test-GuidedBytes $single 'original-a')) 'Missing single-file restore'
      # A path can be a file on one date and a parent on another. Model the
      # two indexed versions using the same real saved bytes for both.
      $f.Config.jobs[0].type='folder'
      $f.Config.jobs[0].path=$f.Source
      Write-DataSafeJson $f.ConfigPath $f.Config
      $row.evidence.root=$f.Source
      $row.group='history'
      $row.relativePath='missing'
      $child=$row.PSObject.Copy()
      $child.key='older'
      $child.relativePath='missing/child'
      $child.createdUtc='2020-01-01T00:00:00.0000000Z'
      $idx.pcs[0].entries=@($row,$child)
      $selection.group='history'
      $selection.keys=@($row.key,$child.key)
      $review=New-DataSafeRecoveryPlan $idx $selection -OriginalContext $ctx
      Assert-Guided ($review.summary.destinations[0].actual -ceq 'missing (recovered)') 'File claimed a required directory name'
      $savedVariable=$env:DATASAFE_ORIGINAL_FIXTURE
      try {
        $env:DATASAFE_ORIGINAL_FIXTURE=$f.Root
        $f.Config.jobs[0].path='%DATASAFE_ORIGINAL_FIXTURE%\source'
        Write-DataSafeJson $f.ConfigPath $f.Config
        $review=New-DataSafeRecoveryPlan $idx $selection -OriginalContext $ctx
        Assert-Guided ($review.summary.outputFolder -ceq $f.Source) 'Failed to bind expanded config path'
        $f.Config.jobs[0] | Add-Member includePublicFolder Documents
        Write-DataSafeJson $f.ConfigPath $f.Config
        Assert-Rejected { New-DataSafeRecoveryPlan $idx $selection -OriginalContext $ctx }
      } finally { $env:DATASAFE_ORIGINAL_FIXTURE=$savedVariable }
      Write-Host 'PASS OriginalSingle'
    } finally { Remove-AppFixture $f }
  }
}
if ('Original' -match $CasePattern) {
  . (Join-Path $WindowsRoot 'DataSafe.RecoveryCopy.ps1')
  & {
    $f=New-AppFixture $WindowsRoot
    try {
      $src=$f.Source
      function Get-DataSafeAppVolumeUniqueId($ResolvedPath) {
        if ($ResolvedPath.StartsWith($src)) { return 'source-volume' }
        'fixture-volume'
      }
      function Get-DataSafeRecoveryTargetVolume { 'source-volume' }
      function Get-DataSafeRecoverySyncRoots {}
      $ctx=@{configPath=$f.ConfigPath;identityPath="$($f.Root)\pc.json"}
      $id=Get-DataSafeComputerId $ctx.identityPath
      [IO.File]::Delete("$src\c.txt")
      [IO.File]::Delete("$src\d.txt")
      $r=Initialize-DataSafeRepository $f.Destination 'Catalog PC' $id
      $null=[IO.Directory]::CreateDirectory("$src\sub\deep")
      [IO.File]::WriteAllText("$src\sub\deep\README",'nested')
      $file="$src\Change me.txt"
      [IO.File]::WriteAllText($file,'first')
      $a=Add-GuidedCommit $f $r -Moves
      [IO.File]::WriteAllText($file,'second')
      $b=Add-GuidedCommit $f $r $a -Moves
      [IO.File]::WriteAllText($file,'third')
      $null=Add-GuidedCommit $f $r $b -Moves
      [IO.Directory]::Move("$src\sub\deep","$src\away")
      $idx=Get-DataSafeRecoveryIndex $f.Destination
      $rows=$idx.pcs[0].entries
      $changes=@($rows | Where-Object relativePath -eq 'Change me.txt')
      # Select oldest first; collision names are assigned in index order (newest first).
      $selection=@{computerId=$id;group='history';all=$false;keys=@($changes[2].key,$changes[1].key)}
      function Review { New-DataSafeRecoveryPlan $idx $selection -OriginalContext $ctx }
      $review=Review
      Assert-Guided ($review.summary.destinationMode -eq 'original' -and $review.summary.outputFolder -eq $src -and
        $review.summary.destinations[0].actual -ceq 'Change me (recovered).txt' -and
        $review.summary.destinations[1].actual -ceq 'Change me (recovered 2).txt') 'Did not preview both collisions'
      $names=$review.summary.destinations
      Assert-Guided ($names[0].createdUtc -ceq $b.createdUtc -and $names[0].localLabel -ceq $changes[1].localLabel -and
        $names[1].createdUtc -ceq $a.createdUtc -and $names[1].localLabel -ceq $changes[2].localLabel) 'Wrong collision dates'
      $result=Invoke-DataSafeRecoveryPlan $review.plan $false
      Assert-Guided ($result.verified -eq 2 -and (Test-GuidedBytes $file 'third') -and
        (Test-GuidedBytes "$src\Change me (recovered).txt" 'second') -and
        (Test-GuidedBytes "$src\Change me (recovered 2).txt" 'first')) 'Overwrote or lost a version'
      $selection.group='latest'
      $selection.keys=@(($rows | Where-Object relativePath -eq sub).key)
      $nested=Review
      Assert-Guided (-not [IO.Directory]::Exists("$src\sub\deep")) 'Planning changed source'
      [IO.Directory]::Move("$src\sub","$src\moved")
      $null=New-Item -ItemType Junction -Path "$src\sub" -Target "$src\away"
      try { Assert-Rejected { Invoke-DataSafeRecoveryPlan $nested.plan $false } }
      finally { [IO.Directory]::Delete("$src\sub") }
      Assert-Guided (-not [IO.Directory]::Exists("$src\away\deep")) 'Followed junction'
      [IO.Directory]::Move("$src\moved","$src\sub")
      $result=Invoke-DataSafeRecoveryPlan $nested.plan $false
      Assert-Guided ($result.status -eq 'complete' -and (Test-GuidedBytes "$src\sub\deep\README" 'nested')) 'Missing nested file'
      $readme=$rows | Where-Object relativePath -eq 'sub/deep/README'
      $selection.keys=@($readme.key)
      $review=Review
      Assert-Guided ($review.summary.destinations[0].actual -ceq 'sub\deep\README (recovered)') 'Extensionless collision'
      [IO.File]::WriteAllText("$src\sub\deep\README (RECOVERED)",'late')
      Assert-Rejected { Invoke-DataSafeRecoveryPlan $review.plan $false }
      Assert-Guided ((Test-GuidedBytes "$src\sub\deep\README (RECOVERED)" 'late') -and
        (Review).summary.destinations[0].actual -ceq 'sub\deep\README (recovered 2)') 'Late case collision'
      & { function Get-DataSafeRecoveryTargetVolume { 'replacement' }; Assert-Rejected { Review } }
      & { function Get-DataSafeRecoverySyncRoots { "$src\sub" }; Assert-Rejected { Review } }
      & { function Get-DataSafeFreeBytes { 1 }; Assert-Guided (-not (Review).summary.canRun) 'Ignored low space' }
      $f.Config.jobs[0].path="$src\away"
      Write-DataSafeJson $f.ConfigPath $f.Config
      Assert-Rejected { Review }
      $f.Config.jobs[0].path=$src
      Write-DataSafeJson $f.ConfigPath $f.Config
      $readme.relativePath='../escape'
      Assert-Rejected { Review }
      $readme.relativePath='sub/deep/README'
      $selection.keys=@(($rows | Where-Object relativePath -eq 'a.txt').key,($rows | Where-Object relativePath -eq 'b.txt').key)
      $review=Review
      $result=& {
        function Write-Host { [IO.File]::WriteAllText("$src\b (recovered).txt",'unexpected') }
        Invoke-DataSafeRecoveryPlan $review.plan $false
      }
      Assert-Guided ($result.status -eq 'incomplete' -and $result.verified -eq 1 -and $result.failed -eq 1 -and
        (Test-GuidedBytes "$src\b (recovered).txt" 'unexpected')) 'Late collision not preserved'
      $selection.keys=@($readme.key)
      [IO.File]::WriteAllText($readme.physicalPath,'broken')
      $result=Invoke-DataSafeRecoveryPlan (Review).plan $false
      Assert-Guided ($result.status -eq 'failed' -and -not [IO.File]::Exists("$src\sub\deep\README (recovered 2)")) 'Published damaged bytes'
      $readme.evidence=$null
      Assert-Rejected { Review }
      $selection.keys=@($changes[0].key)
      [IO.File]::Delete($ctx.identityPath)
      Assert-Rejected { Review }
      Assert-Guided (-not [IO.File]::Exists($ctx.identityPath)) 'Created missing PC identity'
      $null=Get-DataSafeComputerId $ctx.identityPath
      Assert-Rejected { Review }
      Write-Host 'PASS Original'
    } finally { Remove-AppFixture $f }
  }
}
if ('Copy' -match $CasePattern) {
  . (Join-Path $WindowsRoot 'DataSafe.RecoveryCopy.ps1')
  Test-GuidedCopy
  Write-Host 'PASS Copy'
}
if ('CopyBoundary' -match $CasePattern) {
  . (Join-Path $WindowsRoot 'DataSafe.RecoveryCopy.ps1')
  $f=New-AppFixture $WindowsRoot
  try {
    $junction=$f.Root+'\substitute'
    $null=New-Item -ItemType Junction -Path $junction -Target $f.Source
    try {
      Assert-Rejected { [RecoveryTree]::new($junction).Dispose() }
      Assert-Rejected { [RecoveryTree]::Read("$junction\a.txt").Dispose() }
    } finally { [IO.Directory]::Delete($junction) }
    $pc=[pscustomobject]@{computerId='pc';state='ready';entries=@(foreach ($day in 1,2) {
      [pscustomobject]@{key="key$day";source='Docs';group='history';kind='file';relativePath='top/sub/a.txt';version='replaced';size=1;available=$true;createdUtc="2026-01-0$($day)T10:00:00.0000000Z";localLabel="day $day"}
    })}
    $parents=@(Get-DataSafeRecoveryParents $pc)
    $folders=@($parents | Where-Object relativePath -eq 'top/sub')
    Assert-Guided ($folders.Count -eq 2 -and $folders[0].key -ne $folders[1].key) 'Missing dated folder choices'
    $picked=@(Resolve-DataSafeRecoverySelection $pc @{group='history';all=$false;keys=@($folders[1].key)})
    Assert-Guided ($picked.Count -eq 1 -and $picked[0].key -eq 'key2') 'History folder mixed dates'
    # Model only the metadata reader and physical volume calls. All source
    # and destination handles, changes, hashes and writes use actual files.
    $repo="$($f.Destination)\DataSafe Backups\Fixture"
    $null=[IO.Directory]::CreateDirectory("$repo\.datasafe")
    $manifest="$repo\.datasafe\current-manifest.json"
    [IO.File]::WriteAllText($manifest,'reviewed')
    $null=[IO.Directory]::CreateDirectory("$repo\sub")
    $files=@(foreach ($leaf in 'a.txt','sub\b.txt','c.txt') {
      $path="$repo\$leaf"
      [IO.File]::WriteAllText($path,'matching')
      [pscustomobject]@{key=$leaf;source='Docs';group='latest';kind='file';relativePath=$leaf.Replace('\','/');size=8;sha256=Get-DataSafeSha256 $path;physicalPath=$path;available=$true;createdUtc='today'}
    })
    $state=@{volume='first';attack=''}
    function Get-DataSafeRecoveryVolume { $state.volume }
    function Get-DataSafeRecoveryTargetVolume { 'second' }
    function Get-DataSafeRecoverySyncRoots {
      if ($state.attack -eq 'authority') { [IO.File]::WriteAllText($manifest,'changed') }
    }
    function Get-DataSafeRecoveryIndex {
      [pscustomobject]@{volumeId=$state.volume;pcs=@([pscustomobject]@{state='ready';computerId='pc';entries=$files;authorityDigest=Get-DataSafeSha256 $manifest})}
    }
    $all=@{computerId='pc';keys=@();all=$true;group='latest'}
    $review=New-DataSafeRecoveryPlan (Get-DataSafeRecoveryIndex) $all $f.Source
    $state.attack='authority'
    Assert-Rejected { Invoke-DataSafeRecoveryPlan $review.plan $false }
    Assert-Guided (-not [IO.Directory]::Exists($review.summary.outputFolder)) 'Manifest race created output'
    foreach ($attack in 'swap','file','junction') {
      $state.attack=$attack; $state.volume='first'
      $review=New-DataSafeRecoveryPlan (Get-DataSafeRecoveryIndex) $all $f.Source
      try {
        $stopped=& {
          function Write-Host {
            if ($args[0] -notmatch '"processed":1,|"processed":1}') { return }
            if ($state.attack -eq 'swap') { $state.volume='replacement' }
            elseif ($state.attack -eq 'file') { [IO.File]::Delete("$repo\sub\b.txt") }
            else {
              [IO.Directory]::Move("$repo\sub","$repo\actual")
              $null=New-Item -ItemType Junction -Path "$repo\sub" -Target "$repo\actual"
            }
          }
          Invoke-DataSafeRecoveryPlan $review.plan $false
        }
        if ($attack -eq 'file') {
          Assert-Guided ($stopped.verified -eq 2 -and $stopped.failed -eq 1 -and [IO.File]::Exists("$($stopped.outputFolder)\Docs\c.txt")) 'Isolated failure stopped recovery'
          [IO.File]::WriteAllText("$repo\sub\b.txt",'matching')
        } else {
          Assert-Guided ($stopped.verified -eq 1 -and $stopped.failed -eq 2 -and -not [IO.File]::Exists("$($stopped.outputFolder)\Docs\c.txt")) "Continued after $attack"
        }
      } finally {
        if ([IO.Directory]::Exists("$repo\actual")) { [IO.Directory]::Delete("$repo\sub") }
      }
    }
    function Read-OutputIdentity {
      $requestPath="$($f.Root)\identity.json"
      [IO.File]::WriteAllText($requestPath,(@{action='identify';folder=$stopped.outputFolder} | ConvertTo-Json))
      $response=& (Get-Process -Id $PID).Path -NoProfile -ExecutionPolicy Bypass -File "$WindowsRoot\guided-restore.ps1" -RequestPath $requestPath
      (ConvertFrom-Json ($response.Substring(14))).identity
    }
    Assert-Guided ((Read-OutputIdentity) -ceq $stopped.outputIdentity) 'Missing or incorrect output binding'
    [IO.Directory]::Move($stopped.outputFolder,$stopped.outputFolder+' moved')
    $null=[IO.Directory]::CreateDirectory($stopped.outputFolder)
    Assert-Guided ((Read-OutputIdentity) -cne $stopped.outputIdentity) 'Trusted substituted directory'
    Write-Host 'PASS CopyBoundary'
  } finally { Remove-AppFixture $f }
}
