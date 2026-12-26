$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$worker = Join-Path $PSScriptRoot '..\..\windows\check-cloud-health.ps1'
$config = Join-Path $root config.json
$status = Join-Path $root status.json
$request = [guid]::NewGuid().ToString()
$checks = 0
function Assert($condition, $label) {
  if (!$condition) { throw "Failed: $label" }
  $script:checks++
}

# Intercept the Windows boundaries, retaining the worker's account/root collection.
function Test-Path($LiteralPath) {
  if ($LiteralPath -like 'HKCU:*') { return $true }
  Microsoft.PowerShell.Management\Test-Path -LiteralPath $LiteralPath @args
}
function Get-ChildItem($LiteralPath) {
  foreach ($key in $fixtureAccounts.Keys) { [pscustomobject]@{PSPath=$key;PSChildName=$key} }
}
function Get-ItemProperty($LiteralPath) {
  if ($fixtureAccounts.ContainsKey($LiteralPath)) { return $fixtureAccounts[$LiteralPath] }
  if ($LiteralPath -like '*User Shell Folders') { return [pscustomobject]@{Desktop=$desktop;Personal=$documents} }
  if ($LiteralPath -eq 'HKCU:\Environment') { return [pscustomobject]@{OneDrive=$envRoot} }
  throw 'Unexpected registry key'
}
function Get-Process { if ($clientRunning) { [pscustomobject]@{ProcessName='OneDrive'} } }
function Probe {
  $lines = @(& $worker -ConfigPath $config -StatusPath $status -InteractiveCheck -RequestId $request)
  Assert ($lines.Count -eq 1 -and $lines[0].StartsWith('__OB_RESULT__:')) 'one marker'
  Assert ($lines[0] -notmatch '@|\\|SECRET') 'no paths or identifiers'
  $result = $lines[0].Substring('__OB_RESULT__:'.Length) | ConvertFrom-Json
  Assert ($result.outcome -eq 'checked' -and $result.requestId -eq $request) 'manualBetaProbe'
  Assert ($result.provider -eq 'OneDrive' -and $result.verificationScope -eq 'local-configuration') 'local scope'
  Assert ($lines[0] -match '"checkedAt":"[^"]+Z"') 'UTC time'
  Assert ([IO.File]::ReadAllText($status) -ceq '{"backup":"keep"}') 'read-only worker'
  return $result
}
$original = @{}
try {
  foreach ($name in @('ProgramFiles','ProgramFiles(x86)','ProgramW6432','LOCALAPPDATA')) {
    $original[$name] = [Environment]::GetEnvironmentVariable($name)
    [Environment]::SetEnvironmentVariable($name,(Join-Path $root $name))
  }
  $personal = Join-Path $root 'OneDrive'
  $work = Join-Path $root 'OneDrive - SECRET'
  $desktop = Join-Path $personal 'Desktop'
  $documents = Join-Path $work 'Documents'
  $sibling = Join-Path $root 'OneDriveOther'
  $envRoot = $personal.ToUpperInvariant() + '\'
  $fixtureAccounts = @{
    Personal=[pscustomobject]@{UserEmail='SECRET@example.com';UserFolder=$personal}
    Business1=[pscustomobject]@{cid='SECRET';UserFolder=$work}
  }
  $clientRunning = $true
  foreach ($dir in @($desktop,$documents,$sibling)) { [void][IO.Directory]::CreateDirectory($dir) }
  [IO.File]::WriteAllText($config,'{"destination":{"backupFormatVersion":2}}')
  [IO.File]::WriteAllText($status,'{"backup":"keep"}')
  $machine = Join-Path $env:ProgramFiles 'Microsoft OneDrive\OneDrive.exe'
  $userExe = Join-Path $env:LOCALAPPDATA 'Microsoft\OneDrive\OneDrive.exe'
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($machine))
  [IO.File]::WriteAllText($machine,'')
  $r = Probe
  Assert ($r.installation -eq 'machine' -and $r.running -and $r.accountConfigured) 'machine installation'
  Assert ($r.desktop -eq 'inside' -and $r.documents -eq 'inside') 'multiple roots'
  & {
    . $worker -ConfigPath $config -StatusPath $status -InteractiveCheck -RequestId $request | Out-Null
    $observed = @(Get-OneDriveSyncRoots @(Get-OneDriveAccounts))
    Assert ($observed.Count -eq 2) 'case and trailing slash duplicates collapsed'
    Assert (@(Get-OneDriveSyncRoots @([pscustomobject]@{Folder=$machine})).Count -eq 1) 'file excluded from roots'
  }
  [IO.File]::Delete($machine)
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($userExe))
  [IO.File]::WriteAllText($userExe,'')
  $clientRunning = $false
  $documents = Join-Path $work 'Missing'
  $desktop = $sibling
  $r = Probe
  Assert ($r.installation -eq 'user' -and !$r.running) 'stopped user installation'
  Assert ($r.desktop -eq 'outside' -and $r.documents -eq 'unknown') 'sibling and missing'
  [IO.File]::Delete($userExe)
  $fixtureAccounts = @{}
  $desktop = $personal
  $r = Probe
  Assert ($r.installation -eq 'absent' -and !$r.accountConfigured) 'environment alone is not an account'
  Assert ($r.desktop -eq 'inside') 'exact environment root'
  $envRoot = ''
  $fixtureAccounts = @{Personal=[pscustomobject]@{UserFolder=$documents}}
  $r = Probe
  Assert (!$r.accountConfigured -and $r.desktop -eq 'unknown') 'missing folder alone is not an account or root'
  $skip = & $worker -ConfigPath $config -StatusPath $status
  Assert ($skip -match '"outcome":"skipped"') 'unattended beta skipped'
  $blocked = $false
  try { & $worker -ConfigPath $config -StatusPath $status -InteractiveCheck -RequestId $request -Notify }
  catch { $blocked = $true }
  Assert $blocked 'exclusive switches'
  Assert ([IO.File]::ReadAllText($status) -ceq '{"backup":"keep"}') 'beta status unchanged'
  [IO.File]::WriteAllText($config,'{}')
  & $worker -ConfigPath $config -StatusPath $status | Out-Null
  $legacy = ([IO.File]::ReadAllText($status) | ConvertFrom-Json).cloud
  Assert ($legacy.verificationScope -eq 'local-configuration' -and $legacy.summary -match 'does not verify cloud uploads, quota, or provider errors') 'legacy local scope'
  Write-Output "manualBetaProbe: $checks checks passed"
} finally {
  foreach ($name in $original.Keys) { [Environment]::SetEnvironmentVariable($name,$original[$name]) }
  if ([IO.Directory]::Exists($root)) { [IO.Directory]::Delete($root,$true) }
}
