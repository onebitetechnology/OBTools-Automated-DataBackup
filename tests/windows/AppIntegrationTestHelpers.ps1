Set-StrictMode -Version Latest
$script:AppFixtureRoots = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
function New-AppFixture([string]$WindowsRoot = (Join-Path $PSScriptRoot '../../windows')) {
  $root = Join-Path ([IO.Path]::GetTempPath()) ('datasafe-app-' + [guid]::NewGuid().ToString('N'))
  $null = $script:AppFixtureRoots.Add([IO.Path]::GetFullPath($root))
  $bin=Join-Path $root bin; $source=Join-Path $root source; $destination=Join-Path $root drive
  foreach ($path in @($root,$bin,$source,$destination)) { $null=[IO.Directory]::CreateDirectory($path) }
  foreach ($name in @('DataSafe.Safety.ps1','DataSafe.Repository.ps1','DataSafe.Manifest.ps1','DataSafe.IncrementalPlan.ps1','DataSafe.Transaction.ps1','DataSafe.AppIntegration.ps1','backup-engine.ps1','inspect-backup-catalog.ps1','restore-snapshot.ps1')) {
    if (Test-Path -LiteralPath (Join-Path $WindowsRoot $name)) { [IO.File]::Copy((Join-Path $WindowsRoot $name),(Join-Path $bin $name)) }
  }
  $safety=Join-Path $bin 'DataSafe.Safety.ps1'
  [IO.File]::AppendAllText($safety,"`nfunction Resolve-DataSafeDestination(`$Destination) { return '$($destination.Replace("'","''"))' }`n")
  $app=Join-Path $bin 'DataSafe.AppIntegration.ps1'
  [IO.File]::AppendAllText($app,"`nfunction Get-DataSafeAppVolumeUniqueId([string]`$ResolvedPath) { return [IO.File]::ReadAllText('$((Join-Path $root volume.txt).Replace("'","''"))') }`n")
  [IO.File]::WriteAllText((Join-Path $root volume.txt),'fixture-volume')
  foreach ($name in @('a','b','c','d')) { [IO.File]::WriteAllText((Join-Path $source "$name.txt"),"original-$name") }
  $config=[PSCustomObject]@{computerName='Catalog PC';destination=[PSCustomObject]@{id=[guid]::NewGuid().ToString('D');mode='letter';driveLetter='unused';baseFolder='Legacy';backupFormatVersion=2;volumeUniqueId='fixture-volume';manualBetaConfirmedAt='2026-10-19T01:02:03.000Z'};jobs=@([PSCustomObject]@{id='docs';name='Docs';type='folder';path=$source;enabled=$true;relativeDestination=@('Docs')})}
  $f=[PSCustomObject]@{Root=$root;Bin=$bin;Source=$source;Destination=$destination;Config=$config;ConfigPath=(Join-Path $root config.json);StatusPath=(Join-Path $root status.json)}
  Write-DataSafeJson $f.ConfigPath $config; Write-DataSafeJson $f.StatusPath ([PSCustomObject]@{ sentinel='unchanged' })
  return $f
}
function Remove-AppFixture($Fixture) {
  $root=[IO.Path]::GetFullPath($Fixture.Root)
  if (-not $script:AppFixtureRoots.Contains($root) -or [IO.Path]::GetDirectoryName($root).TrimEnd('\') -ine [IO.Path]::GetTempPath().TrimEnd('\') -or [IO.Path]::GetFileName($root) -cnotmatch '^datasafe-app-[0-9a-f]{32}$') { throw 'Refusing unowned fixture cleanup.' }
  foreach ($name in @('Bin','Source','Destination','ConfigPath','StatusPath')) {
    if (-not [IO.Path]::GetFullPath($Fixture.$name).StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Fixture cleanup target escaped its recorded root.' }
  }
  Remove-DataSafeDirectoryTree $root
  $null=$script:AppFixtureRoots.Remove($root)
}
function Get-AppFixtureInventory($Fixture) {
  $rows=New-Object 'System.Collections.Generic.List[string]'
  $todo=New-Object 'System.Collections.Generic.Stack[string]'; $todo.Push($Fixture.Root)
  while ($todo.Count) {
    foreach ($path in [IO.Directory]::GetFileSystemEntries($todo.Pop())) {
      $attributes=[IO.File]::GetAttributes($path); $relative=$path.Substring($Fixture.Root.Length)
      if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { $rows.Add("R|$relative"); continue }
      if (($attributes -band [IO.FileAttributes]::Directory) -ne 0) { $rows.Add("D|$relative"); $todo.Push($path) }
      else { $rows.Add("F|$relative|$(Get-DataSafeSha256 $path)") }
    }
  }
  return (@($rows | Sort-Object) -join "`n")
}
function Invoke-AppVerificationWorker($Fixture,$Baseline=$null,[switch]$ExpectFailure,[hashtable]$Times) {
  $id=[guid]::NewGuid().ToString()
  $options=@('-ManualBetaRun','-AppOperationId',$id)
  if ($Baseline) {
    $options+=@('-VerifyBaseline',[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $Baseline -Compress))))
  }
  if ($null -ne $Times) { $options+='-MeasureBackup' }
  $timer=[Diagnostics.Stopwatch]::StartNew()
  $output=& (Get-Process -Id $PID).Path -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $Fixture.Bin backup-engine.ps1) -ConfigPath $Fixture.ConfigPath -StatusPath $Fixture.StatusPath @options |
    ForEach-Object {
      if ($null -ne $Times -and $_.StartsWith('__OB_METRICS__:')) {
        $elapsed=$timer.ElapsedMilliseconds
        $metrics=ConvertFrom-Json $_.Substring('__OB_METRICS__:'.Length)
        foreach ($field in $metrics.PSObject.Properties) {
          if ($field.Name -eq 'ready') { $Times.workerStartupMs=$elapsed }
          elseif ($field.Name -in @('filesChecked','bytesScanned','sourceScanMs','planningMs','verificationMs')) {
            $Times[$field.Name]=$field.Value
          }
        }
      }
      $_
    }
  if ($null -ne $Times) {
    $Times.workerMs=$timer.ElapsedMilliseconds
    $Times.latestHashes=@($output -ceq '__READ_LATEST__').Count
    $Times.sourceHashes=@($output -ceq '__READ_SOURCE__').Count
    $Times.distinctLatestHashes=@($output -ceq '__FIRST_LATEST__').Count
    $Times.distinctSourceHashes=@($output -ceq '__FIRST_SOURCE__').Count
  }
  $markers=@($output | Where-Object { $_ -like '__OB_RESULT__:*' })
  if (($LASTEXITCODE -eq 0) -eq [bool]$ExpectFailure -or $markers.Count -ne 1) { throw "Unexpected worker result: $output" }
  $result=ConvertFrom-DataSafeTransactionJson $markers[0].Substring('__OB_RESULT__:'.Length)
  if ($result.operationId -cne $id -or $result.destinationId -cne $Fixture.Config.destination.id) { throw 'Wrong result binding.' }
  if ($ExpectFailure -and $result.outcome -notin @('failed','blocked')) { throw "Unexpected success: $output" }
  if ($result.outcome -eq 'verified-unchanged' -and !($output -match '"phase":"checking"')) { throw 'Missing checking phase.' }
  return $result
}

function Test-AppUnchangedVerification($WorkerRoot,[switch]$LockSwapOnly,[switch]$VerificationOnly) {
  $f=New-AppFixture $WorkerRoot
  try {
    Write-DataSafeJson $f.StatusPath ([PSCustomObject]@{lastBackupAt=$null;lastBackupAttemptAt=$null;lastBackupResult=$null;lastBackupMessage='';destinationStatus='Unknown';recentSnapshots=@()})
    $commit=Invoke-AppVerificationWorker $f
    $authority=Read-AppFixtureAuthority $f.Root
    $repo=$authority.repository
    $baseline=[PSCustomObject]@{transactionId=$commit.transactionId;currentManifestId='sha256:'+$authority.pointer.sha256;computerId=$repo.ComputerId;folderName=[IO.Path]::GetFileName($repo.Root);volumeUniqueId='fixture-volume';sourceFingerprint=('a'*64)}
    $clean=$baseline.PSObject.Copy()
    $clean | Add-Member verifiedAt $commit.verifiedAt
    $clean | Add-Member destinationId $f.Config.destination.id
    $status=ConvertFrom-DataSafeTransactionJson ([IO.File]::ReadAllText($f.StatusPath))
    $status | Add-Member appBackups @{$f.Config.destination.id=@{lastClean=$clean}}
    Write-DataSafeJson $f.StatusPath $status
    # Count real Latest Backup hash reads and inject faults only in the copied fixture.
    [IO.File]::AppendAllText((Join-Path $f.Bin DataSafe.AppIntegration.ps1),@'

$script:fixtureHash=(Get-Command Get-DataSafeVerificationDigest).ScriptBlock
function Get-DataSafeVerificationDigest($Path,$ExpectedLength,$Metrics,$OnBytes) {
  if ($Path -like '*\Latest Backup\*') {
    [IO.File]::AppendAllText((Join-Path $PSScriptRoot reads.txt),'x')
    $pending=Join-Path $PSScriptRoot pending-status.json
    if ([IO.File]::Exists($pending)) {
      [IO.File]::Copy($pending,(Join-Path $PSScriptRoot '../status.json'),$true)
      [IO.File]::Delete($pending)
    }
    $swap=Join-Path $PSScriptRoot swap
    if ([IO.File]::Exists($swap)) {
      # Simulate the original volume losing its open handle and another
      # volume mounting with a different lock at the same path mid-read.
      $handle.Dispose()
      [IO.File]::WriteAllText([IO.File]::ReadAllText($swap),'replacement-owner')
      [IO.File]::WriteAllText((Join-Path $PSScriptRoot '../volume.txt'),'replacement-volume')
      [IO.File]::Delete($swap)
    }
    if (Test-Path (Join-Path $PSScriptRoot interrupt)) { throw 'Interrupted verification.' }
  }
  & $script:fixtureHash $Path $ExpectedLength $Metrics $OnBytes
}
'@)
    $before=Get-AppFixtureInventory @{Root=$f.Destination}
    $pending=Join-Path $f.Bin pending-status.json
    $status.appBackups[$f.Config.destination.id].lastAttempt=@{outcome='committed-with-warning'}
    Write-DataSafeJson $pending $status
    $expectedStatus=[IO.File]::ReadAllText($pending)
    $result=Invoke-AppVerificationWorker $f $baseline
    if ([IO.File]::ReadAllText($f.StatusPath) -cne $expectedStatus) { throw 'Worker overwrote newer warning during verification.' }
    if ($result.outcome -cne 'verified-unchanged' -or !$result.freshScan -or !$result.fullTreeVerified -or !$result.verifiedAt -or
        $result.copyBytes -ne 0 -or $result.filesVerified -ne 4 -or $result.bytesVerified -ne 40 -or
        $result.transactionId -cne $commit.transactionId -or $result.baseline.currentManifestId -cne $baseline.currentManifestId -or
        [IO.File]::ReadAllText((Join-Path $f.Bin reads.txt)) -cne 'xxxx' -or $before -cne (Get-AppFixtureInventory @{Root=$f.Destination})) { throw "Bad unchanged verification: $result" }
    Write-Host 'Verified unchanged worker: one destination hash per file and unchanged repository.'
    $file=Join-Path $repo.LatestRoot 'Docs\a.txt'
    $stamp=[IO.File]::GetLastWriteTimeUtc($file)
    $moved=Join-Path $f.Root 'original.txt'
    $extra=Join-Path $repo.LatestRoot unexpected
    $interrupt=Join-Path $f.Bin interrupt
    $volume=Join-Path $f.Root volume.txt
    $identity=Join-Path $f.Root incremental-computer-id.json
    $swap=Join-Path $f.Bin swap
    $lockPath=Join-Path $repo.MetadataRoot operation.lock
    [IO.File]::WriteAllText($swap,$lockPath)
    $failed=Invoke-AppVerificationWorker $f $baseline -ExpectFailure
    if ($failed.message -notmatch 'volume identity' -or ![IO.File]::Exists($lockPath) -or
        [IO.File]::ReadAllText($lockPath) -cne 'replacement-owner') { throw "Lost replacement lock during volume swap: $failed" }
    [IO.File]::Delete($lockPath)
    [IO.File]::WriteAllText($volume,'fixture-volume')
    Write-Host 'Mid-verification swap rejected without deleting the replacement lock.'
    if ($LockSwapOnly) { return }
    foreach ($damage in @('lost-identity','corrupt','missing','extra','redirected','wrong-volume','interrupted','stale')) {
      switch ($damage) {
        'lost-identity' { [IO.File]::Move($identity,$moved) }
        'corrupt' { [IO.File]::WriteAllText($file,'modified-a'); [IO.File]::SetLastWriteTimeUtc($file,$stamp) }
        'missing' { [IO.File]::Move($file,$moved) }
        'extra' { [IO.File]::WriteAllText($extra,'') }
        'redirected' { $null=New-Item -ItemType Junction -Path $extra -Target $f.Source }
        'wrong-volume' { [IO.File]::WriteAllText($volume,'another-volume') }
        'interrupted' { [IO.File]::WriteAllText($interrupt,'') }
        'stale' { $baseline.transactionId=[guid]::NewGuid().ToString() }
      }
      try { $null=Invoke-AppVerificationWorker $f $baseline -ExpectFailure }
      finally {
        switch ($damage) {
          'lost-identity' {
            if ([IO.File]::Exists($identity)) { throw 'Verification initialized a new identity.' }
            [IO.File]::Move($moved,$identity)
          }
          'corrupt' { [IO.File]::WriteAllText($file,'original-a'); [IO.File]::SetLastWriteTimeUtc($file,$stamp) }
          'missing' { [IO.File]::Move($moved,$file) }
          'extra' { [IO.File]::Delete($extra) }
          'redirected' { [IO.Directory]::Delete($extra) }
          'wrong-volume' { [IO.File]::WriteAllText($volume,'fixture-volume') }
          'interrupted' { [IO.File]::Delete($interrupt) }
          'stale' { $baseline.transactionId=$commit.transactionId }
        }
      }
      if ($before -cne (Get-AppFixtureInventory @{Root=$f.Destination})) { throw "Verification modified repository during $damage." }
    }
    Write-Host 'Rejected damaged, redirected, swapped, interrupted and stale verification.'
    if ($VerificationOnly) { return }
    $source=Join-Path $f.Source a.txt
    $renamed=Join-Path $f.Source renamed.txt
    foreach ($change in @('content','empty-file','directory','metadata','rename','delete','ordinary')) {
      switch ($change) {
        'content' {
          $time=[IO.File]::GetLastWriteTimeUtc($source)
          [IO.File]::WriteAllText($source,'modified-a')
          [IO.File]::SetLastWriteTimeUtc($source,$time)
        }
        'empty-file' { [IO.File]::WriteAllText((Join-Path $f.Source empty),'') }
        'directory' { $null=[IO.Directory]::CreateDirectory((Join-Path $f.Source folder)) }
        'metadata' { [IO.File]::SetLastWriteTimeUtc($source,$time.AddMinutes(-1)) }
        'rename' { [IO.File]::Move($source,$renamed) }
        'delete' { [IO.File]::Delete($renamed) }
        'ordinary' { $baseline=$null }
      }
      $next=Invoke-AppVerificationWorker $f $baseline
      if ($next.outcome -cne 'committed' -or $next.transactionId -ceq $commit.transactionId -or
          ($change -eq 'content' -and [IO.File]::ReadAllText($file) -cne 'modified-a')) { throw "Expected new commit for $change." }
      $commit=$next
      if ($baseline) {
        $pointer=Read-DataSafeCurrentPointer $repo
        $baseline.transactionId=$clean.transactionId=$pointer.transactionId
        $baseline.currentManifestId=$clean.currentManifestId='sha256:'+$pointer.sha256
        $clean.verifiedAt=$commit.verifiedAt
        Write-DataSafeJson $f.StatusPath $status
      }
      Write-Host "New transaction for $change."
    }
  } finally { Remove-AppFixture $f }
}

function Invoke-AppCatalog($Fixture,[string]$Action='Inspect',[string]$ComputerId='',[string]$LocationId='',[int]$ExpectedExit=0,[hashtable]$Times,[string]$Stage) {
  $start=New-Object Diagnostics.ProcessStartInfo
  $start.FileName=(Get-Process -Id $PID).Path; $start.UseShellExecute=$false; $start.CreateNoWindow=$true
  $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
  $start.Arguments='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -ConfigPath "{1}" -StatusPath "{2}" -Action {3}' -f (Join-Path $Fixture.Bin 'inspect-backup-catalog.ps1'),$Fixture.ConfigPath,$Fixture.StatusPath,$Action
  if ($ComputerId) { $start.Arguments+=' -ComputerId "'+$ComputerId+'"' }; if ($LocationId) { $start.Arguments+=' -LocationId "'+$LocationId+'"' }
  if ($null -ne $Times) { $start.Arguments+=' -MeasureBackup' }
  $timer=[Diagnostics.Stopwatch]::StartNew()
  $p=[Diagnostics.Process]::Start($start); $stdout=$p.StandardOutput.ReadToEnd(); $stderr=$p.StandardError.ReadToEnd(); $p.WaitForExit()
  if ($null -ne $Times) {
    $Times[$Stage+'Ms']=$timer.ElapsedMilliseconds
    $metric=@($stdout -split '\r?\n' | Where-Object { $_ -like '__OB_METRICS__:*catalogMs*' })
    $Times[$Stage+'CatalogMs']=(ConvertFrom-Json $metric[0].Substring('__OB_METRICS__:'.Length)).catalogMs
  }
  if ($p.ExitCode -ne $ExpectedExit) { throw "Catalog exit $($p.ExitCode), expected $ExpectedExit : $stderr $stdout" }
  $markers=@($stdout -split '\r?\n' | Where-Object { $_.StartsWith('__OB_RESULT__:') })
  if ($markers.Count -ne 1) { throw "Expected exactly one result marker: $stdout $stderr" }
  $json=$markers[0].Substring('__OB_RESULT__:'.Length)
  if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) { return ConvertFrom-Json $json -DateKind String }
  return ConvertFrom-Json $json
}

# These helpers are used only in fresh fixture processes. No production module
# gains a fault switch or alternate volume provider.
function Assert-AppFixtureRoot([string]$Root) {
  $full=[IO.Path]::GetFullPath($Root)
  if ([IO.Path]::GetDirectoryName($full).TrimEnd('\') -ine [IO.Path]::GetTempPath().TrimEnd('\') -or [IO.Path]::GetFileName($full) -cnotmatch '^datasafe-app-[0-9a-f]{32}$') { throw 'Not a GUID-owned app fixture.' }
  Assert-DataSafeNoReparsePath $full
  return $full
}
function Read-AppFixtureAuthority([string]$Root) {
  $root=Assert-AppFixtureRoot $Root
  $repositories=@([IO.Directory]::GetDirectories((Join-Path $root 'drive/DataSafe Backups')))
  if ($repositories.Count -ne 1) { throw 'Expected exactly one fixture repository.' }
  $repo=Read-DataSafeRepository $repositories[0]
  $pointer=Read-DataSafeCurrentPointer $repo
  if ($null -eq $pointer) { throw 'No committed fixture authority.' }
  $manifest=Read-DataSafeManifest (Join-Path $repo.MetadataRoot $pointer.manifestPath)
  Assert-DataSafeTransactionTree $repo $manifest -Metadata
  return [PSCustomObject]@{repository=$repo;pointer=$pointer;manifest=$manifest}
}
function Invoke-AppFixtureInterruption([string]$Root,[ValidateSet('warning','rollback')][string]$Mode) {
  $root=Assert-AppFixtureRoot $Root
  $authority=Read-AppFixtureAuthority $root; $repo=$authority.repository
  $source=Join-Path $root source
  [IO.File]::WriteAllText((Join-Path $source a.txt),('interrupted-'+$Mode+'-new-bytes'))
  $manifest=New-DataSafeSourceManifest @([PSCustomObject]@{id='docs';path=$source;relativeDestination=@('Docs')})
  $plan=New-DataSafeIncrementalPlan $repo $authority.manifest $manifest (Get-DataSafeDestinationCapabilities $repo.Root) (Get-DataSafeFreeBytes $repo.Root)
  if ($plan.BlockingErrors.Count -or $plan.DeletionReviewRequired) { throw 'Interruption fixture plan blocked.' }
  $tx=New-DataSafeTransaction $repo $plan; $owner=Get-DataSafeTransactionOwner $tx; $handle=$null
  try {
    $null=Stage-DataSafeTransaction $tx
    if ($Mode -ceq 'warning') {
      $stopped=$false
      try { $null=Invoke-DataSafeTransaction $tx { param($boundary) if ($boundary.Phase -ceq 'pointer') { throw 'app fixture interrupted after pointer' } } }
      catch { if ($_.Exception.Message -notmatch 'app fixture interrupted after pointer') { throw }; $stopped=$true }
      if (-not $stopped) { throw 'Pointer interruption boundary was not reached.' }
      # Keep the real readable applying journal but prevent its atomic rename.
      # Windows sharing rules force qualified JournalFinalizationFailed recovery.
      $handle=[IO.File]::Open((Join-Path $repo.TransactionRoot ($tx.transactionId+'.json')),[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    } else {
      # Reach the real archive mutation before durable rollback intent. Recovery
      # must restore prior authority while leaving journal-owned history residue.
      $stopped=$false
      try { $null=Invoke-DataSafeTransaction $tx { param($boundary) if ($boundary.Phase -ceq 'archived') { throw 'app fixture interrupted after archive' } } }
      catch { if ($_.Exception.Message -notmatch 'app fixture interrupted after archive') { throw }; $stopped=$true }
      if (-not $stopped) { throw 'Archive interruption boundary was not reached.' }
      Set-DataSafeTransactionState $tx rollingBack
    }
    if ($null -ne $owner.Handle) { Release-DataSafeOperationLock $owner.Handle (ConvertTo-DataSafeExtendedPath $owner.LockPath); $owner.Handle=$null }
    Write-DataSafeJson (Join-Path $root 'fault-ready.json') ([PSCustomObject]@{transactionId=$tx.transactionId;mode=$Mode})
    if ($Mode -ceq 'warning') {
      $deadline=[DateTime]::UtcNow.AddSeconds(120)
      while (-not [IO.File]::Exists((Join-Path $root 'fault-release'))) {
        if ([DateTime]::UtcNow -gt $deadline) { throw 'Fixture fault release timed out.' }
        Start-Sleep -Milliseconds 50
      }
    }
  } finally {
    if ($null -ne $handle) { $handle.Dispose() }
    if ($null -ne $owner.Handle) { Release-DataSafeOperationLock $owner.Handle (ConvertTo-DataSafeExtendedPath $owner.LockPath); $owner.Handle=$null }
  }
}
