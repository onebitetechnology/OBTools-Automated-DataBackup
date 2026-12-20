Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'DataSafe.Transaction.ps1')
. (Join-Path $PSScriptRoot 'DataSafe.AppIntegration.ps1')

function Get-DataSafeRecoveryVolume([string]$DriveRoot) {
  if ($DriveRoot -notmatch '\A[A-Za-z]:\\\z' -or [IO.DriveInfo]::new($DriveRoot).DriveType -notin @('Fixed','Removable')) {
    throw 'Choose a local backup drive.'
  }
  return Get-DataSafeAppVolumeUniqueId $DriveRoot
}

function Assert-DataSafeRecoveryRelative($Value) {
  $relative=ConvertTo-DataSafeManifestRelativePath $Value
  if ($relative -match '(?i)(?:^|/)(?:con|aux|nul|prn|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]) *(?:\.|/|$)|~[0-9]+(?:\.|/|$)') {
    throw 'Unsafe Windows alias.'
  }
}

function Assert-DataSafeRecoverySources($Manifest) {
  foreach ($source in $Manifest.sources) {
    # Check short-name suffixes lexically; the original drive may belong to another PC.
    if ($source.path -match '~[0-9]+(?:\.|[\\/]|$)') { throw 'Ambiguous source alias.' }
  }
}

$script:RecoveryCapacityIssues=@{
  RecordLimit='A backup record exceeds the 32 MiB guided restore limit.'
  CombinedLimit='Combined backup records exceed the 256 MiB guided restore limit.'
  CountLimit='Guided restore supports up to 4096 backup records per metadata folder.'
}

function Get-DataSafeRecoveryBudget([long]$Remaining,[long]$Size) {
  if ($Size -gt 32MB) { throw 'RecordLimit' }
  if ($Size -gt $Remaining) { throw 'CombinedLimit' }
  return $Remaining-$Size
}

function Get-DataSafeRecoveryChildren($Path,[int]$Max,[switch]$Metadata) {
  Assert-DataSafeNoReparsePath $Path
  foreach ($child in [IO.Directory]::EnumerateFileSystemEntries((ConvertTo-DataSafeExtendedPath $Path))) {
    if (--$Max -lt 0) {
      if ($Metadata) { throw 'CountLimit' }
      throw 'Too many backup records.'
    }
    ConvertFrom-DataSafeExtendedPath $child
  }
}

function Read-DataSafeRecoveryRecord($Path,[long]$Limit=32MB) {
  Assert-DataSafeNoReparsePath $Path
  $extended=ConvertTo-DataSafeExtendedPath $Path
  if ([IO.FileInfo]::new($extended).Length -gt $Limit) { throw 'Oversized backup record.' }
  $json=[Text.UTF8Encoding]::new($false,$true).GetString([IO.File]::ReadAllBytes($extended)).TrimStart([char]0xfeff)
  return ConvertFrom-DataSafeTransactionJson $json
}

# Validate each original path as text. Never pass an original selection to
# Join-Path (which resolves PS drives), even if the drive still exists.
function ConvertTo-DataSafeRecoveryJournal($Tx,$Repo,$Path) {
  $root=Get-DataSafeManifestScalar $Tx repositoryRoot
  Assert-DataSafeManifestSourcePath $root
  if ($root -notmatch '\A[A-Za-z]:\\' -or -not $root.EndsWith(('\DataSafe Backups\'+[IO.Path]::GetFileName($Repo.Root)),[StringComparison]::OrdinalIgnoreCase)) {
    throw 'Recorded repository mismatch.'
  }
  $prefix=$root+'\'
  # Keep source selections intact for lexical schema and evidence checks.
  foreach ($op in $Tx.operations) {
    $fields=@('currentPath','oldCurrentPath','historyPath','stagedPath')
    if ($Tx.formatVersion -eq 4 -and $op.kind -ceq 'move') { $fields+='holdingPath' }
    foreach ($name in $fields) {
      $value=Get-DataSafeManifestScalar $op $name -AllowNull
      if ($null -eq $value) { continue }
      if (-not $value.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { throw 'Wrong recorded repository.' }
      $relative=$value.Substring($prefix.Length)
      Assert-DataSafeRecoveryRelative $relative
      $op.$name=$Repo.Root+'\'+$relative
    }
  }
  $Tx.repositoryRoot=$Repo.Root
  # Now the standard schema checker can enforce the full diff, old entries,
  # categories, timestamps and stage paths strictly against selected media.
  $null=Assert-DataSafeTransactionSchema $Tx $Path
}

function New-DataSafeRecoveryEntry($Repo,$Entry,$Group,$Version,$Date,$Location,$TransactionId) {
  Assert-DataSafeRecoveryRelative $Location
  $physical=$Repo.Root+'\'+$Location.Replace('/','\')
  $available=$false
  try {
    Assert-DataSafeNoReparsePath $physical
    if ($Entry.entryType -ceq 'directory') { $available=Test-DataSafeDirectory $physical }
    else {
      $file=Get-DataSafeFileEntry $physical
      $available=$null -ne $file -and $file.Length -eq $Entry.length
    }
  } catch { $available=$false }
  $prefix='Latest Backup/'
  $suffix='/'+$Entry.relativePath
  if (-not $Entry.versionLocation.StartsWith($prefix,[StringComparison]::Ordinal) -or
      -not $Entry.versionLocation.EndsWith($suffix,[StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid source location.' }
  $source=$Entry.versionLocation.Substring($prefix.Length,$Entry.versionLocation.Length-$prefix.Length-$suffix.Length)
  [pscustomobject]@{
    key=Get-DataSafeAppOpaqueId ($Repo.ComputerId+'|'+$TransactionId+'|'+$Location)
    group=$Group; source=$source; sourceId=$Entry.sourceId; relativePath=$Entry.relativePath; kind=$Entry.entryType
    version=$Version; createdUtc=$Date; localLabel=(Get-DataSafeHistoryName $Date).Substring(12)
    size=$Entry.length; sha256=$Entry.sha256; available=$available; physicalPath=$physical; evidence=$null
  }
}

function Set-DataSafeRecoveryNames($Entries) {
  # Reserve existing names first. Only simplify a generated destination when
  # its suffix matches the manifest's job ID. Never change physicalPath or key.
  $names=@{}
  $used=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($e in $Entries) { $null=$used.Add($e.source) }
  foreach ($e in $Entries) {
    $source=$e.source
    if (-not $names.ContainsKey($source)) {
      $names[$source]=$source
      if ($source -cmatch '^Manual Items/([^/]+)-(job-[0-9]+)$' -and $Matches[2] -ceq $e.sourceId) {
        $base='Manual Items/'+$Matches[1]
        try { Assert-DataSafeRecoveryRelative $base } catch { continue }
        $candidate=$base
        for ($n=2; -not $used.Add($candidate); $n++) { $candidate="$base ($n)" }
        $names[$source]=$candidate
      }
    }
    $e.source=$names[$source]
  }
}

function Get-DataSafeMovedDirectoryKeys($Transaction) {
  $moved=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  if ($Transaction.formatVersion -ne 4) { return ,$moved }

  # Only validated move operations can establish a file's destination.
  $files=[Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
  $deleted=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $added=[Collections.Generic.Dictionary[string,int]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($op in $Transaction.operations) {
    $prefix=$op.sourceId+[char]0
    if ($op.kind -ceq 'move') { $files.Add(($prefix+$op.oldRelativePath),$op.relativePath) }
    elseif ($op.kind -ceq 'delete' -and $op.oldEntry.entryType -ceq 'directory') {
      $null=$deleted.Add($prefix+$op.relativePath)
    } elseif ($op.kind -ceq 'add' -and $op.newEntry.entryType -ceq 'directory') {
      $added.Add(($prefix+$op.relativePath),0)
    }
  }
  if (!$files.Count -or !$deleted.Count -or !$added.Count) { return ,$moved }

  # Walk ancestors, never scan the whole manifest per directory. Count
  # all destination descendants to rule out merges and extra children.
  foreach ($entry in $Transaction.currentManifest.entries) {
    $prefix=$entry.sourceId+[char]0
    $parent=$entry.relativePath
    while ($parent.Contains('/')) {
      $parent=$parent.Substring(0,$parent.LastIndexOf('/'))
      $key=$prefix+$parent
      if ($added.ContainsKey($key)) { $added[$key]++ }
    }
  }
  $candidates=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($entry in $Transaction.previousManifest.entries) {
    if ($entry.entryType -ne 'file') { continue }
    $prefix=$entry.sourceId+[char]0
    $path=$files[$prefix+$entry.relativePath]
    $parent=$entry.relativePath
    while ($parent.Contains('/')) {
      $parent=$parent.Substring(0,$parent.LastIndexOf('/'))
      $key=$prefix+$parent
      if (!$deleted.Contains($key)) { continue }
      $suffix=$entry.relativePath.Substring($parent.Length)
      if (!$path -or !$path.EndsWith($suffix,[StringComparison]::Ordinal)) {
        $null=$deleted.Remove($key)
        continue
      }
      $target=$prefix+$path.Substring(0,$path.Length-$suffix.Length)
      if (!$candidates.ContainsKey($key)) {
        $candidates.Add($key,@{target=$target;matched=1})
      } elseif (!$target.Equals($candidates[$key].target,[StringComparison]::Ordinal)) {
        $null=$deleted.Remove($key)
      } else {
        $candidates[$key].matched++
      }
    }
  }
  # Check directory structure after the files have identified targets,
  # so no per-ancestor lists of descendant paths need to be retained.
  foreach ($entry in $Transaction.previousManifest.entries) {
    if ($entry.entryType -ne 'directory') { continue }
    $prefix=$entry.sourceId+[char]0
    $parent=$entry.relativePath
    while ($parent.Contains('/')) {
      $parent=$parent.Substring(0,$parent.LastIndexOf('/'))
      $key=$prefix+$parent
      $candidate=$candidates[$key]
      if (!$candidate -or !$deleted.Contains($key)) { continue }
      if (!$added.ContainsKey($candidate.target+$entry.relativePath.Substring($parent.Length))) {
        $null=$deleted.Remove($key)
      } else {
        $candidate.matched++
      }
    }
  }
  foreach ($key in $deleted) {
    $candidate=$candidates[$key]
    if ($candidate -and $added[$candidate.target] -eq $candidate.matched) {
      $null=$moved.Add($key)
    }
  }
  return ,$moved
}

function Read-DataSafeRecoverySet($Repo,$Pc) {
  $lock=Join-Path $Repo.MetadataRoot operation.lock
  Assert-DataSafeNoReparsePath $lock
  if ((Test-DataSafeFile $lock) -or (Test-DataSafeDirectory $lock) -or @(Get-DataSafeRecoveryChildren $Repo.StagingRoot 1).Count) { throw 'Pending write.' }
  $pointer=Read-DataSafeRecoveryRecord (Join-Path $Repo.MetadataRoot current-manifest.json) 16KB
  $digests=[Collections.Generic.List[string]]::new()
  $digests.Add((Get-DataSafeSha256 (Join-Path $Repo.MetadataRoot repository.json)))
  $digests.Add((Get-DataSafeSha256 (Join-Path $Repo.MetadataRoot current-manifest.json)))
  $journals=@{}
  $budget=256MB
  foreach ($dir in $Repo.ManifestRoot,$Repo.TransactionRoot) {
    foreach ($path in @(Get-DataSafeRecoveryChildren $dir 4096 -Metadata | Sort-Object)) {
      $leaf=[IO.Path]::GetFileName($path)
      if ($leaf -cnotmatch '\A[0-9a-f-]{36}\.json\z') { throw 'Unexpected metadata.' }
      Assert-DataSafeComputerId $leaf.Substring(0,36)
      Assert-DataSafeNoReparsePath $path
      $size=[IO.FileInfo]::new((ConvertTo-DataSafeExtendedPath $path)).Length
      $budget=Get-DataSafeRecoveryBudget $budget $size
      if ($dir -eq $Repo.ManifestRoot) {
        $manifest=Read-DataSafeRecoveryRecord $path
        Assert-DataSafeTransactionManifestFields $manifest
        Assert-DataSafeRecoverySources $manifest
        continue
      }
      $tx=Read-DataSafeRecoveryRecord $path
      if ($tx.state -cnotin 'committed','rolledBack') { throw 'Unresolved transaction.' }
      foreach ($m in $tx.previousManifest,$tx.currentManifest) {
        if ($null -eq $m) { continue }
        Assert-DataSafeRecoverySources $m
        foreach ($entry in $m.entries) { Assert-DataSafeRecoveryRelative $entry.versionLocation }
      }
      $snapshot=ConvertTo-Json (ConvertTo-DataSafeValidatedManifest $tx.currentManifest) -Depth 12 -Compress
      ConvertTo-DataSafeRecoveryJournal $tx $Repo $path
      if ($tx.state -ceq 'rolledBack') { continue }
      if ($tx.formatVersion -ge 2 -and -not $tx.pointerCaptured) { throw 'Incomplete commit.' }
      $digests.Add((Get-DataSafeSha256 $path))
      $journals.Add($tx.transactionId,@{tx=$tx;snapshot=$snapshot})
    }
  }
  $entries=[Collections.Generic.List[object]]::new()
  $history=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $latest=$true
  $resolved=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
  while ($null -ne $pointer) {
    $path=Assert-DataSafeCurrentPointer $Repo $pointer
    $manifest=Read-DataSafeManifest $path
    $item=$journals[$pointer.transactionId]
    if ($null -eq $item -or -not $item.snapshot.Equals((ConvertTo-Json $manifest -Depth 12 -Compress),[StringComparison]::Ordinal)) { throw 'Uncommitted manifest.' }
    $journals.Remove($pointer.transactionId)
    $tx=$item.tx
    $currentEvidence=@{}
    $priorEvidence=@{}
    if ($tx.formatVersion -eq 4) {
      foreach ($record in $tx.sourceEvidence) { $currentEvidence[$record.sourceId]=$record }
      foreach ($record in $tx.priorEvidence) { $priorEvidence[$record.sourceId]=$record }
      $expected=@()
      if ($null -ne $tx.previousPointer) {
        $prior=$journals[$tx.previousPointer.transactionId]
        if ($null -eq $prior) { throw 'Missing predecessor.' }
        if ($prior.tx.formatVersion -eq 4) { $expected=$prior.tx.sourceEvidence }
      }
      if (!(ConvertTo-Json -InputObject $expected -Depth 8 -Compress).Equals(
          (ConvertTo-Json -InputObject $tx.priorEvidence -Depth 8 -Compress),[StringComparison]::Ordinal)) {
        throw 'Inconsistent predecessor evidence.'
      }
    }
    if ($latest) {
      $Pc.createdUtc=$manifest.createdUtc
      foreach ($entry in $manifest.entries) {
        $row=New-DataSafeRecoveryEntry $Repo $entry latest latest $manifest.createdUtc $entry.versionLocation $tx.transactionId
        $row.evidence=$currentEvidence[$entry.sourceId]
        $entries.Add($row)
        $resolved.Add(($entry.sourceId+[char]0+$entry.relativePath),$row)
      }
      $latest=$false
    }
    # Read only from this transaction's successor map. Build the entire
    # predecessor separately so reused names never resolve across dates.
    $previous=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
    $movedDirectories=Get-DataSafeMovedDirectoryKeys $tx
    foreach ($op in $tx.operations) {
      if ($op.kind -ceq 'move') {
        $target=$resolved[$op.sourceId+[char]0+$op.relativePath]
        if ($null -eq $target -or $target.kind -cne 'file' -or $target.sha256 -cne $op.oldEntry.sha256 -or
            $target.size -ne $op.oldEntry.length) { throw 'Missing or mismatched move target.' }
        $location=$target.physicalPath.Substring($Repo.Root.Length+1).Replace('\','/')
        $row=New-DataSafeRecoveryEntry $Repo $op.oldEntry history moved $tx.previousBackupTimestamp $location $tx.transactionId
        $row.evidence=$priorEvidence[$op.sourceId]
        $entries.Add($row)
        $previous.Add(($op.sourceId+[char]0+$op.oldRelativePath),$row)
        continue
      }
      if ($op.kind -cnotin 'replace','delete') { continue }
      if ($tx.formatVersion -ge 2 -and $op.archiveState -cne 'done') { throw 'Incomplete archive.' }
      if (-not $history.Add($op.historyPath)) { throw 'Ambiguous history.' }
      $version=if ($op.kind -ceq 'replace') {'replaced'}
        elseif ($movedDirectories.Contains($op.sourceId+[char]0+$op.relativePath)) {'moved'}
        else {'deleted'}
      $location=$op.historyPath.Substring($Repo.Root.Length+1).Replace('\','/')
      $row=New-DataSafeRecoveryEntry $Repo $op.oldEntry history $version $tx.previousBackupTimestamp $location $tx.transactionId
      $row.evidence=$priorEvidence[$op.sourceId]
      $entries.Add($row)
      $previous.Add(($op.sourceId+[char]0+$op.oldEntry.relativePath),$row)
    }
    if ($null -ne $tx.previousManifest) {
      foreach ($entry in $tx.previousManifest.entries) {
        $key=$entry.sourceId+[char]0+$entry.relativePath
        if ($previous.ContainsKey($key)) { continue }
        $target=$resolved[$key]
        if ($null -eq $target -or $target.kind -cne $entry.entryType -or $target.size -ne $entry.length -or
            $target.sha256 -cne $entry.sha256) { throw 'Broken history chain.' }
        $previous.Add($key,$target)
      }
    }
    $resolved=$previous
    $pointer=$null
    if ($tx.formatVersion -ge 2) { $pointer=$tx.previousPointer }
    elseif ($null -ne $tx.previousManifest) {
      $previous=ConvertTo-Json (ConvertTo-DataSafeValidatedManifest $tx.previousManifest) -Depth 12 -Compress
      $matchesPrior=@($journals.Keys | Where-Object { $journals[$_].snapshot.Equals($previous,[StringComparison]::Ordinal) })
      if ($matchesPrior.Count -ne 1) { throw 'Ambiguous previous backup.' }
      $id=$matchesPrior[0]
      $pointer=[pscustomobject]@{schema='datasafe.current-manifest';formatVersion=1;transactionId=$id;manifestPath="manifests/$id.json";sha256=Get-DataSafeSha256 (Join-Path $Repo.ManifestRoot "$id.json")}
    }
  }
  if ($journals.Count) { throw 'Unlinked commits.' }
  Set-DataSafeRecoveryNames $entries
  $Pc.authorityDigest=Get-DataSafeAppOpaqueId ($digests -join '|')
  $Pc.entries=$entries.ToArray()
  $Pc.state='ready'
  if ($Pc.entries.Where({-not $_.available},'First').Count) { $Pc.issues=@('Some files are missing or unavailable.') }
}

function Get-DataSafeRecoveryIndex([string]$DriveRoot) {
  $volume=Get-DataSafeRecoveryVolume $DriveRoot
  $base=Join-Path $DriveRoot 'DataSafe Backups'
  $pcs=[Collections.Generic.List[object]]::new()
  $ids=@{}
  foreach ($root in @(Get-DataSafeRecoveryChildren $base 256 | Sort-Object)) {
    $pc=[pscustomobject]@{computerId=$null;name=[IO.Path]::GetFileName($root);createdUtc=$null;state='blocked';authorityDigest=$null;issues=@();entries=@()}
    $pcs.Add($pc)
    try {
      Assert-DataSafeRecoveryRelative $pc.name
      $metadata=Read-DataSafeRecoveryRecord (Join-Path $root '.datasafe/repository.json') 16KB
      Assert-DataSafeIdentitySchema $metadata 2
      $pc.computerId=Get-DataSafeManifestScalar $metadata computerId
      $pc.name=Get-DataSafeManifestScalar $metadata computerName
      if ($ids.ContainsKey($pc.computerId)) {
        $other=$ids[$pc.computerId]
        $other.state='blocked'; $other.entries=@(); $other.issues=@('Duplicate computer identity.')
        $pc.issues=$other.issues
        continue
      }
      $ids.Add($pc.computerId,$pc)
      Read-DataSafeRecoverySet (Read-DataSafeRepository $root) $pc
    } catch {
      Write-Verbose "$($_.Exception.Message) $($_.ScriptStackTrace)"
      if ($script:RecoveryCapacityIssues.ContainsKey($_.Exception.Message)) {
        $pc.state='capacity'
        $pc.issues=@($script:RecoveryCapacityIssues[$_.Exception.Message])
      } else {
        $pc.issues=@('This backup is incomplete, busy or unreadable. Reconnect the drive or finish any backup, then refresh.')
      }
    }
  }
  return [pscustomobject]@{volumeId=$volume;pcs=$pcs.ToArray()}
}

function Get-DataSafeRecoveryPage($Index,$Query) {
  $q=@{}
  foreach ($name in 'computerId','group','source','folder','search','cursor') { if ($Query -is [Collections.IDictionary]) { $q[$name]=$Query[$name] } else { $q[$name]=Get-DataSafeProperty $Query $name } }
  $pcs=@($Index.pcs | Where-Object { $_.computerId -eq $q.computerId -and $_.state -eq 'ready' })
  if ($pcs.Count -ne 1 -or $q.group -cnotin 'latest','history' -or ($q.cursor -and $q.cursor -notmatch '\A[0-9]{1,9}\z')) { throw 'Invalid recovery request.' }
  $prefix=if ($q.folder) { $q.folder+'/' } else { '' }
  $rows=[Collections.Generic.List[object]]::new()
  $entries=$pcs[0].entries
  $next=$null
  for ($i=[int]$q.cursor;$i -lt $entries.Count;$i++) {
    $e=$entries[$i]
    if ($e.group -ne $q.group -or ($q.source -and $q.source -ne $e.source) -or
      -not $e.relativePath.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { continue }
    if ($q.search) {
      if ($e.relativePath.IndexOf($q.search,[StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
    } elseif ($q.group -eq 'latest' -and $e.relativePath.Substring($prefix.Length).Contains('/')) { continue }
    # History is a flat list of saved relative paths within the requested
    # scope. An unchanged parent has no archive record to navigate through.
    if ($rows.Count -eq 100) { $next=$i; break }
    $rows.Add(($e | Select-Object key,group,source,relativePath,kind,version,createdUtc,localLabel,size,available))
  }
  [pscustomobject]@{rows=$rows.ToArray();nextCursor=$next}
}
