param($Mode,$ConfigPath)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$WarningPreference='SilentlyContinue'
$ProgressPreference='SilentlyContinue'
try {
  if ($args.Count -or $Mode -cnotin 'standard','deep' -or !$ConfigPath) { exit 1 }
  . "$PSScriptRoot\DataSafe.ApplicationScan.ps1"
  [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
  $context=New-DataSafeApplicationContext
  $context.Activity={ param($phase) [Console]::Error.WriteLine($phase); [Console]::Error.Flush() }
  if ($Mode -ceq 'deep') {
    $context.Pause={
      param($interim)
      [Console]::Error.WriteLine('paused')
      [Console]::Error.Flush()
      [Console]::WriteLine('PAUSED '+(ConvertTo-Json -InputObject $interim -Compress -Depth 6))
      [Console]::Out.Flush()
      return [string]::Equals([Console]::ReadLine(),'continue',[StringComparison]::Ordinal)
    }
  }
  $report=Invoke-DataSafeApplicationScan $Mode $ConfigPath $context
  if ($null -eq $report) { exit 2 }
  $line=ConvertTo-Json -InputObject $report -Compress -Depth 6
  [Console]::WriteLine($line)
} catch { exit 1 }
