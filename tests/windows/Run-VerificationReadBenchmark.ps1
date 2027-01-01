$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../../windows/DataSafe.Transaction.ps1')
. (Join-Path $PSScriptRoot AppIntegrationTestHelpers.ps1)

# Preserve ComputeHash(Stream)'s runtime-dependent request sizes. Count the
# application calls (including EOF), not filesystem or device operations.
Add-Type @'
using System;
using System.IO;
using System.Diagnostics;
public sealed class BaselineReader : FileStream {
    public long Reads, Bytes;
    public Stopwatch ReadClock = new Stopwatch();
    public BaselineReader(string path) : base(path, FileMode.Open, FileAccess.Read, FileShare.Read) {}
    public override int Read(byte[] buffer, int offset, int count) {
        Reads++;
        ReadClock.Start();
        int n = base.Read(buffer, offset, count);
        ReadClock.Stop();
        Bytes += n;
        return n;
    }
}
'@

function Get-DataSafeSha256($Path) {
  $extended=ConvertTo-DataSafeExtendedPath $Path
  if (![IO.File]::Exists($extended)) { throw 'Baseline file missing.' }
  $stream=[BaselineReader]::new($extended)
  try {
    $algorithm=[Security.Cryptography.SHA256]::Create()
    try {
      $counters.HashClock.Start()
      $digest=$algorithm.ComputeHash($stream)
      $counters.HashClock.Stop()
      $counters.Reads+=$stream.Reads
      $counters.Bytes+=$stream.Bytes
      return [BitConverter]::ToString($digest).Replace('-','')
    } finally { $algorithm.Dispose() }
  } finally { $stream.Dispose() }
}

function Measure-Reader($Mode,$Files,$Bytes) {
  $counters=New-DataSafeVerificationMetrics
  $optIn=if ($Mode -eq 'candidate') { $counters }
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $lastSample=@{}
  $report=$null
  if ($optIn) {
    $report=New-DataSafeVerificationProgress $counters $Files.Count $Bytes {
      param($work)
      $lastSample.work=$work
      $null=ConvertTo-Json $work -Compress
    }
    & $report 0 $counters -Boundary
  }
  foreach ($row in $Files) {
    if (!(Test-DataSafeTransactionObject $row.path $row.entry -Metadata -VerificationMetrics $optIn -OnBytes $report)) {
      throw "$Mode digest or metadata mismatch."
    }
  }
  if ($report) {
    & $report 0 $counters -Boundary
    if ($lastSample.work.verifiedBytes -ne $Bytes -or $lastSample.work.verifiedFiles -ne $Files.Count) { throw 'Incomplete progress.' }
  }
  $clock.Stop()
  if ($counters.Bytes -ne $Bytes -or $counters.Reads -lt 2*$Files.Count) { throw 'Incomplete benchmark reads.' }
  return @{ms=$clock.Elapsed.TotalMilliseconds;reads=$counters.Reads}
}

function Compare-Readers($Count,$Size) {
  $f=New-AppFixture
  try {
    $random=[Random]::new(91)
    $buffer=[byte[]]::new($Size)
    $files=foreach ($i in 1..$Count) {
      $random.NextBytes($buffer)
      $path=Join-Path $f.Destination "$i.bin"
      [IO.File]::WriteAllBytes($path,$buffer)
      $entry=@{entryType='file';length=$Size;sha256=(Get-DataSafeFileDigest $path)
        modifiedUtc=[IO.File]::GetLastWriteTimeUtc($path).ToString('o')
        attributes=(ConvertTo-DataSafePortableAttributes ([long][IO.File]::GetAttributes($path)) $false)}
      @{path=$path;entry=$entry}
    }
    $bytes=$Count*$Size
    foreach ($mode in 'baseline','candidate') { $null=Measure-Reader $mode @($files[0]) $Size }
    foreach ($batch in 1..2) {
      $values=@{baseline=@();candidate=@()}
      foreach ($pair in 1..3) {
        $order=if (($batch+$pair)%2) { 'candidate','baseline' } else { 'baseline','candidate' }
        foreach ($mode in $order) {
          $result=Measure-Reader $mode $files $bytes
          $values[$mode]+=$result.ms
          Write-Host ("{0} files {1} bytes batch {2} pair {3} {4} {5:N2} ms {6} reads" -f $Count,$bytes,$batch,$pair,$mode,$result.ms,$result.reads)
          if ($mode -eq 'baseline') { $old=$result.reads } else { $new=$result.reads }
        }
        if ($Size -gt 1MB -and $new -ge $old) { throw 'No large-file read reduction.' }
      }
      $a=($values.baseline | Sort-Object)[1]
      $b=($values.candidate | Sort-Object)[1]
      Write-Host ("Median baseline {0:N2} candidate {1:N2} ms change {2:P2}" -f $a,$b,($b/$a-1))
      if ($b -le 1.05*$a) { return }
    }
    throw 'Repeated median regression above 5%.'
  } finally { Remove-AppFixture $f }
}

Write-Host "PowerShell $($PSVersionTable.PSVersion) local disposable files; warm caches possible, not cold USB."
Compare-Readers 256 128
Compare-Readers 25 40000000
