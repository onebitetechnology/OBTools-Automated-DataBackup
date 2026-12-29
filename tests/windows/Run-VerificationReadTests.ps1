$ErrorActionPreference='Stop'
$windowsRoot=Join-Path $PSScriptRoot '../../windows'
. (Join-Path $windowsRoot DataSafe.Transaction.ps1)
. (Join-Path $PSScriptRoot AppIntegrationTestHelpers.ps1)

Add-Type @'
using System;
using System.IO;
public sealed class ShortReader : MemoryStream {
    public int FailAt = -1;
    public ShortReader(byte[] bytes) : base(bytes) {}
    public override int Read(byte[] buffer, int offset, int count) {
        if (Position == FailAt) throw new IOException("Injected read fault");
        return base.Read(buffer, offset, Math.Min(count, 3));
    }
}
'@

function Test-Stream($Path,$Length,$FailAt,$Failure) {
  $streamFixture=[ShortReader]::new([IO.File]::ReadAllBytes($Path))
  $streamFixture.FailAt=$FailAt
  $deltas=[Collections.Generic.List[int]]::new()
  try {
    $actual=Get-DataSafeVerificationDigest $Path $Length $null {param($delta) $deltas.Add($delta)} $streamFixture
  } catch {
    if (!$Failure -or $_.Exception.Message -notmatch $Failure) { throw }
    if ($streamFixture.CanRead) { throw 'Leaked failed read.' }
    return
  }
  if ($Failure -or $streamFixture.CanRead -or $actual -cne (Get-DataSafeFileDigest $Path) -or ($deltas -join ',') -ne '3,3,3,1') {
    throw 'Incorrect short read handling.'
  }
}

$f=New-AppFixture $windowsRoot
try {
  $path=Join-Path $f.Root fixture
  foreach ($size in @(0,10,(1MB+1))) {
    $buffer=[byte[]]::new($size)
    [Random]::new(91).NextBytes($buffer)
    [IO.File]::WriteAllBytes($path,$buffer)
    $actual=Get-DataSafeVerificationDigest $path $size
    if ($actual -cne (Get-DataSafeFileDigest $path)) { throw "Digest mismatch at $size." }
    if ($size -eq 10) {
      Test-Stream $path 10 -1 ''
      Test-Stream $path 11 -1 'premature'
      Test-Stream $path 9 -1 'extra'
      Test-Stream $path 10 6 'Injected read fault'
    }
  }
  $events=[Collections.Generic.List[object]]::new()
  $clock=@{ElapsedMilliseconds=0}
  $metrics=New-DataSafeVerificationMetrics
  $report=New-DataSafeVerificationProgress $metrics 1 $size {param($work) $events.Add($work)} $clock
  & $report 0 $metrics -Boundary
  $entry=@{entryType='file';length=$size;sha256=$actual}
  $clock.ElapsedMilliseconds=500
  if (!(Test-DataSafeTransactionObject $path $entry -VerificationMetrics $metrics -OnBytes $report)) { throw 'Unexpected mismatch.' }
  & $report 0 $metrics -Boundary
  if ($events.Count -ne 3 -or $events[0].verifiedBytes -ne 0 -or $events[1].verifiedBytes -ne 1MB -or
      $events[1].verifiedFiles -ne 0 -or $events[2].verifiedFiles -ne 1 -or $events[2].verifiedBytes -ne $size -or
      $events[2].verificationTotalBytes -ne $size -or $events[2].verificationTotalFiles -ne 1) { throw 'Incorrect checking progress.' }
  $events.Clear()
  $metrics=New-DataSafeVerificationMetrics
  $report=New-DataSafeVerificationProgress $metrics 1 $size {param($work) $events.Add($work)} $clock
  $entry.sha256='incorrect'
  if (Test-DataSafeTransactionObject $path $entry -VerificationMetrics $metrics -OnBytes $report) { throw 'Missed bad digest.' }
  if ($events.Count -gt 1 -or ($events.Count -and $events[0].verifiedFiles)) { throw 'Reported failed file.' }
  Write-Host 'Full reads and checking progress passed: empty, partial block, short reads, premature EOF, extra bytes and injected IO fault.'
} finally { Remove-AppFixture $f }

Test-AppUnchangedVerification $windowsRoot -VerificationOnly
