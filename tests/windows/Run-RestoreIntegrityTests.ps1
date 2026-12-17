$ErrorActionPreference = 'Stop'
$workers = Join-Path $PSScriptRoot '..\..\windows'
. "$workers\DataSafe.Safety.ps1"
$ownedPath = Join-Path ([IO.Path]::GetTempPath()) ("restore-" + [guid]::NewGuid())
$temp = (New-Item -ItemType Directory -Path $ownedPath).FullName
if ($temp -ne $ownedPath -or $temp -notmatch '^[A-Za-z]:\\') { throw 'Expected a disposable local directory' }

function Check($ok, $message) {
  if (-not $ok) { throw "$case : $message" }
}

function Run-Case($case) {
  $root = "$temp\$case"
  $repo = "$root\repo"
  $name = '2026-12-01_12-00-00'
  $snap = "$repo\snapshots\$name"
  $item = "$snap\Documents"
  $current = "$root\current"
  $single = $case -eq 'file'
  $mode = if ($case -in 'alternate','alternateWrite') { 'alternate' } else { 'original' }
  $job = [pscustomobject]@{
    id='docs'; name='Documents'; relativeDestination=@('Documents')
    path=if ($single) { "$current\a.txt" } elseif ($case -eq 'newWrite') { "$root\absent" } else { $current }
    type=if ($single) { 'file' } else { 'folder' }
  }
  $config = [pscustomobject]@{
    installId='test'; jobs=@($job)
    destination=[pscustomobject]@{id='drive'; driveLetter=$repo.Substring(0,1); baseFolder=$repo.Substring(3)}
  }
  $null = Ensure-DataSafeDestinationMarker $repo $config
  Write-DataSafeJson "$root\config.json" $config
  Write-DataSafeJson "$root\status.json" @{}
  $null = New-Item -ItemType Directory -Path $item,$current,"$root\alternate" -Force
  [IO.File]::WriteAllText("$current\a.txt",'BBBB')
  [IO.File]::WriteAllText("$current\extra",'keep')
  [IO.File]::WriteAllText("$current\Keys",'keys')
  if ($case -ne 'empty') {
    [IO.File]::WriteAllText("$item\a.txt",'AAAA')
    if ($case -eq 'equal') { [IO.File]::WriteAllText("$item\Count",'count') }
    $time = [datetime]::UtcNow
    [IO.File]::SetLastWriteTimeUtc("$item\a.txt",$time)
    [IO.File]::SetLastWriteTimeUtc("$current\a.txt",$time.AddSeconds([int]($case -eq 'near')))
    if (-not $single) { [IO.File]::WriteAllText("$item\new",'added') }
  }
  $index = New-DataSafeIntegrityIndex $snap
  $null = Write-DataSafeSnapshotMetadata $snap $name $config @($job) $index
  if ($case -eq 'missing') { Remove-Item -LiteralPath "$item\a.txt","$item\new" }

  $worker = "$workers\restore-snapshot.ps1"
  $fault = switch ($case) {
    'skip' { 'Copy-Item -LiteralPath "$sourcePath\new" -Destination $restoreTarget' }
    'rollback' { 'throw "after copy"' }
    { $_ -in 'liveWrite','alternateWrite','newWrite' } { '[IO.File]::WriteAllText("$restoreTarget\notes.txt","mine"); throw "after copy"' }
    'liveEdit' { '[IO.File]::WriteAllText("$restoreTarget\a.txt","mine"); throw "after copy"' }
    'liveDirectory' { '$null = [IO.Directory]::CreateDirectory("$restoreTarget\mine"); throw "after copy"' }
    'lost' { 'Remove-Item -LiteralPath $safetyOriginal -Recurse -Force; throw "lost"' }
    'partial' { 'Remove-Item -LiteralPath "$safetyOriginal\extra"; throw "partial"' }
    'corrupt' { '[IO.File]::WriteAllText("$safetyOriginal\a.txt","XXXX"); throw "corrupt"' }
    'badMirror' { 'throw "after copy"' }
    'linked' { '$null = New-Item -ItemType Junction -Path "$restoreTarget\link" -Target "$PSScriptRoot\alternate"; throw "linked"' }
    'badBytes' { 'throw "after copy"' }
  }
  if ($fault) {
    Copy-Item -LiteralPath "$workers\DataSafe.Safety.ps1" -Destination $root
    $scriptText = [IO.File]::ReadAllText($worker)
    $forward = 'Copy-RestoreFolder $sourcePath $restoreTarget'
    $mirror = 'Copy-RestoreFolder $safetyOriginal $restoreTarget -Mirror'
    $replacement = if ($case -eq 'skip') { $fault } else { "$forward; $fault" }
    $scriptText = $scriptText.Replace($forward,$replacement)
    if ($case -eq 'badMirror') { $scriptText = $scriptText.Replace($mirror,$mirror.Replace(' -Mirror','')) }
    if ($case -eq 'badBytes') { $scriptText = $scriptText.Replace($mirror,$mirror + '; [IO.File]::WriteAllText("$restoreTarget\a.txt","XXXX")') }
    $worker = "$root\restore-snapshot.ps1"
    [IO.File]::WriteAllText($worker,$scriptText)
  }
  if ($case -eq 'linkedSafety') {
    $null = New-Item -ItemType Directory -Path "$root\sentinel"
    $null = New-Item -ItemType Junction -Path "$repo\restore-safety" -Target "$root\sentinel"
  }
  $failure = ''
  try {
    $output = & $worker -ConfigPath "$root\config.json" -StatusPath "$root\status.json" -SnapshotName $name -JobId docs -RestoreMode $mode -TargetPath "$root\alternate"
  } catch { $failure = $_.Exception.Message }
  if ($case -eq 'linkedSafety') {
    [IO.Directory]::Delete("$repo\restore-safety")
    Check (@(Get-ChildItem -LiteralPath "$root\sentinel" -Force).Count -eq 0) 'wrote to linked safety directory'
    Check ($failure -match 'reparse') "failed to reject safety junction: $failure"
    Check ([IO.File]::ReadAllText("$current\a.txt") -eq 'BBBB' -and !(Test-Path "$current\new")) 'current data changed'
    return
  }
  if ($case -eq 'linked' -and (Test-Path "$current\link")) {
    [IO.Directory]::Delete("$current\link")
  }
  Check ([IO.File]::ReadAllText("$current\extra") -eq 'keep') 'current-only file lost'
  Check ([IO.File]::ReadAllText("$current\Keys") -eq 'keys') 'Keys file lost'
  if ($case -eq 'missing') {
    Check ($failure -match 'missing' -and !(Test-Path "$repo\restore-safety")) "accepted missing files: $failure"
    return
  }
  if ($case -eq 'liveDirectory') {
    Check ([IO.Directory]::Exists("$current\mine")) "concurrent directory lost: $failure"
  }
  if ($case -in 'liveWrite','liveEdit','alternateWrite','newWrite') {
    $target = if ($mode -eq 'alternate') { "$root\alternate\current - Restored $name" } else { $job.path }
    $written = if ($case -eq 'liveEdit') { "$target\a.txt" } else { "$target\notes.txt" }
    Check ((Test-Path -LiteralPath $written) -and [IO.File]::ReadAllText($written) -eq 'mine') "concurrent write lost: $failure"
    Check ($failure.Contains($target) -and (Test-Path "$target\new")) "expected untouched target and recovery location: $failure"
    if ($case -in 'alternateWrite','newWrite') { return }
  }
  if ($mode -eq 'original') {
    Check (Test-Path "$repo\restore-safety") "no journal: $failure"
    $journal = Read-DataSafeJson (Get-ChildItem "$repo\restore-safety" -Recurse -Filter restore-journal.json).FullName
    $safe = $journal.safetyCopyPath
    if ($case -notin 'lost','corrupt') {
      $saved = if ($single) { $safe } else { "$safe\a.txt" }
      Check ([IO.File]::ReadAllText($saved) -eq 'BBBB') 'wrong safety bytes'
    }
  }
  if ($fault) {
    Check ($failure -ne '') 'fault reported success'
    if ($case -in 'rollback','skip') {
      Check ($journal.state -eq 'rolled-back') $failure
      Check ([IO.File]::ReadAllText("$current\a.txt") -eq 'BBBB' -and !(Test-Path "$current\new")) 'rollback incomplete'
    } else {
      Check ($journal.state -eq 'rollback-failed' -and $failure.Contains($safe)) $failure
      if ($case -in 'lost','partial','corrupt','linked') {
        Check ([IO.File]::ReadAllText("$current\a.txt") -eq 'AAAA' -and (Test-Path "$current\new")) 'unsafe mirror attempted'
      }
    }
    return
  }
  Check (!$failure) $failure
  $result = ($output -match '^__OB_RESULT__:' -replace '^__OB_RESULT__:','') | ConvertFrom-Json
  if ($mode -eq 'alternate') {
    Check ([IO.File]::ReadAllText("$current\a.txt") -eq 'BBBB') 'alternate changed original'
    $current = "$root\alternate\current - Restored $name"
  } else { Check ($journal.state -eq 'completed') $journal.message }
  if ($case -ne 'empty') {
    if ($case -eq 'equal') { Check ([IO.File]::ReadAllText("$current\Count") -eq 'count') 'Count file lost' }
    Check ($single -or $mode -eq 'alternate' -or $result.conflictingFiles -eq 1) 'conflict missed'
    Check ([IO.File]::ReadAllText("$current\a.txt") -eq 'AAAA') 'restore reported success with wrong bytes'
    if (!$single) { Check ([IO.File]::ReadAllText("$current\new") -eq 'added') 'missing new file' }
  }
}

try {
  foreach ($scenario in 'liveDirectory','liveWrite','liveEdit','alternateWrite','newWrite','equal','linkedSafety','linked','near','file','alternate','missing','empty','skip','rollback','lost','partial','corrupt','badMirror','badBytes') {
    Run-Case $scenario
    Write-Output "Passed: $scenario"
  }
} finally {
  if ((Resolve-Path -LiteralPath $temp).ProviderPath -ne $ownedPath) { throw 'Unexpected test root' }
  Assert-DataSafeNoReparsePath $temp
  Remove-Item -LiteralPath $temp -Recurse -Force
}
