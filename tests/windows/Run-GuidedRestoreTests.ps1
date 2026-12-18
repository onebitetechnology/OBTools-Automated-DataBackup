param([string]$WindowsRoot=(Join-Path $PSScriptRoot '../../windows'),[string]$CasePattern='.')
$ErrorActionPreference='Stop'
. (Join-Path $WindowsRoot 'DataSafe.Transaction.ps1')
. (Join-Path $PSScriptRoot 'AppIntegrationTestHelpers.ps1')
. (Join-Path $WindowsRoot 'DataSafe.RecoveryIndex.ps1')

function Assert-Guided($Condition,$Reason) { if (-not $Condition) { throw $Reason } }
function Get-DataSafeRecoveryVolume([string]$DriveRoot) {
  Assert-AppFixtureRoot ([IO.Path]::GetDirectoryName($DriveRoot)) | Out-Null
  return [IO.File]::ReadAllText((Join-Path ([IO.Path]::GetDirectoryName($DriveRoot)) volume.txt))
}
function Add-GuidedCommit($Fixture,$Repo,$Previous=$null) {
  $current=New-DataSafeSourceManifest $Fixture.Config.jobs $Previous
  $plan=New-DataSafeIncrementalPlan $Repo $Previous $current (Get-DataSafeDestinationCapabilities $Repo.Root) (Get-DataSafeFreeBytes $Repo.Root)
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
if ('Index' -match $CasePattern) { Test-GuidedIndex; Write-Host 'PASS Index' }
