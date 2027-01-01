Set-StrictMode -Version Latest

function Expand-WindowsPath([string]$Value) {
  [Environment]::ExpandEnvironmentVariables($Value)
}

function Test-TruthyJobProperty($Job, [string]$PropertyName) {
  if ($null -eq $Job.PSObject.Properties[$PropertyName]) {
    return $false
  }

  $value = $Job.$PropertyName
  if ($value -is [bool]) {
    return $value
  }

  return "$value".ToLowerInvariant() -eq "true"
}

function Resolve-KnownFolderPath($Job, [string]$FallbackPath) {
  if ($null -eq $Job.PSObject.Properties["windowsKnownFolder"] -or [string]::IsNullOrWhiteSpace("$($Job.windowsKnownFolder)")) {
    return $FallbackPath
  }

  $knownFolder = "$($Job.windowsKnownFolder)"
  try {
    $resolvedPath = switch ($knownFolder) {
      "Desktop" { [System.Environment]::GetFolderPath([System.Environment+SpecialFolder]::DesktopDirectory) }
      "MyDocuments" { [System.Environment]::GetFolderPath([System.Environment+SpecialFolder]::MyDocuments) }
      "MyPictures" { [System.Environment]::GetFolderPath([System.Environment+SpecialFolder]::MyPictures) }
      default { "" }
    }

    # Windows can report an absent Public Desktop as the known desktop folder.
    if (-not [string]::IsNullOrWhiteSpace($resolvedPath) -and (Test-Path -LiteralPath $resolvedPath)) {
      return $resolvedPath
    }

    return $FallbackPath
  } catch {
    return $FallbackPath
  }
}

function Resolve-JobSourcePath($Job) {
  $fallbackPath = Expand-WindowsPath $Job.path
  $resolvedPath = Resolve-KnownFolderPath $Job $fallbackPath
  if ([string]::IsNullOrWhiteSpace($resolvedPath)) {
    return $fallbackPath
  }

  return $resolvedPath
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
  if ($null -ne $Job.PSObject.Properties["relativeDestination"] -and $Job.relativeDestination) {
    $segments = @($Job.relativeDestination | Where-Object { -not [string]::IsNullOrWhiteSpace("$_") } | ForEach-Object {
      Get-SafeBackupSegment "$_"
    })

    if ($segments.Count -gt 0) {
      return @($segments)
    }
  }

  if ($null -ne $Job.PSObject.Properties["backupDestinationKey"] -and -not [string]::IsNullOrWhiteSpace($Job.backupDestinationKey)) {
    return @(Get-SafeBackupSegment "$($Job.backupDestinationKey)")
  }

  $name = if ($null -ne $Job.PSObject.Properties["name"]) { "$($Job.name)" } else { "" }
  $id = if ($null -ne $Job.PSObject.Properties["id"]) { "$($Job.id)" } else { "" }
  return @(Get-SafeBackupSegment $name (Get-SafeBackupSegment $id "Item"))
}

function Test-BackupJobPlan($Jobs, [switch]$Incremental) {
  $sourceOwners = @{}
  $destinationOwners = @{}
  if (@($Jobs).Count -eq 0) {
    throw "Turn on at least one backup item before running a backup."
  }

  foreach ($job in @($Jobs)) {
    $name = if ($job.name) { "$($job.name)" } else { "Unnamed backup item" }
    $rawPath = if ($null -ne $job.PSObject.Properties["path"]) { "$($job.path)" } else { "" }
    if ([string]::IsNullOrWhiteSpace($rawPath)) {
      throw "$name needs a Windows path before it can be backed up."
    }

    $source = Resolve-JobSourcePath $job
    if ($Incremental) { $source = [IO.Path]::GetFullPath($source) }
    $sourceKey = ($source -replace '\\+$', '').ToLowerInvariant()
    if ($sourceOwners.ContainsKey($sourceKey)) {
      throw "$name points to the same source as $($sourceOwners[$sourceKey]). Remove the duplicate or choose a different path."
    }
    if ($Incremental) {
      foreach ($other in $sourceOwners.Keys) {
        if ($sourceKey.StartsWith($other + '\', [StringComparison]::OrdinalIgnoreCase) -or
            $other.StartsWith($sourceKey + '\', [StringComparison]::OrdinalIgnoreCase)) {
          throw "$name and $($sourceOwners[$other]) overlap. Remove or disable one selection before running an incremental backup."
        }
      }
    }
    $sourceOwners[$sourceKey] = $name

    $destinationKey = (@(Get-BackupDestinationSegments $job) -join '\').ToLowerInvariant()
    if ($destinationOwners.ContainsKey($destinationKey)) {
      throw "$name would write to the same backup folder as $($destinationOwners[$destinationKey]). Rename one item or remove the duplicate before running backup."
    }
    $destinationOwners[$destinationKey] = $name
  }
}

function Resolve-DataSafeIncrementalJobs($Config) {
  $jobs = @($Config.jobs | Where-Object { $_.enabled })
  Test-BackupJobPlan $jobs -Incremental
  $resolvedJobs = @(foreach ($job in $jobs) {
    # The manifest intentionally has no overlay/precedence semantics. Refuse
    # legacy merged sources explicitly; never quietly leave Public data out.
    if (-not [string]::IsNullOrWhiteSpace("$(Get-DataSafeProperty $job 'includePublicFolder' '')") -or
        (Test-TruthyJobProperty $job 'includePublicDesktop')) {
      throw 'Development incremental format does not support merged Public-folder jobs. Use the legacy backup format for this configuration.'
    }
    [PSCustomObject]@{ id=$job.id; path=(Resolve-JobSourcePath $job); relativeDestination=@(Get-BackupDestinationSegments $job) }
  })
  return $resolvedJobs
}

function Test-DataSafeReplacementMedia([string]$DriveType,[object[]]$Disks) {
  # External USB disks can report Fixed. Never accept an internal/system disk.
  return $DriveType -eq 'Removable' -or ($DriveType -eq 'Fixed' -and $Disks.Count -eq 1 -and
    $Disks[0].BusType -eq 'USB' -and $Disks[0].IsSystem -eq $false -and $Disks[0].IsBoot -eq $false)
}

function Get-DataSafeReplacementMedia([string]$Root) {
  if ($Root -cnotmatch '\A[A-Z]:\\\z') { throw 'Choose a drive root.' }
  $drive=[IO.DriveInfo]::new($Root)
  if (!$drive.IsReady) { throw 'Drive is disconnected.' }
  $disks=@()
  if ($drive.DriveType -eq 'Fixed') {
    $disks=@(Get-Partition -DriveLetter $Root[0] -ErrorAction Stop | Get-Disk -ErrorAction Stop)
  }
  if (!(Test-DataSafeReplacementMedia $drive.DriveType $disks)) { throw 'Choose a removable backup drive.' }
  [PSCustomObject]@{Label=$drive.VolumeLabel;VolumeUniqueId=(Get-DataSafeAppVolumeUniqueId $Root)}
}

function Get-DataSafeReplacementPreview($Config,[string]$ConfigPath) {
  $destination=Get-DataSafeAppDestinationRecord $Config
  if ($destination.mode -cne 'driveLetter' -or $destination.driveLetter -cnotmatch '\A[A-Z]\z' -or
      $destination.selectedPath -cne ($destination.driveLetter+':\')) { throw 'Choose a drive root.' }
  $root=Resolve-DataSafeDestination $destination
  $media=Get-DataSafeReplacementMedia $root
  $destination | Add-Member volumeUniqueId $media.VolumeUniqueId -Force
  $cap=Get-DataSafeDestinationCapabilities $root
  if (!$cap.Supported) { throw 'Unsupported destination.' }
  $jobs=@(Resolve-DataSafeIncrementalJobs $Config)
  $evidence=@(Get-DataSafeSourceEvidence $jobs)
  if ($evidence.Count -ne $jobs.Count -or $media.VolumeUniqueId -in $evidence.volumeId) {
    throw 'Sources must be on identifiable, separate volumes.'
  }
  $current=New-DataSafeSourceManifest $jobs -ApplyWorkerExclusions
  $catalog=(Get-DataSafeAppCatalog $Config $ConfigPath).Catalog
  $segment=ConvertTo-DataSafeComputerSegment (Get-DataSafeProperty $Config 'computerName' $env:COMPUTERNAME)
  $own=@($catalog.repositories | Where-Object { $_.ownedByCurrentComputer })
  if ($own.Count -eq 1) { $segment=$own[0].folderName }
  $estimateRoot=Join-Path (Join-Path $root 'DataSafe Backups') $segment
  $free=Get-DataSafeFreeBytes $root
  $estimate=New-DataSafeIncrementalPlan $null $null $current $cap $free -SourceEvidence $evidence -EstimateRoot $estimateRoot
  $digest=Get-DataSafeAppOpaqueId (ConvertTo-Json ([ordered]@{roots=$evidence;sources=$current.sources;entries=$current.entries}) -Compress -Depth 20)
  $fresh=(Get-DataSafeAppCatalog $Config $ConfigPath).Catalog
  $before=$catalog | Select-Object -Property * -ExcludeProperty checkedAtUtc
  $after=$fresh | Select-Object -Property * -ExcludeProperty checkedAtUtc
  if ((ConvertTo-Json $before -Depth 32 -Compress) -cne (ConvertTo-Json $after -Depth 32 -Compress)) {
    throw 'Destination catalog changed during preview.'
  }
  $free=Get-DataSafeFreeBytes $root
  if ($media.VolumeUniqueId -ine (Get-DataSafeAppVolumeUniqueId $root)) { throw 'Drive changed during preview.' }
  [PSCustomObject]@{catalog=$fresh;label=$media.Label;volumeUniqueId=$media.VolumeUniqueId;segment=$segment
    capacityBytes=$cap.TotalBytes;freeBytes=$free;requiredBytes=$estimate.PeakRequiredBytes;sourceDigest=$digest;fileSystem=$cap.FileSystem.ToUpperInvariant()}
}

function Get-DataSafeHistoryLabel($Transaction) {
  $folder = $Transaction.displayHistoryFolder
  if ($folder.Contains(' UTC')) { return $folder }
  # Keep the original on-disk name visible for Explorer and support.
  return (Get-DataSafeHistoryName $Transaction.previousBackupTimestamp) + ' (UTC folder: ' + $folder + ')'
}

# Shared discovery only. Keep the worker's qualified canonical-journal versus
# exact unpublished atomic-writer temporary distinction; never repair here.
function Get-DataSafePendingTransactionEvidence($Repository) {
  $pending = New-Object 'System.Collections.Generic.List[object]'
  $transactions = New-Object 'System.Collections.Generic.List[object]'
  $warnings = New-Object 'System.Collections.Generic.List[object]'
  try {
  $null = Read-DataSafeCurrentPointer $Repository
  foreach ($extended in [IO.Directory]::GetFileSystemEntries((ConvertTo-DataSafeExtendedPath $Repository.TransactionRoot))) {
    $path = ConvertFrom-DataSafeExtendedPath $extended
    Assert-DataSafeNoReparsePath $path
    $name = [IO.Path]::GetFileName($path)
    if ($name -cmatch '^\.(?:transaction|datasafe)-[0-9a-f]{32}\.tmp$' -and (Test-DataSafeFile $path)) {
      $warnings.Add([PSCustomObject]@{ Code='UnpublishedJournalTemporary'; Message="Unpublished journal temporary retained for review: $path" })
      continue
    }
    if ($name -notmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$' -or -not (Test-DataSafeFile $path)) {
      throw "DataSafe found an unknown transaction entry; review is required: $path"
    }
    $tx = Read-DataSafeTransaction $path
    $item = [PSCustomObject]@{ Transaction=$tx; Path=$path }
    $transactions.Add($item)
    $retainedStaging = Join-Path $Repository.StagingRoot $tx.transactionId
    Assert-DataSafeNoReparsePath $retainedStaging
    if ($tx.state -cnotin @('committed','rolledBack') -or
        (Test-DataSafeDirectory $retainedStaging) -or (Test-DataSafeFile $retainedStaging)) { $pending.Add($item) }
  }
  if ($pending.Count -gt 1) { throw 'DataSafe found multiple unresolved journals; review is required before another transaction.' }
  Assert-DataSafeHolding $Repository $(if ($pending.Count) { $pending[0].Transaction } else { $null })
  return [PSCustomObject]@{ Pending=@($pending.ToArray()); Transactions=@($transactions.ToArray()); Warnings=@($warnings.ToArray()) }
  } catch {
    # The former inline worker kept warnings already observed even when a later
    # entry blocked discovery. Preserve that evidence without swallowing error.
    $_.Exception.Data['DataSafePendingWarnings']=@($warnings.ToArray())
    throw
  }
}

function Get-DataSafeAppDestinationRecord($Config) {
  $property = $null
  if ($null -ne $Config) { $property = $Config.PSObject.Properties['destination'] }
  if ($null -eq $property) { return $null }
  # Validate the raw deserialized JSON container before any pipeline can
  # unwrap a one-item array. Only an absent property permits root fallback.
  $destination = $property.Value
  if ($destination -isnot [PSCustomObject]) { throw 'Backup destination must be an object.' }
  return $destination
}

function Get-DataSafeBackupFormat($Config) {
  $destination = Get-DataSafeAppDestinationRecord $Config
  $property = if ($null -ne $destination) { $destination.PSObject.Properties['backupFormatVersion'] } else { $null }
  if ($null -eq $property -and $null -ne $Config) { $property = $Config.PSObject.Properties['incrementalFormatVersion'] }
  if ($null -eq $property) { return 1 }
  # Inspect the raw property: the pipeline must not unwrap arrays or coerce
  # strings, booleans and null into supported numeric values.
  $value = $property.Value
  if (($value -isnot [byte] -and $value -isnot [sbyte] -and $value -isnot [int16] -and $value -isnot [uint16] -and
       $value -isnot [int] -and $value -isnot [uint32] -and $value -isnot [long] -and $value -isnot [uint64] -and
       $value -isnot [single] -and $value -isnot [double] -and $value -isnot [decimal]) -or $value -notin @(1,2)) {
    throw 'Unsupported backup format version; expected numeric 1 or 2.'
  }
  return [int]$value
}

function Test-DataSafeManualBetaConfig($Config) {
  $format = Get-DataSafeBackupFormat $Config
  $destination = Get-DataSafeAppDestinationRecord $Config
  # The root flag is retained for qualified engine fixtures, not app enrollment.
  return ($format -eq 2 -and $null -ne $destination -and $null -ne $destination.PSObject.Properties['backupFormatVersion'])
}

function Write-DataSafeManualBetaSkipped([string]$EntryPoint) {
  $result = [ordered]@{
    outcome='skipped'; backupFormatVersion=2; entryPoint=$EntryPoint
    reason='manual-only-beta'; message='Incremental beta is manual-only. This background action is unsupported and was skipped.'
  }
  Write-Output ('__OB_RESULT__:' + (ConvertTo-Json $result -Compress))
}

function Assert-DataSafeAppDestination($Config, [string]$ActualVolumeUniqueId, [bool]$ManualBetaRun, [bool]$ScheduledAppRun=$false) {
  $format = Get-DataSafeBackupFormat $Config
  $destination = Get-DataSafeAppDestinationRecord $Config
  if ($format -ne 2 -or $null -eq $destination -or $null -eq $destination.PSObject.Properties['backupFormatVersion']) { return }
  if (-not $ManualBetaRun -and -not $ScheduledAppRun) { throw 'Explicit incremental beta destinations require a manual app invocation.' }
  # Raw values must stay raw: the general pipeline getter unwraps singleton
  # arrays, which would let malformed JSON metadata impersonate a string.
  $id = $null
  if ($null -ne $destination.PSObject.Properties['id']) { $id = $destination.PSObject.Properties['id'].Value }
  $parsedId = [guid]::Empty
  if ($id -isnot [string] -or -not [guid]::TryParseExact($id, 'D', [ref]$parsedId) -or $parsedId -eq [guid]::Empty) {
    throw 'Incremental beta destination requires its destination-record UUID.'
  }
  $binding = $null
  if ($null -ne $destination.PSObject.Properties['volumeUniqueId']) { $binding = $destination.PSObject.Properties['volumeUniqueId'].Value }
  if ($binding -isnot [string] -or [string]::IsNullOrWhiteSpace($binding) -or
      [string]::IsNullOrWhiteSpace($ActualVolumeUniqueId) -or $binding -ine $ActualVolumeUniqueId) {
    throw 'Incremental beta destination volume identity is missing or does not match the resolved Windows volume.'
  }
  $confirmation = $null
  if ($null -ne $destination.PSObject.Properties['manualBetaConfirmedAt']) { $confirmation = $destination.PSObject.Properties['manualBetaConfirmedAt'].Value }
  $parsed = [datetime]::MinValue
  $patterns = @("yyyy-MM-dd'T'HH:mm:ss'Z'", "yyyy-MM-dd'T'HH:mm:ss.FFFFFFF'Z'")
  if ($confirmation -isnot [string] -or $confirmation -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$' -or
      -not [datetime]::TryParseExact($confirmation, [string[]]$patterns, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$parsed)) {
    throw 'Incremental beta destination requires an ISO UTC manualBetaConfirmedAt confirmation.'
  }
}

function Read-DataSafeScheduledRepository($Config,[string]$Snapshot,[string]$StatusFile,[string]$OperationId,[string]$IntentHash) {
  $local = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($StatusFile))
  $statePath = Join-Path $local 'backup-automation.json'
  $livePath = Join-Path $local 'config.json'
  foreach ($path in @($statePath,$livePath,$Snapshot,$StatusFile)) { Assert-DataSafeNoReparsePath $path }
  # Bind to the exact record approved in the serialized main process. Hash
  # and parse a single read: replacement between two reads must not qualify.
  if ($IntentHash -cnotmatch '^[0-9a-f]{64}$') { throw 'Scheduled intent digest is required.' }
  $bytes = [IO.File]::ReadAllBytes($statePath)
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $actual = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','') }
  finally { $sha.Dispose() }
  if ($actual -ine $IntentHash) { throw 'Scheduled intent changed.' }
  $json = [Text.Encoding]::UTF8.GetString($bytes)
  $state = if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) {
    ConvertFrom-Json -InputObject $json -DateKind String
  } else { ConvertFrom-Json -InputObject $json }
  $approval = $state.enrollment
  $pending = $state.journal.pending
  $status = Read-Json $StatusFile
  $clean = $status.appBackups.PSObject.Properties[$Config.destination.id].Value.lastClean
  if ($state.version -ne 1 -or $approval.enabled -isnot [bool] -or !$approval.enabled -or
      $state.checksum -isnot [string] -or $state.checksum -cnotmatch '^[0-9a-f]{64}$' -or
      $approval.destinationHash -isnot [string] -or $approval.destinationHash -cnotmatch '^[0-9a-f]{64}$' -or
      $pending.startedAt -isnot [string] -or $pending.startedAt -cnotmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$' -or
      $state.journal.attempts -notin @(1,2,3) -or $state.journal.receipts -isnot [array] -or
      $pending.operationId -isnot [string] -or $pending.operationId -cne $OperationId -or
      $pending.configHash -isnot [string] -or $pending.configHash -ine (Get-DataSafeSha256 $Snapshot) -or
      $state.journal.slotId -cnotmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d$' -or
      $state.journal.slotId.Substring(11) -cne $approval.schedule.time -or
      $approval.schedule.frequency -cnotin @('daily','weekly') -or
      $approval.destinationId -cne $Config.destination.id -or $approval.volumeUniqueId -cne $Config.destination.volumeUniqueId -or
      $pending.priorTransactionId -cne $clean.transactionId -or $pending.priorManifestId -cne $clean.currentManifestId -or
      !$clean.verifiedAt -or (ConvertTo-Json (Read-Json $livePath) -Depth 100 -Compress) -cne (ConvertTo-Json $Config -Depth 100 -Compress)) {
    throw 'Scheduled authorization or configuration changed.'
  }
  foreach ($name in @('destinationId','computerId','folderName','volumeUniqueId','sourceFingerprint')) {
    if ($approval.$name -isnot [string] -or !$approval.$name -or $approval.$name -cne $clean.$name) {
      throw 'Scheduled enrollment no longer matches verified evidence.'
    }
  }
  $view = Get-DataSafeAppCatalog $Config $livePath
  $catalog = $view.Catalog
  $own = @($catalog.repositories | Where-Object { $_.ownedByCurrentComputer })
  if ($catalog.state -cne 'committed' -or !$catalog.volumeMatch -or $catalog.warnings.Count -or
      $own.Count -ne 1 -or $own[0].state -cne 'committed' -or !$own[0].capabilities.manualBackup -or
      $own[0].computerId -cne $approval.computerId -or $own[0].folderName -cne $approval.folderName -or
      $own[0].currentTransactionId -cne $pending.priorTransactionId -or $own[0].currentManifestId -cne $pending.priorManifestId) {
    throw 'Scheduled repository is unavailable or changed.'
  }
  return Read-DataSafeRepository (Join-Path (Join-Path $view.DriveRoot 'DataSafe Backups') $own[0].folderName)
}

function Get-DataSafeAppVolumeUniqueId([string]$ResolvedPath) {
  # Ask Storage for the volume containing the resolved destination. A drive
  # letter/label or repository identity is not a physical-volume binding.
  $volumes = @(Get-Volume -FilePath $ResolvedPath -ErrorAction Stop)
  if ($volumes.Count -ne 1 -or [string]::IsNullOrWhiteSpace([string]$volumes[0].UniqueId)) {
    throw 'Cannot resolve a unique Windows destination volume identity.'
  }
  return [string]$volumes[0].UniqueId
}

function Get-DataSafeSourceEvidence($Jobs) {
  foreach ($job in $Jobs) {
    try {
      $id = Get-DataSafeManifestScalar $job 'id'
      $path = Get-DataSafeManifestScalar $job 'path'
      Assert-DataSafeManifestSourcePath $path
      if ($path -notmatch '^[a-zA-Z]:[\\/]') { continue }
      $root = [IO.Path]::GetFullPath($path)
      if ($root.Length -gt 3) { $root = $root.TrimEnd('\') }
      Assert-DataSafeNoReparsePath $root
      $volume = Get-DataSafeAppVolumeUniqueId $root
      if ($volume -isnot [string] -or [string]::IsNullOrWhiteSpace($volume)) { continue }
      [PSCustomObject][ordered]@{ sourceId=$id; root=$root; volumeId=$volume }
    } catch {
      # Identity is optional. Never substitute a drive letter or a label.
      continue
    }
  }
}

function Assert-DataSafeVerificationAuthority($Config,$Snapshot,$StatusFile,$Baseline,$Repository) {
  $local=[IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($StatusFile))
  $identity=Join-Path $local incremental-computer-id.json
  foreach ($path in @($identity,$StatusFile,$Snapshot,(Join-Path $local config.json))) { Assert-DataSafeNoReparsePath $path }
  $owner=Read-DataSafeRepositoryJson $identity
  Assert-DataSafeIdentitySchema $owner 1
  $dest=$Config.destination
  $root=Resolve-DataSafeDestination $dest
  Assert-DataSafeAppDestination $Config (Get-DataSafeAppVolumeUniqueId $root) $true
  $clean=(Read-Json $StatusFile).appBackups.PSObject.Properties[$dest.id].Value.lastClean
  if (!$clean.verifiedAt -or $clean.destinationId -cne $dest.id -or $dest.volumeUniqueId -cne $Baseline.volumeUniqueId -or
      $owner.computerId -cne $Baseline.computerId -or $Repository.ComputerId -cne $owner.computerId -or
      $Repository.Root -cne (Join-Path (Join-Path $root 'DataSafe Backups') $Baseline.folderName)) { throw 'Verification owner or drive changed.' }
  foreach ($field in $Baseline.PSObject.Properties.Name) {
    if ($clean.$field -isnot [string] -or $clean.$field -cne $Baseline.$field) { throw 'Clean baseline changed.' }
  }
  $expected=ConvertTo-Json $Config -Depth 100 -Compress
  foreach ($path in @($Snapshot,(Join-Path $local config.json))) {
    if (![StringComparer]::Ordinal.Equals($expected,(ConvertTo-Json (Read-Json $path) -Depth 100 -Compress))) { throw 'Verification configuration changed.' }
  }
}

function Write-DataSafeAppBackupResult([string]$OperationId, $DestinationId, [string]$Outcome, $Status, [string]$Message) {
  $parsedId = [guid]::Empty
  $correlation = if ([guid]::TryParseExact($OperationId, 'D', [ref]$parsedId) -and $parsedId -ne [guid]::Empty) { $OperationId } else { $null }
  $destinationCorrelation = $null
  $counts = Get-DataSafeProperty $Status 'scanCounts'
  $failureCode = switch ($Outcome) {
    'committed' { $null }
    'verified-unchanged' { $null }
    'committed-with-warning' { 'warning' }
    'blocked' { 'blocked' }
    'busy' { 'busy' }
    default {
      if ((Get-DataSafeProperty $Status 'scheduledFailure') -in @('access','low-space')) { $Status.scheduledFailure }
      elseif ((Get-DataSafeProperty $counts 'sourceErrors' 0) -gt 0) { 'source' } else { 'failed' }
    }
  }
  if ($DestinationId -is [string] -and [guid]::TryParseExact($DestinationId, 'D', [ref]$parsedId) -and $parsedId -ne [guid]::Empty) { $destinationCorrelation = $DestinationId }
  $result = [ordered]@{
    schema='datasafe.app-backup-result'; formatVersion=1; operationId=$correlation; destinationId=$destinationCorrelation
    backupFormatVersion=2; outcome=$Outcome
    failureCode=$failureCode; freshScan=[bool](Get-DataSafeProperty $Status 'freshScan' $false)
    verifiedAt=(Get-DataSafeProperty $Status 'verifiedAt')
    transactionId=(Get-DataSafeProperty $Status 'transactionId'); committedAt=$null
    recoveryAction=(Get-DataSafeProperty $Status 'recoveryAction' 'none')
    scanCounts=(Get-DataSafeProperty $Status 'scanCounts'); copyBytes=(Get-DataSafeProperty $Status 'copyBytes')
    historyCounts=(Get-DataSafeProperty $Status 'historyCounts'); warnings=@(Get-DataSafeProperty $Status 'warnings' @())
    message=$Message
  }
  if ($Outcome -ceq 'verified-unchanged') {
    foreach ($name in @('baseline','fullTreeVerified','filesVerified','bytesVerified')) { $result[$name]=$Status.$name }
  }
  # Qualified metadata has no actual commit timestamp. Neither the current
  # wall clock nor manifest creation/mtime is evidence of that unavailable time.
  Write-Output ('__OB_RESULT__:' + (ConvertTo-Json $result -Depth 12 -Compress))
}

function Get-DataSafeAppOpaqueId([string]$Value) {
  $sha=[Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value)))).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

function New-DataSafeAppCapabilities {
  return [PSCustomObject]@{browse=$false;manualBackup=$false;legacyRestore=$false;manualVerify=$false;automaticRetention=$false}
}

function Get-DataSafeAppTreeEntries([string]$Root) {
  Assert-DataSafeNoReparsePath $Root
  $stack=New-Object 'System.Collections.Generic.Stack[string]'; $stack.Push($Root)
  while ($stack.Count) {
    $directory=$stack.Pop()
    foreach ($extended in [IO.Directory]::GetFileSystemEntries((ConvertTo-DataSafeExtendedPath $directory))) {
      $path=ConvertFrom-DataSafeExtendedPath $extended
      Assert-DataSafeNoReparsePath $path
      $path
      if (Test-DataSafeDirectory $path) { $stack.Push($path) }
    }
  }
}

function Assert-DataSafeAppKnownChildren([string]$Root,[string[]]$Names) {
  foreach ($extended in [IO.Directory]::GetFileSystemEntries((ConvertTo-DataSafeExtendedPath $Root))) {
    $path=ConvertFrom-DataSafeExtendedPath $extended; Assert-DataSafeNoReparsePath $path
    if ([IO.Path]::GetFileName($path) -cnotin $Names) { throw 'Unknown repository layout entry.' }
  }
}

function Get-DataSafeAppRepositoryProjection($Repository,$CurrentComputerId) {
  $repo=$Repository
  $record=[PSCustomObject]@{
    computerId=$repo.ComputerId; computerName=$repo.ComputerName
    folderName=[IO.Path]::GetFileName($repo.Root)
    createdOffsetMinutes=$null
    ownedByCurrentComputer=($null -ne $CurrentComputerId -and $repo.ComputerId -ieq $CurrentComputerId)
    state='invalid';currentManifestId=$null;currentTransactionId=$null;committedAt=$null;backupCreatedAt=$null
    locations=@();capabilities=(New-DataSafeAppCapabilities)
  }
  $private=@{}; $warnings=@()
  try {
    Assert-DataSafeAppKnownChildren $repo.Root @('Latest Backup','Earlier Versions','.datasafe')
    Assert-DataSafeAppKnownChildren $repo.MetadataRoot @('repository.json','current-manifest.json','manifests','transactions','staging','holding','operation.lock')
    $evidence=Get-DataSafePendingTransactionEvidence $repo
    # Public diagnostics contain no absolute filesystem paths.
    $warnings=@($evidence.Warnings | ForEach-Object { [PSCustomObject]@{Code=$_.Code;Message='Unpublished journal temporary retained for review.'} })
    $pointer=Read-DataSafeCurrentPointer $repo
    $manifest=$null
    if ($null -ne $pointer) {
      $manifest=Read-DataSafeManifest (Join-Path $repo.MetadataRoot $pointer.manifestPath)
      if ($manifest.sourceErrors.Count -gt 0) { throw 'Authoritative manifest contains source errors.' }
      foreach ($entry in $manifest.entries) { if (-not $entry.versionLocation.StartsWith('Latest Backup/',[StringComparison]::Ordinal)) { throw 'Authoritative manifest is not a latest tree.' } }
      $record.currentManifestId='sha256:'+$pointer.sha256
      $record.currentTransactionId=$pointer.transactionId
      $record.backupCreatedAt=$manifest.createdUtc
      $record.createdOffsetMinutes=[int][DateTimeOffset]::Parse($manifest.createdUtc,[Globalization.CultureInfo]::InvariantCulture).ToLocalTime().Offset.TotalMinutes
    }
    foreach ($extended in [IO.Directory]::GetFileSystemEntries((ConvertTo-DataSafeExtendedPath $repo.ManifestRoot))) {
      $path=ConvertFrom-DataSafeExtendedPath $extended; Assert-DataSafeNoReparsePath $path
      if ([IO.Path]::GetFileName($path) -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$' -or -not (Test-DataSafeFile $path)) { throw 'Unknown manifest entry.' }
      $null=Read-DataSafeManifest $path
    }
    $recovering=$evidence.Pending.Count -gt 0 -or (Test-DataSafeFile (Join-Path $repo.MetadataRoot operation.lock))
    if (Test-DataSafeDirectory (Join-Path $repo.MetadataRoot operation.lock)) { throw 'Operation lock is not an ordinary file.' }
    $latestPaths=Get-DataSafeTransactionTreePaths $repo $manifest
    # Committed paths have exactly one allowed type. During recovery the old
    # object can legitimately remain while the current manifest describes its
    # replacement, so retain both qualified types instead of overwriting one.
    # The qualified path helper includes structural ancestor directories too.
    foreach ($path in @($latestPaths.Keys)) { $latestPaths[$path]=@($latestPaths[$path].entryType) }
    if ($recovering) {
      foreach ($item in $evidence.Pending) {
        foreach ($candidate in @($item.Transaction.previousManifest,$item.Transaction.currentManifest)) {
          if ($null -ne $candidate) {
            $paths=Get-DataSafeTransactionTreePaths $repo $candidate
            foreach ($path in $paths.Keys) {
              $types=@($paths[$path].entryType)
              if ($latestPaths.ContainsKey($path)) { $types+=@($latestPaths[$path]) }
              $latestPaths[$path]=$types
            }
          }
        }
      }
    }
    # This is layout discovery, not an integrity verification. Do not rehash
    # user content or advertise an integrity pass. Unknown/reparse paths fail.
    foreach ($path in @(Get-DataSafeAppTreeEntries $repo.LatestRoot)) {
      if (-not $latestPaths.ContainsKey($path)) { throw 'Unknown latest-tree object.' }
      $actualType=if (Test-DataSafeDirectory $path) {'directory'} else {'file'}
      if ($actualType -cnotin $latestPaths[$path]) { throw 'Latest-tree object type changed.' }
    }
    if (-not $recovering) {
      foreach ($path in $latestPaths.Keys) {
        Assert-DataSafeNoReparsePath $path
        if (-not (Test-DataSafeFile $path) -and -not (Test-DataSafeDirectory $path)) { throw 'Latest-tree object is missing.' }
      }
    }
    $historyPaths=New-Object 'System.Collections.Generic.Dictionary[string,string]' ([StringComparer]::OrdinalIgnoreCase)
    $locations=New-Object 'System.Collections.Generic.List[object]'
    foreach ($item in $evidence.Transactions) {
      $tx=$item.Transaction
      foreach ($operation in $tx.operations) {
        if ($null -eq $operation.historyPath) { continue }
        $path=$operation.historyPath
        # Qualified rollback moves old files back but retains ordinary archive
        # directories and their scaffolding. Admit only those exact journal-
        # derived directories: never the old file leaf or arbitrary descendants.
        if ($tx.state -cne 'rolledBack' -or $operation.oldEntry.entryType -ceq 'directory') {
          $historyPaths[$path]=$operation.oldEntry.entryType
        }
        $path=[IO.Path]::GetDirectoryName($path)
        while ($path.Length -gt $repo.HistoryRoot.Length) { $historyPaths[$path]='directory'; $path=[IO.Path]::GetDirectoryName($path) }
      }
      if ($tx.state -ceq 'committed' -and $null -ne $tx.displayHistoryFolder) {
        foreach ($kind in @('previous','deleted')) {
          $category=if ($kind -ceq 'previous') {'Previous Versions'} else {'Deleted Files'}
          $path=Join-Path (Join-Path $repo.HistoryRoot $tx.displayHistoryFolder) $category
          if (Test-DataSafeDirectory $path) {
            $id=Get-DataSafeAppOpaqueId ($repo.ComputerId+'|'+$tx.transactionId+'|'+$kind)
            $locations.Add([PSCustomObject]@{locationId=$id;label=((Get-DataSafeHistoryLabel $tx)+' - '+$category);kind=$kind;transactionId=$tx.transactionId;partial=$true})
            $private[$id]=$path
          }
        }
      }
    }
    foreach ($path in @(Get-DataSafeAppTreeEntries $repo.HistoryRoot)) {
      if (-not $historyPaths.ContainsKey($path)) { throw 'Unknown history object.' }
      if (($historyPaths[$path] -ceq 'directory') -ne (Test-DataSafeDirectory $path)) { throw 'History object type changed.' }
    }
    $transactionIds=@($evidence.Transactions | ForEach-Object { $_.Transaction.transactionId })
    foreach ($extended in [IO.Directory]::GetFileSystemEntries((ConvertTo-DataSafeExtendedPath $repo.StagingRoot))) {
      $path=ConvertFrom-DataSafeExtendedPath $extended; Assert-DataSafeNoReparsePath $path
      if ([IO.Path]::GetFileName($path) -cnotin $transactionIds) { throw 'Unknown staging object.' }
      if (Test-DataSafeDirectory $path) { $null=@(Get-DataSafeAppTreeEntries $path) }
    }
    if ($null -eq $pointer -and -not $recovering -and (@($evidence.Transactions | Where-Object {$_.Transaction.state -ceq 'committed'}).Count -gt 0 -or $historyPaths.Count -gt 0 -or @([IO.Directory]::GetFileSystemEntries((ConvertTo-DataSafeExtendedPath $repo.ManifestRoot))).Count -gt 0)) { throw 'Populated repository has no authoritative pointer.' }
    $record.state=if ($recovering) {'recovery-required'} elseif ($null -eq $pointer) {'empty'} else {'committed'}
    if ($record.state -ceq 'committed') {
      $id=Get-DataSafeAppOpaqueId ($repo.ComputerId+'|'+$pointer.transactionId+'|'+$pointer.sha256+'|latest')
      $record.locations=@([PSCustomObject]@{locationId=$id;label='Latest Backup';kind='latest';transactionId=$pointer.transactionId;partial=$false})+@($locations.ToArray())
      $private[$id]=$repo.LatestRoot
      $record.capabilities.browse=$true
    }
    $record.capabilities.manualBackup=$record.ownedByCurrentComputer
    # Recheck commit identity after enumeration; a concurrent writer is not a
    # coherent catalog snapshot and cannot authorize a browse operation.
    $after=Read-DataSafeCurrentPointer $repo
    if ((ConvertTo-Json $after -Compress) -cne (ConvertTo-Json $pointer -Compress)) { throw 'Commit changed during discovery.' }
  } catch {
    if ($_.Exception.Data.Contains('DataSafePendingWarnings')) {
      $warnings+=@($_.Exception.Data['DataSafePendingWarnings'] | ForEach-Object { [PSCustomObject]@{Code=$_.Code;Message='Unpublished journal temporary retained for review.'} })
    }
    $record.state='invalid'; $record.locations=@(); $private=@{}; $record.capabilities=New-DataSafeAppCapabilities
    $warnings+=@([PSCustomObject]@{Code='InvalidRepository';Message='Repository metadata or layout requires attention.'})
  }
  return [PSCustomObject]@{Record=$record;Locations=$private;Warnings=@($warnings)}
}

function Get-DataSafeAppCatalog($Config,[string]$ConfigPath) {
  $catalog=[PSCustomObject]@{
    schema='datasafe.app-catalog';formatVersion=1;destinationId=$null;backupFormatVersion=$null
    connection='disconnected';volumeMatch=$null;state='invalid';checkedAtUtc=[datetime]::UtcNow.ToString('o');lastKnown=$false
    currentComputerId=$null;latestCommittedAt=$null;latestBackupCreatedAt=$null;repositories=@();legacySnapshots=@();warnings=@()
  }
  $private=@{}; $driveRoot=$null
  try {
    $destination=Get-DataSafeAppDestinationRecord $Config
    $catalog.backupFormatVersion=Get-DataSafeBackupFormat $Config
    $catalog.destinationId=Get-DataSafeProperty $destination 'id'
    $driveRoot=Resolve-DataSafeDestination $destination
    Assert-DataSafeNoReparsePath $driveRoot
    if (-not (Test-DataSafeDirectory $driveRoot)) { $catalog.state='disconnected'; return [PSCustomObject]@{Catalog=$catalog;Locations=$private;DriveRoot=$driveRoot} }
    $catalog.connection='connected'
    $actualVolume=Get-DataSafeAppVolumeUniqueId $driveRoot
    $binding=$null
    if ($null -ne $destination.PSObject.Properties['volumeUniqueId']) { $binding=$destination.PSObject.Properties['volumeUniqueId'].Value }
    $catalog.volumeMatch=($binding -is [string] -and $binding -ieq $actualVolume)
    if ($catalog.backupFormatVersion -eq 2) { Assert-DataSafeAppDestination $Config $actualVolume $true }
    $identityPath=Join-Path ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($ConfigPath))) incremental-computer-id.json
    Assert-DataSafeNoReparsePath $identityPath
    if (Test-DataSafeDirectory $identityPath) { throw 'Identity path is not an ordinary file.' }
    if (Test-DataSafeFile $identityPath) {
      $identity=Read-DataSafeRepositoryJson $identityPath; Assert-DataSafeIdentitySchema $identity 1
      $catalog.currentComputerId=$identity.computerId
    }
    $baseRoot=Join-Path $driveRoot 'DataSafe Backups'; Assert-DataSafeNoReparsePath $baseRoot
    if (Test-DataSafeFile $baseRoot) { throw 'Repository base is not a directory.' }
    $records=New-Object 'System.Collections.Generic.List[object]'
    if (Test-DataSafeDirectory $baseRoot) {
      foreach ($extended in [IO.Directory]::GetFileSystemEntries((ConvertTo-DataSafeExtendedPath $baseRoot))) {
        $path=ConvertFrom-DataSafeExtendedPath $extended
        try {
          Assert-DataSafeNoReparsePath $path
          if (-not (Test-DataSafeDirectory $path)) { throw 'Unknown repository entry.' }
          $repo=Read-DataSafeRepository $path
          $projection=Get-DataSafeAppRepositoryProjection $repo $catalog.currentComputerId
          $records.Add($projection.Record); $catalog.repositories=@($records.ToArray())
          $catalog.warnings+=@($projection.Warnings)
          foreach ($id in $projection.Locations.Keys) { $private[$id]=[PSCustomObject]@{ComputerId=$repo.ComputerId;Path=$projection.Locations[$id]} }
        } catch {
          $records.Add([PSCustomObject]@{computerId=$null;computerName=[IO.Path]::GetFileName($path);ownedByCurrentComputer=$false;state='invalid';currentManifestId=$null;currentTransactionId=$null;committedAt=$null;backupCreatedAt=$null;locations=@();capabilities=(New-DataSafeAppCapabilities)})
          $catalog.repositories=@($records.ToArray()); $catalog.warnings+=@([PSCustomObject]@{Code='InvalidRepository';Message='Unknown or invalid repository entry requires attention.'})
        }
      }
    }
    $duplicates=@($catalog.repositories | Where-Object {$null -ne $_.computerId} | Group-Object computerId | Where-Object {$_.Count -gt 1})
    foreach ($group in $duplicates) { foreach ($record in $group.Group) { $record.state='invalid' } }
    $catalog.state=if (@($catalog.repositories | Where-Object {$_.state -ceq 'invalid'}).Count) {'invalid'} elseif ($null -eq $catalog.currentComputerId) {'identity-missing'} elseif (@($catalog.repositories | Where-Object {$_.state -ceq 'recovery-required'}).Count) {'recovery-required'} elseif (@($catalog.repositories | Where-Object {$_.state -ceq 'committed'}).Count) {'committed'} else {'empty'}
    if ($catalog.state -ceq 'invalid') { foreach ($r in $catalog.repositories) { $r.capabilities=New-DataSafeAppCapabilities }; $private=@{} }
    if ($catalog.volumeMatch -ne $true) {
      foreach ($r in $catalog.repositories) { $r.capabilities=New-DataSafeAppCapabilities }
      $private=@{}
      $catalog.warnings+=@([PSCustomObject]@{Code='UnboundVolume';Message='Diagnostic catalog only: this destination has no matching Windows volume binding.'})
    }
    $created=@($catalog.repositories | Where-Object {$null -ne $_.backupCreatedAt} | Sort-Object backupCreatedAt -Descending)
    if ($created.Count) { $catalog.latestBackupCreatedAt=$created[0].backupCreatedAt }
  } catch {
    $catalog.state='invalid'; $private=@{}
    foreach ($record in $catalog.repositories) { $record.capabilities=New-DataSafeAppCapabilities }
    $catalog.warnings+=@([PSCustomObject]@{Code='InvalidCatalog';Message='Destination identity, policy or layout requires attention.'})
  }
  return [PSCustomObject]@{Catalog=$catalog;Locations=$private;DriveRoot=$driveRoot}
}
