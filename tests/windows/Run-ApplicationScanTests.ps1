Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$scanner=Join-Path $PSScriptRoot '../../windows/DataSafe.ApplicationScan.ps1'
if (Test-Path -LiteralPath $scanner) { . $scanner }

$assertions=0
function Check($Condition,$Name) {
  if (!$Condition) { throw "Application scan assertion failed: $Name" }
  $script:assertions++
}
function Put($Relative,$Data='abc') {
  $path=Join-Path $fixture $Relative
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
  [IO.File]::WriteAllText($path,$Data)
}
function Found($Inventory,$App,$Kind) {
  $Inventory.items | Where-Object { $_.app -eq $App -and $_.kind -eq $Kind -and $_.path }
}
function Snapshot {
  @(Get-ChildItem -LiteralPath $fixture -Recurse -File | ForEach-Object {
    $_.FullName + ':' + (Get-FileHash -LiteralPath $_.FullName).Hash
  }) -join '|'
}
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('ds-scan-'+[guid]::NewGuid().ToString('N'))
try {
  $ctx=@{
    Profile="$fixture\User"; Documents="$fixture\Docs"; LocalAppData="$fixture\Local"; RoamingAppData="$fixture\Roam"
    FixedDrives=@([IO.Path]::GetPathRoot($fixture)); Installed=@('outlookClassic','outlookNew','edge')
    ExcludedRoots=@("$fixture\User\Destination")
  }
  Put 'Local\Google\Chrome\User Data\Default\Bookmarks'
  Put 'Local\Google\Chrome\User Data\Default\Preferences'
  Put 'Local\Google\Chrome\User Data\Default\Cache\ignored'
  Put 'Local\Google\Chrome\User Data\Default\extra.pst'
  Put 'Local\Google\Chrome\User Data\Profile 2\Bookmarks'
  Put 'Local\Microsoft\Edge\User Data\Default\Preferences'
  Put 'Local\BraveSoftware\Brave-Browser\User Data\Default\Bookmarks'
  Put 'Roam\Opera Software\Opera Stable\Bookmarks'
  Put 'Roam\Mozilla\Firefox\Profiles\a\places.sqlite'
  Put 'Docs\Alternate\places.sqlite'
  Put 'Roam\Mozilla\Firefox\profiles.ini' "[Profile0]`nIsRelative=1`nPath=Profiles/a`n[Profile1]`nIsRelative=0`nPath=$fixture\Docs\Alternate"
  Put 'Roam\Thunderbird\Profiles\b\prefs.js'
  Put 'User\Moved\Mail\Local Folders\Inbox'
  Put 'Roam\Thunderbird\profiles.ini' "[Profile0]`nPath=Profiles/b`n[Profile1]`nPath=$fixture\User\Moved`nIsRelative=0"
  Put 'Docs\Outlook Files\shared.PST'
  Put 'Local\Microsoft\Outlook\cache.ost'
  Put 'Roam\Microsoft\Signatures\item.htm'
  Put 'Roam\Microsoft\Templates\item.oft'
  Put 'User\Nested\Archive\deep.pst'
  Put 'User\Other\Firefox\Profiles\extra\places.sqlite'
  Put 'User\Destination\old.pst'
  Put 'Docs\DataSafe Backups\old.pst'
  $before=Snapshot
  $scan=Get-DataSafeApplicationInventory -Mode standard -Context $ctx
  Check (!$scan.partial) 'clean scan'
  Check ($scan.apps.outlookClassic -eq 'detected' -and $scan.apps.outlookNew -eq 'detected' -and $scan.apps.chrome -eq 'unknown') 'independent installation'
  Check (@(Found $scan chrome profile).Count -eq 2) 'two Chrome profiles'
  Check (@(Found $scan chrome bookmarks).Count -eq 2) 'two bookmark sets'
  Check (((Found $scan chrome profile | Measure-Object bytes -Sum).Sum) -eq 6) 'disjoint bookmarks and caches'
  foreach ($id in 'edge','opera','brave') { Check (@(Found $scan $id profile).Count -eq 1) $id }
  Check (@(Found $scan firefox bookmarks).Count -eq 2) 'Firefox mappings'
  Check (@(Found $scan thunderbird profile).Count -eq 2) 'Thunderbird mappings'
  Check ((Found $scan thunderbird localMail).bytes -eq 3) 'local folders'
  foreach ($kind in 'pst','ost','signatures','templates') { Check (@(Found $scan outlookData $kind).Count -eq 1) $kind }
  $deep=Get-DataSafeApplicationInventory deep $ctx
  Check (@(Found $deep outlookData pst).Count -eq 2) 'deep-only archive and backup exclusions'
  Check (@(Found $deep firefox bookmarks).Count -eq 3) 'additional marker without duplicates'
  Check ((Snapshot) -eq $before) 'read only'
  foreach ($bad in '\\host\share','\\?\C:\root','C:\x\..\outside','C:\x\file:stream','C:relative') {
    Check ($null -eq (ConvertTo-DataSafeScanPath $bad)) 'invalid path'
  }
  $ctx.MaxDepth=1
  Check ((Get-DataSafeApplicationInventory deep $ctx).partial) 'depth limit'
  $ctx.Remove('MaxDepth')
  $ctx.MaxSeconds=0
  Check ((Get-DataSafeApplicationInventory standard $ctx).partial) 'time limit'
  $ctx.Remove('MaxSeconds')
  Put 'Roam\Mozilla\Firefox\profiles.ini' ('a'*65537)
  Check ((Get-DataSafeApplicationInventory standard $ctx).partial) 'mapping limit'
  $ctx.MaxEntries=1
  Check ((Get-DataSafeApplicationInventory standard $ctx).partial) 'tiny budget'
  $ctx.Remove('MaxEntries')
  Put 'UserOther\outside\places.sqlite'
  Put 'User\blocked\child\places.sqlite'
  Put 'Docs\Outlook Files\offline.pst'
  Put 'Docs\Outlook Files\recall.pst'
  Put 'Docs\Outlook Files\denied.pst'
  Put 'Roam\Mozilla\Firefox\profiles.ini' "[Profile0]`nIsRelative=0`nPath=$fixture\UserOther\outside`n[Profile1]`nIsRelative=0`nPath=$fixture\User\blocked\child"
  $probes=[Collections.Generic.List[string]]::new()
  $ctx.GetAttributes={
    param($p)
    $probes.Add($p)
    switch ([IO.Path]::GetFileName($p)) {
      blocked { return 0x410 }
      'offline.pst' { return 0x1000 }
      'recall.pst' { return 0x400000 }
      'denied.pst' { throw [UnauthorizedAccessException]::new() }
      'Bookmarks' { throw [UnauthorizedAccessException]::new() }
    }
    [IO.File]::GetAttributes($p)
  }
  $unsafe=Get-DataSafeApplicationInventory deep $ctx
  Check ($unsafe.partial) 'unsafe locations'
  Check (@($unsafe.items | Where-Object { $_.app -eq 'firefox' -and $_.review -and !$_.path }).Count -eq 1) 'unsupported mapping needs review'
  Check (@($unsafe.items | Where-Object { $_.app -eq 'chrome' -and $_.kind -eq 'bookmarks' -and $_.incomplete }).Count -gt 0) 'unknown inaccessible bookmarks'
  Check (!($probes -match '\\(UserOther|blocked\\child|Destination\\|DataSafe Backups\\)')) 'no external or excluded probe'
  Check (@(Found $unsafe outlookData pst).Count -eq 2) 'no placeholder archives'
  Check (@($unsafe.items | Where-Object { $_.kind -eq 'pst' -and $_.incomplete }).Count -gt 0) 'unknown on denied'
  $ctx.FixedDrives=@()
  $probes.Clear()
  Check ((Get-DataSafeApplicationInventory deep $ctx).partial -and !$probes.Count) 'no nonfixed probes'
  Write-Host "$assertions application scan assertions passed"
} finally {
  if ([IO.Directory]::Exists($fixture)) { [IO.Directory]::Delete($fixture,$true) }
}
