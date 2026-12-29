param([switch]$Smoke)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../../windows/DataSafe.Transaction.ps1')
. (Join-Path $PSScriptRoot 'AppIntegrationTestHelpers.ps1')

function Assert-Sample($Sample,$Verify,$Count,$Bytes) {
  if (!$Sample) { throw 'Missing worker and read observations.' }
  $beforeJournalCount=$Sample.beforeJournals
  $afterJournalCount=$Sample.afterJournals
  $r=$Sample.result
  if (!$r.freshScan -or $r.copyBytes -ne 0 -or $r.scanCounts.unchanged -ne $Count -or
      !$Sample.restoreParity -or $Sample.sourceHashes -ne $Count -or
      $Sample.times.distinctSourceHashes -ne $Count -or $Sample.times.distinctLatestHashes -ne $Count -or
      $Sample.times.filesChecked -ne $Count -or $Sample.times.bytesScanned -ne $Bytes) {
    throw 'Incomplete source scan, unexpected copy, or restore mismatch.'
  }
  if ($Verify) {
    if ($r.outcome -cne 'verified-unchanged' -or !$r.fullTreeVerified -or
        $r.filesVerified -ne $Count -or $r.bytesVerified -ne $Bytes -or
        $Sample.latestHashes -ne $Count -or !($afterJournalCount -eq $beforeJournalCount) -or
        $Sample.beforeVersion -cne $r.transactionId -or $Sample.beforeManifest -cne $Sample.afterManifest) {
      throw 'Expected one complete Latest pass and stable transaction, manifest and journal count.'
    }
  } elseif ($r.outcome -cne 'committed' -or $Sample.beforeVersion -ceq $r.transactionId -or
            $afterJournalCount -ne ($beforeJournalCount+1) -or $Sample.latestHashes -lt $Count) {
    throw 'Expected ordinary commit and destination validation.'
  }
}

function Initialize-Sample($F,$Case) {
  Write-DataSafeJson $F.StatusPath ([PSCustomObject]@{lastBackupAt=$null;lastBackupAttemptAt=$null;lastBackupResult=$null;lastBackupMessage='';destinationStatus='Unknown';recentSnapshots=@()})
  if ($Case -in 'GB','Small') {
    $n=if ($Case -eq 'GB') { 25 } else { 1000 }
    $size=if ($Case -eq 'GB') { 40000000 } else { 128 }
    $random=[Random]::new(42)
    $buffer=[byte[]]::new($size)
    for ($i=0;$i -lt $n;$i++) {
      $random.NextBytes($buffer)
      $name=if ($i -lt 4) { [char](97+$i) } else { $i }
      $path=Join-Path $F.Source "$name.txt"
      [IO.File]::WriteAllBytes($path,$buffer)
      [IO.File]::SetLastWriteTimeUtc($path,[datetime]'2025-01-01Z')
    }
  }
  $app=Join-Path $F.Bin DataSafe.AppIntegration.ps1
  $original=[IO.File]::ReadAllBytes($app)
  if ($Case -in 'GB','Small') {
    # Setup only: batch the O(files^2) transient journal saves until the next
    # owner check. Retain validation and full durable committed journals.
    [IO.File]::AppendAllText($app,({
      $script:save=(Get-Command Save-DataSafeOwnedTransaction).ScriptBlock
      $script:getOwner=(Get-Command Get-DataSafeTransactionOwner).ScriptBlock
      $script:pendingSave=$null
      function Save-DataSafeOwnedTransaction($Owner) {
        if ($Owner.Transaction.state -in 'staging','applying') { $script:pendingSave=$Owner }
        else { $script:pendingSave=$null; & $script:save $Owner }
      }
      function Get-DataSafeTransactionOwner($Transaction) {
        if ($script:pendingSave) { & $script:save $script:pendingSave; $script:pendingSave=$null }
        & $script:getOwner $Transaction
      }
    }).ToString())
  }
  $history=if ($Case -eq 'History') { 30 } else { 1 }
  try {
    for ($i=0;$i -lt $history;$i++) {
      $commit=Invoke-AppVerificationWorker $F
      if ($commit.outcome -cne 'committed') { throw 'Fixture seed failed.' }
    }
  } finally { [IO.File]::WriteAllBytes($app,$original) }
  $authority=Read-AppFixtureAuthority $F.Root
  $repo=$authority.repository
  if ([IO.Directory]::GetFiles($repo.TransactionRoot).Length -ne $history) { throw 'Wrong seed journal count.' }
  $baseline=[PSCustomObject]@{transactionId=$commit.transactionId;currentManifestId='sha256:'+$authority.pointer.sha256;computerId=$repo.ComputerId;folderName=[IO.Path]::GetFileName($repo.Root);volumeUniqueId='fixture-volume';sourceFingerprint=('a'*64)}
  $clean=$baseline.PSObject.Copy()
  $clean | Add-Member verifiedAt $commit.verifiedAt
  $clean | Add-Member destinationId $F.Config.destination.id
  $status=ConvertFrom-DataSafeTransactionJson ([IO.File]::ReadAllText($F.StatusPath))
  $status | Add-Member appBackups @{$F.Config.destination.id=@{lastClean=$clean}}
  Write-DataSafeJson $F.StatusPath $status
  # Each measured worker starts fresh. Count completed hashes, not progress events.
  [IO.File]::AppendAllText($app,({
    $script:hashFile=(Get-Command Get-DataSafeSha256).ScriptBlock
    $script:verifyFile=(Get-Command Get-DataSafeVerificationDigest).ScriptBlock
    $script:seenFiles=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    function Get-DataSafeSha256($Path) {
      $digest=& $script:hashFile $Path
      Record-HashRead $Path
      $digest
    }
    function Get-DataSafeVerificationDigest($Path,$ExpectedLength,$Metrics,$OnBytes) {
      $digest=& $script:verifyFile $Path $ExpectedLength $Metrics $OnBytes
      Record-HashRead $Path
      $digest
    }
    function Record-HashRead($Path) {
      if ($Path -like '*\Latest Backup\*') {
        [Console]::WriteLine('__READ_LATEST__')
        if ($script:seenFiles.Add([IO.Path]::GetFullPath($Path))) { [Console]::WriteLine('__FIRST_LATEST__') }
      }
      elseif ($Path -like '*\datasafe-app-*\source\*') {
        [Console]::WriteLine('__READ_SOURCE__')
        if ($script:seenFiles.Add([IO.Path]::GetFullPath($Path))) { [Console]::WriteLine('__FIRST_SOURCE__') }
      }
    }
  }).ToString())
  return @{repo=$repo;baseline=$baseline}
}

function Measure-Sample($F,$Seed,$Verify) {
  $repo=$Seed.repo
  $files=[IO.Directory]::GetFiles($F.Source)
  $sample=@{beforeJournals=[IO.Directory]::GetFiles($repo.TransactionRoot).Length}
  $times=@{}
  $baseline=if ($Verify) { $Seed.baseline }
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $before=Invoke-AppCatalog $F -Times $times -Stage before
  $r=Invoke-AppVerificationWorker $F $baseline -Times $times
  $after=Invoke-AppCatalog $F -Times $times -Stage confirmation
  $times.endToEndMs=$clock.ElapsedMilliseconds
  foreach ($catalog in @($before,$after)) {
    if ($catalog.state -cne 'committed' -or !$catalog.volumeMatch -or !$catalog.repositories[0].ownedByCurrentComputer) { throw 'Unconfirmed catalog.' }
  }
  if ($after.repositories[0].currentTransactionId -cne $r.transactionId) { throw 'Wrong confirmed version.' }
  $sample.beforeVersion=$before.repositories[0].currentTransactionId
  $sample.beforeManifest=$before.repositories[0].currentManifestId
  $sample.afterManifest=$after.repositories[0].currentManifestId
  $sample.afterJournals=[IO.Directory]::GetFiles($repo.TransactionRoot).Length
  $sample.result=$r
  $sample.times=$times
  $sample.latestHashes=$times.latestHashes
  $sample.sourceHashes=$times.sourceHashes
  $sample.restoreParity=$true
  $bytes=0L
  foreach ($file in $files) {
    $bytes+=([IO.FileInfo]$file).Length
    $latest=Join-Path $repo.LatestRoot ('Docs/'+[IO.Path]::GetFileName($file))
    if ((Get-DataSafeSha256 $file) -cne (Get-DataSafeSha256 $latest)) { $sample.restoreParity=$false }
  }
  Assert-Sample $sample $Verify $files.Length $bytes
  return @{startingJournals=$sample.beforeJournals;times=$times}
}

$cases=if ($Smoke) { 'Smoke' } else { 'GB','Small','History' }
foreach ($caseName in $cases) {
  foreach ($verify in @($false,$true)) {
    $f=New-AppFixture
    try {
      Write-Host "Preparing $caseName verify=$verify"
      $seed=Initialize-Sample $f $caseName
      $runs=@(foreach ($iteration in 1..3) {
        Write-Host "Measuring $caseName verify=$verify run=$iteration"
        Measure-Sample $f $seed $verify
      })
      # Only the first run starts with matched histories. Each ordinary
      # commit grows its journal, so three-run medians describe repeated use.
      $median=[ordered]@{}
      foreach ($key in $runs[0].times.Keys) {
        $median[$key]=@($runs | ForEach-Object { $_.times[$key] } | Sort-Object)[1]
      }
      $report=[ordered]@{
        case=$caseName;verify=$verify
        startingJournalCounts=@($runs | ForEach-Object { $_.startingJournals })
        matchedFirstRun=$runs[0].times
        repeatedUseMedian=$median
      }
      Write-Host (ConvertTo-Json $report -Compress)
    } catch {
      Write-Warning "Preserved failed fixture: $($f.Root)"
      throw
    }
    Remove-AppFixture $f
  }
}
