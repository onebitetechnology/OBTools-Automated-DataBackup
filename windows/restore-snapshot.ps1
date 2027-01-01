param(
  [Parameter(Mandatory = $true)]
  [string]$ConfigPath,
  [Parameter(Mandatory = $true)]
  [string]$StatusPath,
  [Parameter(Mandatory = $true)]
  [string]$SnapshotName,
  [Parameter(Mandatory = $true)]
  [string]$JobId,
  [Parameter(Mandatory = $true)]
  [ValidateSet("original", "alternate")]
  [string]$RestoreMode,
  [ValidateSet("plan", "restore")]
  [string]$Action = "restore",
  [string]$TargetPath = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$safetyModulePath = Join-Path $PSScriptRoot "DataSafe.Safety.ps1"
. $safetyModulePath

function Expand-WindowsPath([string]$Value) {
  [Environment]::ExpandEnvironmentVariables($Value)
}

function Write-RestoreResult($Value) {
  Write-Output "__OB_RESULT__:$(($Value | ConvertTo-Json -Depth 8 -Compress))"
}

function Assert-SafeSnapshotName([string]$Value) {
  if ($Value -notmatch '^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$') {
    throw "The selected snapshot name is not valid."
  }
}

function Assert-SafeRestoreTarget([string]$DestinationPath, [string]$ItemType) {
  if ([string]::IsNullOrWhiteSpace($DestinationPath)) {
    throw "DataSafe could not resolve a restore location for this backup item."
  }

  $fullPath = [System.IO.Path]::GetFullPath($DestinationPath)
  $rootPath = [System.IO.Path]::GetPathRoot($fullPath)
  $normalizedFullPath = $fullPath -replace '\\+$', ''
  $normalizedRootPath = $rootPath -replace '\\+$', ''
  if ($ItemType -eq "folder" -and $normalizedFullPath -eq $normalizedRootPath) {
    throw "DataSafe will not restore a folder directly onto the root of a drive. Choose another restore folder."
  }
}

function Get-SafeBackupSegment([string]$Value, [string]$Fallback = "Item") {
  $segment = if ([string]::IsNullOrWhiteSpace($Value)) { $Fallback } else { $Value }
  $segment = ($segment -replace '\.[^./\\]+$', '')
  $segment = ($segment -replace '[^a-zA-Z0-9 _-]', '-').Trim()
  if ([string]::IsNullOrWhiteSpace($segment)) {
    return $Fallback
  }

  return $segment
}

function Get-BackupDestinationSegments($Job) {
  $relativeDestination = @(Get-DataSafeProperty $Job "relativeDestination" @())
  if ($relativeDestination.Count -gt 0) {
    $segments = @($relativeDestination | Where-Object { -not [string]::IsNullOrWhiteSpace("$_") } | ForEach-Object {
      Get-SafeBackupSegment "$_"
    })
    if ($segments.Count -gt 0) {
      return @($segments)
    }
  }

  $destinationKey = "$(Get-DataSafeProperty $Job 'backupDestinationKey' '')"
  if (-not [string]::IsNullOrWhiteSpace($destinationKey)) {
    return @(Get-SafeBackupSegment $destinationKey)
  }

  $name = "$(Get-DataSafeProperty $Job 'name' '')"
  $id = "$(Get-DataSafeProperty $Job 'id' '')"
  return @(Get-SafeBackupSegment $name (Get-SafeBackupSegment $id "Item"))
}

function Get-BackupItemRoot($Job, [string]$SnapshotRoot) {
  $destination = $SnapshotRoot
  foreach ($segment in @(Get-BackupDestinationSegments $Job)) {
    $destination = Join-Path $destination $segment
  }

  return $destination
}

function Get-RunningProcessNames($Job) {
  $requested = @(Get-DataSafeProperty $Job "processNames" @() | Where-Object {
    -not [string]::IsNullOrWhiteSpace("$_")
  })
  if ($requested.Count -eq 0) {
    return @()
  }

  $running = @()
  foreach ($processName in $requested) {
    if (@(Get-Process -Name $processName -ErrorAction SilentlyContinue).Count -gt 0) {
      $running += $processName
    }
  }

  return @($running | Select-Object -Unique)
}

function Get-SourceFile($BackupItemRoot) {
  $sourceFile = Get-DataSafeFileEntry $BackupItemRoot
  if ($null -ne $sourceFile) {
    return $sourceFile
  }

  return Get-DataSafeFileEntries -RootPath $BackupItemRoot -RequireComplete |
    Select-Object -First 1
}

function Get-UniqueAlternateTarget($Job, [string]$ChosenTarget, [string]$Snapshot) {
  if ([string]::IsNullOrWhiteSpace($ChosenTarget)) {
    throw "Choose a restore folder before restoring to another location."
  }

  $originalSourcePath = "$(Get-DataSafeProperty $Job 'sourcePath' '')"
  if ([string]::IsNullOrWhiteSpace($originalSourcePath)) {
    $originalSourcePath = "$(Get-DataSafeProperty $Job 'path' '')"
  }
  $sourceLeaf = Split-Path -Leaf (Expand-WindowsPath $originalSourcePath)
  if ([string]::IsNullOrWhiteSpace($sourceLeaf)) {
    $sourceLeaf = Get-SafeBackupSegment "$(Get-DataSafeProperty $Job 'name' 'Restored Item')" "Restored Item"
  }

  $candidate = Join-Path $ChosenTarget "$sourceLeaf - Restored $Snapshot"
  $counter = 2
  while ((Test-DataSafeFile $candidate) -or (Test-DataSafeDirectory $candidate)) {
    $candidate = Join-Path $ChosenTarget "$sourceLeaf - Restored $Snapshot ($counter)"
    $counter += 1
  }

  return $candidate
}

function Get-RestoreTarget($Job, [string]$Mode, [string]$ChosenTarget, [string]$Snapshot) {
  if ($Mode -eq "alternate") {
    return Get-UniqueAlternateTarget $Job $ChosenTarget $Snapshot
  }

  return Expand-WindowsPath "$(Get-DataSafeProperty $Job 'path' '')"
}

function Invoke-CheckedRobocopy($Arguments, [string]$FailureMessage) {
  $output = @(robocopy @Arguments 2>&1)
  if ($LASTEXITCODE -lt 8) {
    return
  }

  $detail = $output |
    ForEach-Object { "$_".Trim() } |
    Where-Object {
      $_ -and (
        $_ -match 'ERROR' -or
        $_ -match 'Access is denied' -or
        $_ -match 'cannot access the file' -or
        $_ -match 'used by another process' -or
        $_ -match 'not enough space'
      )
    } |
    Select-Object -First 1

  if ($detail) {
    throw "$FailureMessage $detail"
  }

  throw $FailureMessage
}

function Copy-RestoreFolder([string]$SourcePath, [string]$DestinationPath, [switch]$Mirror) {
  New-Item -ItemType Directory -Force -Path $DestinationPath | Out-Null
  $copyMode = if ($Mirror) { "/MIR" } else { "/E" }
  Invoke-CheckedRobocopy -Arguments @($SourcePath, $DestinationPath, $copyMode, "/IS", "/IT", "/IM", "/R:1", "/W:1", "/XJ") -FailureMessage "Some files could not be copied. Close related apps and try again."
}

function Copy-RestoreFile([string]$SourceFile, [string]$DestinationPath) {
  Copy-DataSafeFile -SourcePath $SourceFile -DestinationPath $DestinationPath
}

function Get-FileMap([string]$RootPath, [bool]$IsFolder, [hashtable]$DirectoryPaths) {
  $map = @{}
  Assert-DataSafeNoReparsePath $RootPath

  if (-not $IsFolder) {
    $item = Get-DataSafeFileEntry $RootPath
    if ($null -eq $item) { throw "Required file is missing: $RootPath" }
    $map[""] = $item
    return $map
  }

  foreach ($file in @(Get-DataSafeFileEntries -RootPath $RootPath -RequireComplete -DirectoryPaths $DirectoryPaths)) {
    $map.Add((Get-DataSafeRelativePath $RootPath $file.FullName), $file)
  }
  return $map
}

function Get-RestorePlan(
  [string]$SourcePath,
  [string]$RestoreTarget,
  [bool]$IsFolder,
  [string]$Mode,
  [string]$BaseRoot,
  [string]$SafetyPath,
  $SnapshotJob,
  [hashtable]$DirectoryPaths
) {
  $sourceMap = Get-FileMap $SourcePath $IsFolder $DirectoryPaths
  $newFiles = 0
  $identicalFiles = 0
  $conflictingFiles = 0
  $newerCurrentFiles = 0
  $sourceBytes = [int64]0

  foreach ($relativePath in $sourceMap.psbase.Keys) {
    $sourceFile = $sourceMap[$relativePath]
    $sourceBytes += [int64]$sourceFile.Length
    $targetFilePath = if ($IsFolder) { Join-Path $RestoreTarget $relativePath } else { $RestoreTarget }
    $targetFile = Get-DataSafeFileEntry $targetFilePath
    if ($null -eq $targetFile) {
      $newFiles += 1
      continue
    }

    $sameLength = [int64]$sourceFile.Length -eq [int64]$targetFile.Length
    $sameHash = $false
    if ($sameLength) {
      $sourceHash = Get-DataSafeSha256 -Path $sourceFile.FullName
      $targetHash = Get-DataSafeSha256 -Path $targetFile.FullName
      $sameHash = $sourceHash -eq $targetHash
    }

    if ($sameHash) {
      $identicalFiles += 1
      continue
    }

    $conflictingFiles += 1
    if ($targetFile.LastWriteTimeUtc -gt $sourceFile.LastWriteTimeUtc) {
      $newerCurrentFiles += 1
    }
  }

  $safetyCopyRequired = $Mode -eq "original" -and ((Test-DataSafeFile $RestoreTarget) -or (Test-DataSafeDirectory $RestoreTarget))
  $safetyCopyBytes = if ($safetyCopyRequired) { Get-DataSafePathSize $RestoreTarget } else { [int64]0 }
  $freeBytes = Get-DataSafeFreeBytes $BaseRoot
  $safetyReserve = if ($safetyCopyRequired) {
    [Math]::Max([int64]($safetyCopyBytes * 0.10), [int64](256MB))
  } else {
    [int64]0
  }

  return [PSCustomObject]@{
    snapshotName = $SnapshotName
    jobId = $JobId
    jobName = "$(Get-DataSafeProperty $SnapshotJob 'name' 'Backup item')"
    mode = $Mode
    targetPath = $RestoreTarget
    sourceFiles = $sourceMap.psbase.Count
    sourceBytes = $sourceBytes
    newFiles = $newFiles
    identicalFiles = $identicalFiles
    conflictingFiles = $conflictingFiles
    newerCurrentFiles = $newerCurrentFiles
    safetyCopyRequired = $safetyCopyRequired
    safetyCopyBytes = $safetyCopyBytes
    safetyCopyPath = if ($safetyCopyRequired) { $SafetyPath } else { $null }
    freeBytes = $freeBytes
    enoughSpaceForSafetyCopy = -not $safetyCopyRequired -or $freeBytes -ge ($safetyCopyBytes + $safetyReserve)
  }
}

function Assert-SafetyCopyCapacity($Plan) {
  if ($Plan.safetyCopyRequired -and -not $Plan.enoughSpaceForSafetyCopy) {
    $neededGb = [Math]::Ceiling(($Plan.safetyCopyBytes + [Math]::Max([int64]($Plan.safetyCopyBytes * 0.10), [int64](256MB))) / 1GB * 10) / 10
    $freeGb = [Math]::Floor($Plan.freeBytes / 1GB * 10) / 10
    throw "DataSafe needs about $neededGb GB of free backup-drive space to protect the current files before restoring, but only $freeGb GB is available."
  }
}

function Get-SafetyInventory([string]$SourcePath, [bool]$IsFolder, [hashtable]$DirectoryPaths) {
  $inventory = Get-FileMap $SourcePath $IsFolder $DirectoryPaths
  foreach ($file in $inventory.psbase.Values) {
    $file | Add-Member -NotePropertyName sha256 -NotePropertyValue (Get-DataSafeSha256 $file.FullName)
  }
  return $inventory
}

function Assert-CopyMatches([string]$DestinationPath, [bool]$IsFolder, [hashtable]$Expected, [switch]$Exact) {
  $actual = Get-FileMap $DestinationPath $IsFolder
  if ($Exact -and $actual.psbase.Count -ne $Expected.psbase.Count) {
    throw "Unexpected file set at $DestinationPath."
  }
  foreach ($relativePath in $Expected.psbase.Keys) {
    $sourceFile = $Expected[$relativePath]
    $destinationFile = $actual[$relativePath]
    if ($null -eq $destinationFile) {
      throw "Missing file at $DestinationPath : $relativePath."
    }

    if ([int64]$sourceFile.Length -ne [int64]$destinationFile.Length) {
      throw "Size mismatch at $DestinationPath : $relativePath."
    }

    $destinationHash = Get-DataSafeSha256 -Path $destinationFile.FullName
    if ($sourceFile.sha256 -ne $destinationHash) {
      throw "Checksum verification failed at $DestinationPath : $relativePath."
    }
  }
}

function Assert-RecoveryTarget([string]$Path, [bool]$IsFolder, [hashtable]$Original, [hashtable]$Expected, [hashtable]$KnownDirectories) {
  # A partial forward copy can leave either version, but never a third one.
  $directories = @{}
  $live = Get-FileMap $Path $IsFolder $directories
  foreach ($relative in $directories.psbase.Keys) {
    if (!$KnownDirectories.ContainsKey($relative)) { throw "Unexpected directory at $Path : $relative" }
  }
  foreach ($relative in $live.psbase.Keys) {
    $file = $live[$relative]
    $hash = Get-DataSafeSha256 $file.FullName
    $matched = $false
    foreach ($candidate in @($Original[$relative], $Expected[$relative])) {
      if ($null -ne $candidate -and $file.Length -eq $candidate.Length -and $hash -eq $candidate.sha256) {
        $matched = $true
        break
      }
    }
    if (!$matched) { throw "Unexpected or changed file at $($file.FullName)" }
  }
}

function Update-RestoreJournal([string]$JournalPath, $Journal, [string]$State, [string]$Message) {
  $Journal.state = $State
  $Journal.message = $Message
  $Journal.updatedAt = (Get-Date).ToString("o")
  Write-DataSafeJson $JournalPath $Journal
}

$config = Read-DataSafeJson $ConfigPath
$status = Read-DataSafeJson $StatusPath
$operationLock = $null
try {
  Assert-SafeSnapshotName $SnapshotName
  $activeJobMatches = @($config.jobs | Where-Object { $_.id -eq $JobId } | Select-Object -First 1)
  $activeJob = if ($activeJobMatches.Count -gt 0) { $activeJobMatches[0] } else { $null }

  if ($Action -eq "restore") {
    $operationLock = Acquire-DataSafeOperationLock "$StatusPath.lock"
  }

  $baseRoot = Get-DataSafeBaseRoot $config
  $null = Assert-DataSafeDestinationIdentity -BaseRoot $baseRoot -Config $config -Status $status
  $snapshotRoot = Join-Path (Join-Path $baseRoot "snapshots") $SnapshotName
  $completedSnapshot = Get-DataSafeCompletedSnapshot $snapshotRoot
  if ($null -eq $completedSnapshot) {
    throw "The selected snapshot is incomplete or its completion record is invalid. DataSafe will not restore from it."
  }

  $snapshotJob = Get-DataSafeSnapshotJob -Snapshot $completedSnapshot -JobId $JobId
  $canRestoreToOriginal = Test-DataSafeSnapshotJobMatchesActiveJob -SnapshotJob $snapshotJob -ActiveJob $activeJob
  if ($RestoreMode -eq "original" -and -not $canRestoreToOriginal) {
    throw "This backup item's current source path has changed or is no longer configured. To protect current data, restore this snapshot to a separate folder instead."
  }

  $restoreJob = if ($RestoreMode -eq "original") { $activeJob } else { $snapshotJob }
  $runningProcesses = @(Get-RunningProcessNames $snapshotJob)
  if ($runningProcesses.Count -gt 0) {
    $sourceKind = "$(Get-DataSafeProperty $snapshotJob 'sourceKind' '')"
    $appLabel = if ($sourceKind -eq "browser") { "browser" } elseif ($sourceKind -eq "email") { "email app" } else { "app" }
    throw "Close the related $appLabel before restoring this data: $($runningProcesses -join ', ')."
  }

  $backupItemRoot = Get-BackupItemRoot $snapshotJob $snapshotRoot
  if (-not (Test-Path -LiteralPath $backupItemRoot)) {
    throw "That backup item is not available in the selected snapshot. It may have been removed or the backup drive was changed after this snapshot completed."
  }

  $isFolder = "$(Get-DataSafeProperty $snapshotJob 'type' 'folder')" -eq "folder"
  $sourcePath = $backupItemRoot
  if (-not $isFolder) {
    $sourceFile = Get-SourceFile $backupItemRoot
    if ($null -eq $sourceFile) {
      throw "The selected snapshot does not contain a restorable file for this backup item."
    }
    $sourcePath = $sourceFile.FullName
  }

  $integrityPrefix = @(Get-BackupDestinationSegments $snapshotJob) -join '\'
  $verified = @{}
  $null = Test-DataSafeIntegrityIndex -SnapshotPath $snapshotRoot -RelativePrefix $integrityPrefix -VerifiedEntries $verified -AllowEmptyFolder:$isFolder
  $expected = @{}
  if ($isFolder) {
    foreach ($key in $verified.psbase.Keys) {
      $expected.Add($key.Substring($integrityPrefix.Length + 1), $verified[$key])
    }
  } else {
    $key = Get-DataSafeRelativePath $snapshotRoot $sourcePath
    if ($verified.psbase.Count -ne 1 -or !$verified.ContainsKey($key)) {
      throw "The selected file does not match a unique integrity record."
    }
    $expected[""] = $verified[$key]
  }

if ($RestoreMode -eq "alternate") {
  $originalSourcePath = "$(Get-DataSafeProperty $snapshotJob 'sourcePath' '')"
  if ([string]::IsNullOrWhiteSpace($originalSourcePath) -and $activeJob) {
    $originalSourcePath = "$(Get-DataSafeProperty $activeJob 'path' '')"
  }
  Assert-DataSafeAlternateRestoreTarget -ChosenTarget $TargetPath -BaseRoot $baseRoot -SnapshotRoot $snapshotRoot -OriginalSourcePath $originalSourcePath
}

$restoreTarget = Get-RestoreTarget $restoreJob $RestoreMode $TargetPath $SnapshotName
Assert-SafeRestoreTarget $restoreTarget "$(Get-DataSafeProperty $snapshotJob 'type' 'folder')"
Assert-DataSafeNoReparsePath $restoreTarget
$restoreJobSegment = Get-SafeBackupSegment "$(Get-DataSafeProperty $snapshotJob 'name' 'Item')"
$restoreId = "$(Get-Date -Format 'yyyyMMdd-HHmmss')-$([guid]::NewGuid().ToString('N').Substring(0, 8))-$restoreJobSegment"
$safetyRoot = Join-Path (Join-Path $baseRoot "restore-safety") $restoreId
$safetyOriginal = Join-Path $safetyRoot "original"
$knownDirectories = @{}
$original = @{}
$plan = Get-RestorePlan -SourcePath $sourcePath -RestoreTarget $restoreTarget -IsFolder $isFolder -Mode $RestoreMode -BaseRoot $baseRoot -SafetyPath $safetyOriginal -SnapshotJob $snapshotJob -DirectoryPaths $knownDirectories

if ($Action -eq "plan") {
  Write-RestoreResult $plan
  Write-Output "Restore plan prepared."
  exit 0
}

Assert-SafetyCopyCapacity $plan
if ($plan.safetyCopyRequired) {
  Test-DataSafeMediaReadWrite $baseRoot
}
$journalPath = Join-Path $safetyRoot "restore-journal.json"
$journal = [PSCustomObject]@{
  formatVersion = 1
  restoreId = $restoreId
  snapshotName = $SnapshotName
  jobId = $JobId
  jobName = "$(Get-DataSafeProperty $snapshotJob 'name' 'Backup item')"
  mode = $RestoreMode
  targetPath = $restoreTarget
  safetyCopyPath = if ($plan.safetyCopyRequired) { $safetyOriginal } else { $null }
  startedAt = (Get-Date).ToString("o")
  updatedAt = (Get-Date).ToString("o")
  state = "preparing"
  message = "Preparing restore."
  conflictReport = [PSCustomObject]@{
    newFiles = $plan.newFiles
    identicalFiles = $plan.identicalFiles
    conflictingFiles = $plan.conflictingFiles
    newerCurrentFiles = $plan.newerCurrentFiles
  }
}

if ($plan.safetyCopyRequired) {
  Assert-DataSafeNoReparsePath $safetyOriginal
  New-Item -ItemType Directory -Force -Path $safetyRoot | Out-Null
  Write-DataSafeJson $journalPath $journal
  Update-RestoreJournal $journalPath $journal "copying-safety" "Copying current files to the backup drive before restore."
  try {
    $original = Get-SafetyInventory $restoreTarget $isFolder $knownDirectories
    if ($isFolder) {
      Copy-RestoreFolder $restoreTarget $safetyOriginal
    } else {
      Copy-RestoreFile $restoreTarget $safetyOriginal
    }
    Assert-CopyMatches $safetyOriginal $isFolder $original -Exact
    Assert-CopyMatches $restoreTarget $isFolder $original -Exact
  } catch {
    throw "Restore stopped before changing current files. Safety copy not verified at $safetyOriginal. $($_.Exception.Message)"
  }
  Update-RestoreJournal $journalPath $journal "safety-verified" "The current files were copied and checksum verified."
}

try {
  if ($plan.safetyCopyRequired) {
    Update-RestoreJournal $journalPath $journal "restoring" "Restoring the selected snapshot to the original location."
  }

  if ($isFolder) {
    Copy-RestoreFolder $sourcePath $restoreTarget
  } else {
    Copy-RestoreFile $sourcePath $restoreTarget
  }
  Assert-CopyMatches $restoreTarget $isFolder $expected

  if ($plan.safetyCopyRequired) {
    Update-RestoreJournal $journalPath $journal "completed" "Restore completed. The verified safety copy was retained."
  }
} catch {
  $restoreError = if ($_.Exception -and $_.Exception.Message) { $_.Exception.Message } else { "$_" }

  try {
    if ($plan.safetyCopyRequired) {
      Update-RestoreJournal $journalPath $journal "rolling-back" "The restore failed. DataSafe is putting the safety copy back."
      Assert-CopyMatches $safetyOriginal $isFolder $original -Exact
      Assert-RecoveryTarget $restoreTarget $isFolder $original $expected $knownDirectories
      if ($isFolder) {
        Copy-RestoreFolder $safetyOriginal $restoreTarget -Mirror
      } else {
        Copy-RestoreFile $safetyOriginal $restoreTarget
      }
      Assert-CopyMatches $restoreTarget $isFolder $original -Exact
      Update-RestoreJournal $journalPath $journal "rolled-back" "The restore failed, and the original files were restored from the safety copy."
    } else {
      Assert-RecoveryTarget $restoreTarget $isFolder $original $expected $knownDirectories
      Remove-DataSafePath $restoreTarget
    }
  } catch {
    $rollbackError = if ($_.Exception -and $_.Exception.Message) { $_.Exception.Message } else { "$_" }
    if (!$plan.safetyCopyRequired) {
      throw "Restore and cleanup failed at $restoreTarget. $restoreError $rollbackError"
    }
    $message = "Restore and rollback failed. Do not change $restoreTarget. Safety copy location (may be missing or damaged): $safetyOriginal. Restore error: $restoreError Rollback error: $rollbackError"
    try {
      Update-RestoreJournal $journalPath $journal "rollback-failed" $message
    } catch {
      throw "$message Journal update failed: $($_.Exception.Message)"
    }
    throw $message
  }

  if (!$plan.safetyCopyRequired) {
    throw "The restore failed. DataSafe removed the incomplete restore at $restoreTarget. $restoreError"
  }
  throw "The restore failed, but DataSafe put the original files back. $restoreError"
}

$result = [PSCustomObject]@{
  snapshotName = $SnapshotName
  jobId = $JobId
  mode = $RestoreMode
  targetPath = $restoreTarget
  safetyCopyPath = if ($plan.safetyCopyRequired) { $safetyOriginal } else { $null }
  journalPath = if ($plan.safetyCopyRequired) { $journalPath } else { $null }
  conflictingFiles = $plan.conflictingFiles
  newerCurrentFiles = $plan.newerCurrentFiles
}
Write-RestoreResult $result
Write-Output "Restore completed to $restoreTarget"
} finally {
  if ($operationLock) {
    Release-DataSafeOperationLock $operationLock "$StatusPath.lock"
  }
}
