function Assert-RepositorySample($Sample,$Kind,$Depth) {
  if ($Sample.workerMs -le 0 -or $Sample.recovery -cne 'none') { throw 'Invalid sample: time or recovery' }
  if ($Kind -eq 'History') {
    if ($Sample['inspectMs'] -le 0 -or $Sample.catalogMs -le 0 -or $Sample.transactions -lt $Depth -or $Sample.reads -le 0 -or $Sample.conversions -le 0 -or
        $Sample.depth -ne $Depth -or $Sample.after -ne $Depth -or $Sample.copied -ne 0 -or
        $Sample.badState -cne 'invalid' -or $Sample.pendingState -cne 'recovery-required') {
      throw 'Invalid sample: catalog, unchanged, damage or recovery probe'
    }
  } elseif ($Kind -ne 'Save' -or $Sample.applyMs -le 0 -or $Sample.before -ne 1 -or $Sample.after -ne 2 -or
            $Sample.previous -ne 1 -or $Sample.copied -ne 50000000 -or !$Sample.original -or !$Sample.edited -or
            $Sample.original -ceq $Sample.edited -or $Sample.archived -cne $Sample.original -or $Sample.latest -cne $Sample.edited) {
    throw 'Invalid sample: save timing, version counts or independent hashes'
  }
}

function Measure-SaveSample($Seed) {
  $f=$Seed.fixture
  $repo=$Seed.repo
  if ((Invoke-AppCatalog $f).state -cne 'committed') { throw 'Unusable save seed.' }
  $sample=@{before=[IO.Directory]::GetFiles($repo.TransactionRoot).Length;original=(Get-FileHash $Seed.source).Hash}
  $file=[IO.File]::OpenWrite($Seed.source)
  try { $file.Position=25000000; $file.WriteByte(1) } finally { $file.Dispose() }
  [IO.File]::SetLastWriteTimeUtc($Seed.source,[datetime]'2025-01-01Z')
  $sample.edited=(Get-FileHash $Seed.source).Hash
  $id=[guid]::NewGuid().ToString()
  $shell=(Get-Process -Id $PID).Path
  $engine=Join-Path $f.Bin backup-engine.ps1
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $out=& $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $engine -ConfigPath $f.ConfigPath -StatusPath $f.StatusPath -ManualBetaRun -AppOperationId $id -MeasureBackup
  $sample.workerMs=$clock.ElapsedMilliseconds
  $result=@($out -clike '__OB_RESULT__:*')
  $metric=@($out -clike '__OB_METRICS__:*"applyMs"*')
  if ($LASTEXITCODE -ne 0 -or $result.Count -ne 1 -or $metric.Count -ne 1) { throw 'Missing successful save or apply timing.' }
  $sample.applyMs=(ConvertFrom-Json $metric[0].Substring('__OB_METRICS__:'.Length)).applyMs
  $r=ConvertFrom-DataSafeTransactionJson $result[0].Substring('__OB_RESULT__:'.Length)
  $authority=Read-AppFixtureAuthority $f.Root
  if ($r.outcome -cne 'committed' -or !$r.freshScan -or $r.operationId -cne $id -or
      $r.destinationId -cne $f.Config.destination.id -or $r.historyCounts.previousVersions -ne 1 -or
      $r.transactionId -ceq $Seed.baseline.transactionId -or $r.transactionId -cne $authority.pointer.transactionId) {
    throw 'Unexpected changed-save result.'
  }
  $sample.copied=$r.copyBytes
  $sample.recovery=$r.recoveryAction
  $sample.after=[IO.Directory]::GetFiles($repo.TransactionRoot).Length
  $versions=[IO.Directory]::GetFiles($repo.HistoryRoot,'*',[IO.SearchOption]::AllDirectories)
  $sample.previous=$versions.Length
  $sample.archived=(Get-FileHash $versions[0]).Hash
  $sample.latest=(Get-FileHash (Join-Path $repo.LatestRoot 'Docs/a.txt')).Hash
  Assert-RepositorySample $sample Save 1
  foreach ($key in 'original','edited','archived','latest') { $sample.Remove($key) }
  return $sample
}

function Enable-CatalogCounters($F) {
  # Only the disposable inspection script is instrumented; never the backup worker.
  $path=Join-Path $F.Bin inspect-backup-catalog.ps1
  $source=[IO.File]::ReadAllText($path)
  $call='$projection=Get-DataSafeAppCatalog $config $ConfigPath'
  $counters=@'
$script:counts=@{transactions=0;reads=0;conversions=0}
$script:validate=(Get-Command Assert-DataSafeTransactionSchema).ScriptBlock
$script:readManifest=(Get-Command Read-DataSafeManifest).ScriptBlock
$script:convertManifest=(Get-Command ConvertTo-DataSafeValidatedManifest).ScriptBlock
function Assert-DataSafeTransactionSchema($Transaction,$Path) {
  $script:counts.transactions++
  & $script:validate $Transaction $Path
}
function Read-DataSafeManifest($Path) {
  $script:counts.reads++
  & $script:readManifest $Path
}
function ConvertTo-DataSafeValidatedManifest($Manifest) {
  $script:counts.conversions++
  & $script:convertManifest $Manifest
}
'@
  $before='if ($MeasureBackup) { $catalogClock = [Diagnostics.Stopwatch]::StartNew() }'
  $after='$result=$projection.Catalog'
  if (!$source.Contains($before) -or !$source.Contains($after) -or !$source.Contains($call)) { throw 'Catalog instrumentation anchors changed.' }
  $write='[IO.File]::WriteAllText((Join-Path $PSScriptRoot counts.json),(ConvertTo-Json $script:counts))'
  [IO.File]::WriteAllText($path,$source.Replace($before,$counters+[Environment]::NewLine+$before).Replace($after,$write+[Environment]::NewLine+$after),[Text.Encoding]::UTF8)
}

function Measure-HistorySample($Seed) {
  $f=$Seed.fixture
  $repo=$Seed.repo
  $before=Get-AppFixtureInventory @{Root=$f.Destination}
  $sample=@{depth=[IO.Directory]::GetFiles($repo.TransactionRoot).Length}
  $counts=Join-Path $f.Bin counts.json
  [IO.File]::Delete($counts)
  $catalog=Invoke-AppCatalog $f -Times $sample -Stage inspect
  if ($catalog.state -cne 'committed' -or !$catalog.repositories[0].capabilities.browse -or
      !$catalog.repositories[0].capabilities.manualBackup) { throw 'Unusable catalog.' }
  $sample.catalogMs=$sample.inspectCatalogMs
  $sample.Remove('inspectCatalogMs')
  $observed=ConvertFrom-Json ([IO.File]::ReadAllText($counts))
  foreach ($key in 'transactions','reads','conversions') { $sample[$key]=$observed.$key }
  $times=@{}
  $r=Invoke-AppVerificationWorker $f $Seed.baseline -Times $times
  if ($r.outcome -cne 'verified-unchanged' -or !$r.freshScan -or !$r.fullTreeVerified -or $r.filesVerified -ne 1 -or
      $r.bytesVerified -ne 10 -or $r.transactionId -cne $Seed.baseline.transactionId -or
      $before -cne (Get-AppFixtureInventory @{Root=$f.Destination})) { throw 'Unchanged verification or repository stability failed.' }
  $sample.workerMs=$times.workerMs
  $sample.copied=$r.copyBytes
  $sample.recovery=$r.recoveryAction
  $sample.after=[IO.Directory]::GetFiles($repo.TransactionRoot).Length
  return $sample
}

function Test-HistoryProbes($Seed) {
  $f=$Seed.fixture
  # Smoke also damages a non-current committed journal, never the current one.
  if ($Seed.baseline.transactionId -ceq [IO.Path]::GetFileNameWithoutExtension($Seed.first)) {
    $null=Add-HistoryRecord $f $Seed.repo
    if ((Invoke-AppCatalog $f).state -cne 'committed') { throw 'Bad pre-damage catalog.' }
  }
  $path=$Seed.first
  $stamp=[IO.File]::GetLastWriteTimeUtc($path)
  $bytes=[IO.File]::ReadAllBytes($path)
  $bad=$bytes.Clone()
  $bad[0]=33
  try {
    [IO.File]::WriteAllBytes($path,$bad)
    [IO.File]::SetLastWriteTimeUtc($path,$stamp)
    if ([IO.File]::GetLastWriteTimeUtc($path) -ne $stamp -or (Get-Item $path).Length -ne $bytes.Length) { throw 'Damage changed metadata.' }
    $damage=Invoke-AppCatalog $f
    if ($damage.repositories[0].capabilities.manualBackup -or $damage.repositories[0].capabilities.browse) { throw 'Damage granted authority.' }
  } finally {
    [IO.File]::WriteAllBytes($path,$bytes)
    [IO.File]::SetLastWriteTimeUtc($path,$stamp)
  }
  [IO.File]::WriteAllText($Seed.source,'pending')
  $null=Add-HistoryRecord $f $Seed.repo -Pending
  $pending=Invoke-AppCatalog $f
  if (!$pending.repositories[0].capabilities.manualBackup -or $pending.repositories[0].capabilities.browse) { throw 'Wrong pending recovery permissions.' }
  return @{badState=$damage.state;pendingState=$pending.state}
}

function Add-HistoryRecord($F,$Repo,[switch]$Pending) {
  $pointer=Read-DataSafeCurrentPointer $Repo
  $old=if ($pointer) { Read-DataSafeManifest (Join-Path $Repo.MetadataRoot $pointer.manifestPath) }
  $jobs=$F.Config.jobs
  $new=New-DataSafeSourceManifest $jobs $old -ApplyWorkerExclusions
  $plan=New-DataSafeIncrementalPlan $Repo $old $new (Get-DataSafeDestinationCapabilities $Repo.Root) (Get-DataSafeFreeBytes $Repo.Root) -SourceEvidence @(Get-DataSafeSourceEvidence $jobs)
  if ($plan.BlockingErrors.Count -or $plan.DeletionReviewRequired) { throw 'Blocked fixture plan.' }
  $tx=New-DataSafeTransaction $Repo $plan
  $owner=Get-DataSafeTransactionOwner $tx
  try {
    $null=Stage-DataSafeTransaction $tx
    if (!$Pending -and (Invoke-DataSafeTransaction $tx).FinalState -cne 'committed') { throw 'Seed commit failed.' }
    return $tx.transactionId
  } finally {
    if ($owner.Handle) {
      Release-DataSafeOperationLock $owner.Handle (ConvertTo-DataSafeExtendedPath $owner.LockPath)
      $owner.Handle=$null
    }
  }
}

function Initialize-RepositorySample($F,$Depth,[switch]$Large) {
  foreach ($name in 'b.txt','c.txt','d.txt') { [IO.File]::Delete((Join-Path $F.Source $name)) }
  $path=Join-Path $F.Source a.txt
  if ($Large) { [IO.File]::WriteAllBytes($path,[byte[]]::new(50000000)) }
  [IO.File]::SetLastWriteTimeUtc($path,[datetime]'2025-01-01Z')
  $id=[guid]::NewGuid().ToString('D')
  Write-DataSafeJson (Join-Path $F.Root incremental-computer-id.json) ([PSCustomObject]@{formatVersion=1;computerId=$id})
  $repo=Initialize-DataSafeRepository $F.Destination $F.Config.computerName $id
  $expectedVersions=@()
  for ($i=1;$i -le $Depth;$i++) {
    if (!$Large) {
      [IO.File]::WriteAllText($path,('sample-{0:000}' -f $i))
      if ($i -lt $Depth) { $expectedVersions+=(Get-FileHash $path).Hash }
      [IO.File]::SetLastWriteTimeUtc($path,([datetime]'2025-01-01Z').AddMinutes($i))
    }
    $txId=Add-HistoryRecord $F $repo
    if ($i -eq 1) { $first=Join-Path $repo.TransactionRoot ($txId+'.json') }
  }
  $authority=Read-AppFixtureAuthority $F.Root
  $pointer=$authority.pointer
  $versions=[IO.Directory]::GetFiles($repo.HistoryRoot,'*',[IO.SearchOption]::AllDirectories)
  $actualVersions=@(foreach ($version in $versions) { (Get-FileHash $version).Hash })
  if ((($actualVersions | Sort-Object) -join ',') -cne (($expectedVersions | Sort-Object) -join ',')) {
    throw 'Seeded earlier versions do not match source history.'
  }
  if ($pointer.transactionId -cne $txId -or [IO.Directory]::GetFiles($repo.TransactionRoot).Length -ne $Depth -or
      (Get-FileHash $path).Hash -cne (Get-FileHash (Join-Path $repo.LatestRoot 'Docs/a.txt')).Hash) { throw 'Bad seed authority.' }
  $baseline=[PSCustomObject]@{transactionId=$txId;currentManifestId='sha256:'+$pointer.sha256;computerId=$id;folderName=[IO.Path]::GetFileName($repo.Root);volumeUniqueId='fixture-volume';sourceFingerprint=('a'*64)}
  $clean=$baseline.PSObject.Copy()
  $clean | Add-Member verifiedAt ([datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ'))
  $clean | Add-Member destinationId $F.Config.destination.id
  Write-DataSafeJson $F.StatusPath ([PSCustomObject]@{lastBackupAt=$null;lastBackupAttemptAt=$null;lastBackupResult=$null;lastBackupMessage='';destinationStatus='Unknown';recentSnapshots=@();appBackups=@{$F.Config.destination.id=@{lastClean=$clean}}})
  return @{fixture=$F;repo=$repo;first=$first;baseline=$baseline;source=$path}
}
