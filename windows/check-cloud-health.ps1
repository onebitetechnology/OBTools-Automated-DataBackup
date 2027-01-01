[CmdletBinding(DefaultParameterSetName='Background')]
param(
  [Parameter(Mandatory = $true)]
  [string]$ConfigPath,
  [Parameter(Mandatory = $true)]
  [string]$StatusPath,
  [Parameter(ParameterSetName='Background')]
  [switch]$Notify,
  [Parameter(ParameterSetName='Interactive',Mandatory=$true)]
  [switch]$InteractiveCheck,
  [Parameter(ParameterSetName='Interactive',Mandatory=$true)]
  [guid]$RequestId
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Read-Json([string]$Path) {
  Get-Content -Raw -Path $Path | ConvertFrom-Json
}

function Write-Json([string]$Path, $Value) {
  $json = $Value | ConvertTo-Json -Depth 8
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $json, $utf8NoBom)
}

function Add-Recommendation([System.Collections.Generic.List[string]]$Recommendations, [string]$Message) {
  if (-not [string]::IsNullOrWhiteSpace($Message) -and -not $Recommendations.Contains($Message)) {
    $Recommendations.Add($Message)
  }
}

function Show-CloudWarning([string]$Message) {
  Write-Warning $Message
}

function Test-ExistingPath([string]$Path) {
  return -not [string]::IsNullOrWhiteSpace($Path) -and (Test-Path -LiteralPath $Path)
}

function Normalize-PathText([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path)) {
    return ""
  }

  try {
    $expanded = [Environment]::ExpandEnvironmentVariables($Path)
    return ([System.IO.Path]::GetFullPath($expanded).TrimEnd('\')).ToLowerInvariant()
  } catch {
    return ($Path.TrimEnd('\')).ToLowerInvariant()
  }
}

function Test-PathInsideRoot([string]$Path, [string[]]$Roots) {
  $normalizedPath = Normalize-PathText $Path
  if (-not $normalizedPath) {
    return $false
  }

  foreach ($root in @($Roots)) {
    $normalizedRoot = Normalize-PathText $root
    if (-not $normalizedRoot) {
      continue
    }

    if ($normalizedPath -eq $normalizedRoot -or $normalizedPath.StartsWith("$normalizedRoot\")) {
      return $true
    }
  }

  return $false
}

function Get-RegistryValue($Path, [string]$Name) {
  try {
    $props = Get-ItemProperty -LiteralPath $Path -ErrorAction Stop
    if ($null -ne $props.PSObject.Properties[$Name]) {
      return [string]$props.PSObject.Properties[$Name].Value
    }
  } catch {
    return ""
  }

  return ""
}

function Get-OneDriveAccounts {
  $accountsRoot = "HKCU:\Software\Microsoft\OneDrive\Accounts"
  if (-not (Test-Path -LiteralPath $accountsRoot)) {
    return @()
  }

  $accounts = New-Object System.Collections.Generic.List[object]
  foreach ($accountKey in @(Get-ChildItem -LiteralPath $accountsRoot -ErrorAction SilentlyContinue)) {
    $props = Get-ItemProperty -LiteralPath $accountKey.PSPath -ErrorAction SilentlyContinue
    if (-not $props) {
      continue
    }

    $email = if ($null -ne $props.PSObject.Properties["UserEmail"]) { [string]$props.UserEmail } else { "" }
    $folder = if ($null -ne $props.PSObject.Properties["UserFolder"]) { [string]$props.UserFolder } else { "" }
    $displayName = if ($null -ne $props.PSObject.Properties["DisplayName"]) { [string]$props.DisplayName } else { "" }
    $cid = if ($null -ne $props.PSObject.Properties["cid"]) { [string]$props.cid } else { "" }
    $configured = -not [string]::IsNullOrWhiteSpace($email) -or -not [string]::IsNullOrWhiteSpace($folder) -or -not [string]::IsNullOrWhiteSpace($cid)

    if (-not $configured) {
      continue
    }

    $accounts.Add([PSCustomObject]@{
      Name = $accountKey.PSChildName
      Email = $email
      DisplayName = $displayName
      Folder = $folder
      HasIdentity = (![string]::IsNullOrWhiteSpace($email) -or ![string]::IsNullOrWhiteSpace($cid))
    })
  }

  # Explicit conversion avoids Windows PowerShell 5.1's List[object] array binder bug.
  return $accounts.ToArray()
}

function Get-SetupDriveType([string]$Root) {
  return [IO.DriveInfo]::new($Root).DriveType
}

function Get-LocalDirectory([string]$Path) {
  $expanded = [Environment]::ExpandEnvironmentVariables($Path)
  if ($expanded -notmatch '^[A-Za-z]:[\\/]') { return '' }
  try {
    # A drive letter may point at a network share. Reject it before any path I/O.
    $driveType = Get-SetupDriveType ([IO.Path]::GetPathRoot($expanded))
    if ($driveType -notin @('Fixed','Removable','Ram')) { return '' }
    $full = [IO.Path]::GetFullPath($expanded).TrimEnd('\')
    if (($full.Length -gt 2) -and ([IO.Directory]::Exists($full))) { return $full }
  } catch { return '' }
  return ''
}

function Get-OneDriveSyncRoots($Accounts) {
  $roots = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)

  foreach ($envName in @("OneDrive", "OneDriveConsumer", "OneDriveCommercial")) {
    $value = Get-LocalDirectory (Get-RegistryValue 'HKCU:\Environment' $envName)
    if ($value) { [void]$roots.Add($value) }
  }

  foreach ($account in @($Accounts)) {
    $folder = Get-LocalDirectory $account.Folder
    if ($folder) { [void]$roots.Add($folder) }
  }

  return $roots
}

function Get-KnownFolderPath([string]$RegistryName, [string]$FallbackFolderName) {
  $registryPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"
  $registryValue = Get-RegistryValue $registryPath $RegistryName
  if (-not [string]::IsNullOrWhiteSpace($registryValue)) {
    return [Environment]::ExpandEnvironmentVariables($registryValue)
  }

  if ($FallbackFolderName -eq "Documents") {
    return [Environment]::GetFolderPath("MyDocuments", "DoNotVerify")
  }

  if ($FallbackFolderName -eq "Desktop") {
    return [Environment]::GetFolderPath("Desktop", "DoNotVerify")
  }

  if ([string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
    return ""
  }

  return Join-Path $env:USERPROFILE $FallbackFolderName
}

function Get-OneDriveInstallation {
  $userBase = Get-LocalDirectory $env:LOCALAPPDATA
  if ($userBase -and [IO.File]::Exists("$userBase\Microsoft\OneDrive\OneDrive.exe")) { return 'user' }
  foreach ($name in @('ProgramFiles','ProgramW6432','ProgramFiles(x86)')) {
    $base = Get-LocalDirectory ([Environment]::GetEnvironmentVariable($name))
    if ($base -and [IO.File]::Exists("$base\Microsoft OneDrive\OneDrive.exe")) { return 'machine' }
  }
  return 'absent'
}

function Get-FolderLocation($Path, $Roots) {
  $directory = Get-LocalDirectory $Path
  if (!$directory -or !$Roots.Count) { return 'unknown' }
  if (Test-PathInsideRoot $directory $Roots) { return 'inside' }
  return 'outside'
}

if ($InteractiveCheck) {
  $sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
  $accounts = @(Get-OneDriveAccounts)
  $roots = @(Get-OneDriveSyncRoots $accounts)
  $result = [ordered]@{
    outcome = 'checked'
    requestId = $RequestId.ToString()
    provider = 'OneDrive'
    verificationScope = 'local-configuration'
    installation = Get-OneDriveInstallation
    accountConfigured = [bool]($accounts | Where-Object { $_.HasIdentity })
    running = [bool](Get-Process OneDrive -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sessionId })
    desktop = Get-FolderLocation (Get-KnownFolderPath 'Desktop' 'Desktop') $roots
    documents = Get-FolderLocation (Get-KnownFolderPath 'Personal' 'Documents') $roots
    checkedAt = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
  }
  Write-Output ('__OB_RESULT__:' + (ConvertTo-Json $result -Compress))
  return
}

$config = Read-Json $ConfigPath
. (Join-Path $PSScriptRoot 'DataSafe.AppIntegration.ps1')
if (Test-DataSafeManualBetaConfig $config) {
  Write-DataSafeManualBetaSkipped 'check-cloud-health'
  return
}
$status = Read-Json $StatusPath
$recommendations = New-Object System.Collections.Generic.List[string]
$summaryParts = New-Object System.Collections.Generic.List[string]
$healthy = $true

$localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { "" }
$oneDriveExe = if ($localAppData) { Join-Path $localAppData "Microsoft\OneDrive\OneDrive.exe" } else { "" }
$accounts = @(Get-OneDriveAccounts)
$syncRoots = @(Get-OneDriveSyncRoots $accounts)
$process = Get-Process OneDrive -ErrorAction SilentlyContinue

if (Test-ExistingPath $oneDriveExe) {
  $summaryParts.Add("OneDrive is installed.")
} else {
  $summaryParts.Add("OneDrive is not installed.")
  Add-Recommendation $recommendations "Install or repair OneDrive before treating cloud backup as active."
  $healthy = $false
}

if ($accounts.Count -gt 0) {
  $accountLabels = @($accounts | ForEach-Object {
    if ($_.Email) {
      $_.Email
    } elseif ($_.DisplayName) {
      $_.DisplayName
    } else {
      $_.Name
    }
  })
  $summaryParts.Add("Signed-in OneDrive account detected: $($accountLabels -join ', ').")
} else {
  $summaryParts.Add("No signed-in OneDrive account was found.")
  Add-Recommendation $recommendations "Sign into OneDrive with the customer account, then confirm sync finishes before relying on cloud backup."
  $healthy = $false
}

if ($process) {
  $summaryParts.Add("The OneDrive sync client is running.")
} else {
  $summaryParts.Add("The OneDrive sync client is not running.")
  Add-Recommendation $recommendations "Start OneDrive and confirm it stays signed in."
  $healthy = $false
}

if ($syncRoots.Count -gt 0) {
  $summaryParts.Add("Active OneDrive sync folder found: $($syncRoots -join ', ').")
} else {
  $summaryParts.Add("No active OneDrive sync folder was found.")
  Add-Recommendation $recommendations "Complete OneDrive setup so it creates a real synced folder for the signed-in account."
  $healthy = $false
}

$folderChecks = @(
  [PSCustomObject]@{ Name = "Desktop"; Path = Get-KnownFolderPath "Desktop" "Desktop" },
  [PSCustomObject]@{ Name = "Documents"; Path = Get-KnownFolderPath "Personal" "Documents" }
)

$protectedFolders = New-Object System.Collections.Generic.List[string]
$unprotectedFolders = New-Object System.Collections.Generic.List[string]
foreach ($folder in $folderChecks) {
  if (Test-PathInsideRoot $folder.Path $syncRoots) {
    $protectedFolders.Add("$($folder.Name): $($folder.Path)")
  } else {
    $unprotectedFolders.Add("$($folder.Name): $($folder.Path)")
  }
}

if ($protectedFolders.Count -gt 0) {
  $summaryParts.Add("Known folders inside OneDrive: $($protectedFolders -join '; ').")
}

if ($unprotectedFolders.Count -gt 0) {
  $summaryParts.Add("Known folders not protected by OneDrive: $($unprotectedFolders -join '; ').")
  Add-Recommendation $recommendations "Enable OneDrive backup for Desktop and Documents, or add those local folders to DataSafe's local backup list."
  $healthy = $false
}

$level = if ($healthy -and $recommendations.Count -eq 0) { "info" } else { "warning" }
if ($level -eq "info") {
  $summaryParts.Add("OneDrive's local account, sync-client, and folder configuration looks ready for review.")
}
$summaryParts.Add("This check does not verify cloud uploads, quota, or provider errors.")

$cloudStatus = [ordered]@{
  checkedAt = (Get-Date).ToString("o")
  summary = ($summaryParts -join " ")
  level = $level
  provider = "OneDrive"
  verificationScope = "local-configuration"
  recommendations = @($recommendations)
}
if ($null -eq $status.PSObject.Properties["cloud"]) {
  $status | Add-Member -NotePropertyName "cloud" -NotePropertyValue $cloudStatus
} else {
  $status.cloud = $cloudStatus
}

Write-Json $StatusPath $status
if ($Notify -and $level -eq "warning") {
  Show-CloudWarning "$($cloudStatus.summary) Open DataSafe to review the recommended next steps."
}
Write-Output $status.cloud.summary
