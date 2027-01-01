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
  Put 'LastSlot\Outlook Files\one.pst'
  Put 'LastSlot\Outlook Files\two.pst'
  $before=Snapshot
  $scan=Get-DataSafeApplicationInventory -Mode standard -Context $ctx
  Check (!$scan.partial) 'clean scan'
  $localBudget=$ctx.Clone()
  # One probe per path component including the drive, then one file.
  $localBudget.MaxEntries="$fixture\Docs\Outlook Files".Split('\').Count+1
  $cut=Get-DataSafeApplicationInventory standard $localBudget
  Check ($cut.partial -and ($cut.reasons -join ',') -eq 'limit') "local enumeration only limit: $($cut.reasons)"
  # Reject the first entry in actual enumeration order on the last slot.
  # A resumed iterator must still visit the valid sibling.
  $lastSlot=$localBudget.Clone()
  $lastSlot.Documents="$fixture\LastSlot"
  $slotDir="$fixture\LastSlot\Outlook Files"
  $slotFiles=[IO.Directory]::GetFiles($slotDir)
  $slotState=@{paused=$false;later=$false}
  $lastSlot.GetAttributes={
    param($p)
    if ($p -eq $slotFiles[0]) { return 0x400 }
    if ($p -eq $slotFiles[1]) { $slotState.later=$slotState.paused }
    [IO.File]::GetAttributes($p)
  }
  $afterError=Get-DataSafeApplicationInventory deep $lastSlot { $slotState.paused=$true; return $true }
  Check ($slotState.later -and $afterError.reasons -contains 'unsafe' -and
    @((Found $afterError outlookData pst) | Where-Object path -eq $slotFiles[1]).Count -eq 1) 'unsafe last slot preserves later sibling'
  $lastSlot.MaxEntries=$slotDir.Split('\').Count
  $lastSlot.GetAttributes={
    param($p)
    if ($p -eq $slotDir) { return 0x410 }
    [IO.File]::GetAttributes($p)
  }
  $afterRootError=Get-DataSafeApplicationInventory deep $lastSlot { return $true }
  Check ($afterRootError.reasons -contains 'unsafe' -and @(Found $afterRootError outlookData ost).Count -eq 1) 'unsafe last slot preserves later roots'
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
  $edgeContext=$ctx.Clone()
  $edgeContext.Profile="$fixture\Browser"
  $edgeContext.Documents="$fixture\Browser\Documents"
  $edgeContext.LocalAppData="$fixture\Browser\Local"
  $edgeContext.RoamingAppData="$fixture\Browser\Roam"
  $edgeData='Browser\Local\Microsoft\Edge\User Data'
  $copies="$edgeData\sNapshots"
  $portable='Browser\Portable\Microsoft\Edge\User Data\Snapshots\Default'
  $ordinary=@("$edgeData\Default","$edgeData\Snapshots-old\Default",$portable)
  foreach ($folder in ($ordinary + @("$copies\123\Default","$copies\124\Default","$copies\125\Default","$copies\Brave\Default"))) {
    Put "$folder\Bookmarks"
    Put "$folder\Preferences"
  }
  Put "$copies\123\Default\archive.pst"
  Put "$copies\Mapped\places.sqlite"
  Put 'Browser\Roam\Mozilla\Firefox\profiles.ini' "[Profile0]`nIsRelative=0`nPath=$fixture\$copies\Mapped"
  $browserScan=Get-DataSafeApplicationInventory deep $edgeContext
  Check (!$browserScan.partial -and @(Found $browserScan edge profile).Count -eq 3 -and
    @(Found $browserScan edge bookmarks).Count -eq 3) 'managed Edge copies do not duplicate profiles or bookmarks'
  foreach ($folder in $ordinary) {
    Check ((Found $browserScan edge profile).path -contains "$fixture\$folder") 'ordinary and portable Edge profiles remain discoverable'
  }
  $snapshotArchives=@(Found $browserScan outlookData pst)
  $mappedFirefox=@(Found $browserScan firefox profile)
  $snapshotBrave=@(Found $browserScan brave profile)
  Check ($snapshotArchives.Count -eq 1 -and $snapshotArchives[0].path -eq "$fixture\$copies\123\Default\archive.pst") 'snapshot archive discovered once'
  Check ($mappedFirefox.Count -eq 1 -and $mappedFirefox[0].path -eq "$fixture\$copies\Mapped") 'mapped Firefox profile retained once'
  Check ($snapshotBrave.Count -eq 1 -and $snapshotBrave[0].path -eq "$fixture\$copies\Brave\Default") 'Brave profile inferred once below snapshots'
  $search=$ctx.Clone()
  $search.Profile="$fixture\Discovery"
  $search.Documents="$fixture\DiscoveryDocs"
  $search.LocalAppData="$fixture\DiscoveryLocal"
  $search.RoamingAppData="$fixture\DiscoveryRoam"
  Put 'DiscoveryDocs\saved.pst'
  Put 'Discovery\Chrome\Portable\aaa.dat' 'first'
  Put 'Discovery\Chrome\Portable\Bookmarks'
  Put 'Discovery\Chrome\Portable\Preferences'
  Put 'Discovery\Chrome\Portable\zzz.dat' 'last'
  Put 'Discovery\Chrome\Portable\moved.PST'
  Put 'Discovery\Client\prefs.js'
  Put 'Discovery\Client\Mail\Local Folders\Inbox'
  Put 'Discovery\Wide\other.pst'
  for ($i=0;$i -lt 3000;$i++) { [IO.File]::WriteAllText("$fixture\Discovery\Wide\noise$i.txt",'') }
  $activity=[Collections.Generic.List[string]]::new()
  $search.Activity={param($signal) $activity.Add($signal)}
  $timer=[Diagnostics.Stopwatch]::StartNew()
  $result=Get-DataSafeApplicationInventory deep $search
  # Two roots, Chrome, Portable (not its repeat sizing pass), Client, Mail, Local Folders and Wide.
  Check ($activity[-1] -ceq 'folders:8') 'final count includes each completed search directory once'
  Check (@($activity -like 'folders:*').Count -le (1+[math]::Floor($timer.Elapsed.TotalSeconds))) 'throttled folder updates'
  Write-Host "Deep search (3000 unrelated files): $($timer.ElapsedMilliseconds) ms"
  Check (!$result.partial -and (Found $result chrome profile).bytes -eq 12 -and
    (Found $result chrome bookmarks).bytes -eq 3 -and (Found $result thunderbird localMail).bytes -eq 3 -and
    @(Found $result outlookData pst).Count -eq 3) 'wide search keeps sibling data on both sides of markers, mail and archives'
  $search.MaxEntries=500
  $activity.Clear()
  $search.GetAttributes={
    param($p)
    if ($p.EndsWith('\saved.pst')) { Start-Sleep -Milliseconds 1050 }
    [IO.File]::GetAttributes($p)
  }
  $cut=Get-DataSafeApplicationInventory deep $search
  $search.Remove('GetAttributes')
  Check ($activity -ccontains 'folders:1') 'live update after first slow directory before final count'
  Check ($activity[-1] -cmatch '^folders:[2-7]$') 'limit flush excludes unfinished directory'
  $search.Remove('Activity')
  Check (($cut.reasons -join ',') -eq 'limit' -and @(Found $cut outlookData pst | Where-Object bytes -eq 3).Count -ge 1) 'noise costs budget without losing completed archives'
  $activity.Clear()
  $slices=$search.Clone()
  $slices.Activity={param($signal) $activity.Add($signal)}
  $slices.Pause={ $activity.Add('paused'); return $activity.Count -lt 40 }
  Put 'progress.json' '{"jobs":[]}'
  $finished=Invoke-DataSafeApplicationScan deep "$fixture\progress.json" $slices
  Check (!$finished.partial -and $activity[$activity.IndexOf('paused')-1] -cmatch '^folders:[2-7]$' -and
    $activity[-2] -ceq 'folders:8') 'wide traversal flushes progress and resumes at cumulative count'
  $search.Remove('MaxEntries')
  $work=@{noise=0}
  $search.GetAttributes={
    param($p)
    if ($p -like '*\Wide\noise*.txt') { $work.noise++ }
    [IO.File]::GetAttributes($p)
  }
  $result=Get-DataSafeApplicationInventory deep $search
  Check (!$result.partial -and !$work.noise) "unrelated files need no repeat metadata reads: $($work.noise)"
  Put 'DiscoveryDocs\Link\hidden.pst'
  $search.GetAttributes={
    param($p)
    if ($p.EndsWith('\Link')) { return 0x410 }
    if ($p.EndsWith('\other.pst') -and $denyArchive) { throw [UnauthorizedAccessException]::new() }
    [IO.File]::GetAttributes($p)
  }
  $denyArchive=$false
  $result=Get-DataSafeApplicationInventory deep $search
  Check (($result.reasons -join ',') -eq 'unsafe' -and @(Found $result outlookData pst).Count -eq 3) 'junction alone is not access denied'
  $denyArchive=$true
  $result=Get-DataSafeApplicationInventory deep $search
  Check (($result.reasons -contains 'unsafe') -and ($result.reasons -contains 'access') -and
    @(Found $result outlookData pst).Count -eq 2) 'separate denied archive still reports access'
  $swap=$search.Clone()
  $swap.Profile="$fixture\Swap"
  $swap.Documents="$fixture\EmptyDocs"
  Put 'Swap\Chrome\Portable\Bookmarks'
  Put 'Swap\Chrome\Portable\Preferences'
  Put 'Swap\Chrome\Portable\data'
  $portable="$fixture\Swap\Chrome\Portable"
  $passes=@{count=0}
  $swap.GetAttributes={
    param($p)
    if ($p -eq $portable) {
      $passes.count++
      if ($passes.count -eq 2) {
        [IO.Directory]::Move($portable,"$fixture\OriginalPortable")
        # A single bookmark file alone cannot identify a deep Chrome profile.
        Put 'Swap\Chrome\Portable\Bookmarks'
        Put 'Swap\Chrome\Portable\unrelated.txt'
      }
    }
    [IO.File]::GetAttributes($p)
  }
  $replaced=Get-DataSafeApplicationInventory deep $swap
  $swappedOwner=Found $replaced chrome profile
  Check ($passes.count -eq 2 -and $swappedOwner.incomplete -and $null -eq $swappedOwner.bytes -and
    !($swappedOwner.files -match 'unrelated') -and $replaced.reasons -notcontains 'access') 'replacement missing one deep marker cannot inherit profile ownership'
  function ScanGroup($Report,$Id,$Kind) {
    ($Report.apps | Where-Object id -eq $Id).groups | Where-Object kind -eq $Kind
  }
  $nested=$ctx.Clone()
  $nested.Profile="$fixture\NestedUser"
  [void][IO.Directory]::CreateDirectory($nested.Profile)
  $nested.LocalAppData="$fixture\NestedLocal"
  $nested.RoamingAppData="$fixture\NestedRoam"
  $outer='NestedLocal\Google\Chrome\User Data\Default'
  $inner="$outer\MappedFirefox"
  Put "$outer\Preferences" 'outer'
  Put "$inner\places.sqlite"
  Put "$inner\prefs.js" 'settings'
  Put 'NestedRoam\Mozilla\Firefox\profiles.ini' "[Profile0]`nIsRelative=0`nPath=$fixture\$inner"
  $innerJob=@{enabled=$true;type='file';path="$fixture\$inner\prefs.js"}
  foreach ($mode in 'standard','deep') {
    $mapped=Get-DataSafeApplicationInventory $mode $nested
    $mappedReport=ConvertTo-DataSafeApplicationReport $mapped @($innerJob) $nested
    $ff=ScanGroup $mappedReport firefox profile
    $chrome=ScanGroup $mappedReport chrome profile
    Check ($ff.bytes -eq 8 -and $ff.status -eq 'included') "$mode nested Firefox settings: $($ff.bytes) B $($ff.status)"
    Check ($chrome.bytes -eq 5 -and $chrome.status -eq 'excluded') "$mode Chrome only owns outer settings"
  }
  $jobs=@(
    @{enabled=$true;type='folder';path="$fixture\User\Documents";windowsKnownFolder='MyDocuments'}
    @{enabled=$true;type='file';path="$fixture\Local\Google\Chrome\User Data\Default\Bookmarks"}
    @{enabled=$false;type='folder';path="$fixture\Local"}
    @{enabled=$true;type='folder';path="$fixture\Local\Microsoft\Ed"}
    @{enabled=$true;type='file';path="$fixture\Local\Microsoft\Edge"}
    @{enabled=$true;type='folder';path='%DS_SCAN_TEST%\BraveSoftware'}
  )
  $env:DS_SCAN_TEST="$fixture\Local"
  # More entries in the first profile than the entire scan allowance.
  $large=$ctx.Clone()
  $large.LocalAppData="$fixture\Large"
  $large.MaxEntries=400
  $first='Large\Google\Chrome\User Data\Default'
  Put "$first\Bookmarks"
  Put "$first\Preferences"
  Put "$first\Settings\more"
  for ($i=0;$i -lt 500;$i++) { Put "$first\data$i" }
  Put 'Large\Microsoft\Edge\User Data\Default\Bookmarks'
  $limitedJobs=$jobs+@(@{enabled=$true;type='folder';path="$fixture\$first"})
  foreach ($mode in 'standard','deep') {
    $limited=Get-DataSafeApplicationInventory $mode $large
    $projection=ConvertTo-DataSafeApplicationReport $limited $limitedJobs $large
    Check ($projection.partial -and ($projection.reasons -join ',') -eq 'limit') "$mode entry limit"
    $sets=@($limited.items | Where-Object { $_.kind -eq 'bookmarks' -and $_.path })
    Check ($sets.Count -eq 5) "$mode bookmark discovery before sizing: found $($sets.Count) of 5"
    foreach ($expected in @('outlookData','pst','included'),@('chrome','bookmarks','included'),@('edge','bookmarks','excluded')) {
      $g=ScanGroup $projection $expected[0] $expected[1]
      Check ($g.count -eq 1 -and $g.bytes -eq 3 -and $g.status -eq $expected[2]) "$mode completed $expected"
    }
    $g=ScanGroup $projection chrome profile
    Check ($g.count -eq 1 -and $null -eq $g.bytes -and $g.status -eq 'unknown') "$mode stopped owner"
  }
  Put 'resume.json' (@{jobs=$limitedJobs} | ConvertTo-Json -Depth 5)
  $resume=$large.Clone()
  $resume.Remove('MaxEntries')
  $continuous=Invoke-DataSafeApplicationScan deep "$fixture\resume.json" $resume
  $resume.MaxEntries=80
  $pauses=[Collections.Generic.List[object]]::new()
  $resume.Pause={param($interim) $pauses.Add($interim); return $pauses.Count -lt 50}
  $null=Invoke-DataSafeApplicationScan standard "$fixture\resume.json" $resume
  Check (!$pauses.Count) 'standard never waits'
  $continued=Invoke-DataSafeApplicationScan deep "$fixture\resume.json" $resume
  Check ($pauses.Count -gt 2) 'deep scan pauses repeatedly'
  Check (($continued | ConvertTo-Json -Depth 6) -ceq ($continuous | ConvertTo-Json -Depth 6)) 'continuation preserves exact report'
  Check (@($pauses | Where-Object { !$_.partial -or $_.reasons -notcontains 'limit' }).Count -eq 0) 'only partial snapshots'
  $pausedOwner=ScanGroup $pauses[5] chrome profile
  Check ($pausedOwner.count -eq 1 -and $null -eq $pausedOwner.bytes -and $pausedOwner.status -eq 'unknown') 'paused profile is not protected'
  $resume.Pause={ Put 'resume.json' '{"jobs":[]}'; return $true }
  Check ($null -eq (Invoke-DataSafeApplicationScan deep "$fixture\resume.json" $resume)) 'changed settings discard paused scan'
  $resume.MaxEntries=400
  $replacement=@{paused=$false;descended=$false}
  $resume.Pause={ $replacement.paused=$true; return $true }
  $resume.GetAttributes={
    param($p)
    if ($replacement.paused -and $p -eq "$fixture\Large\Google") { return 0x410 }
    if ($replacement.paused -and $p.StartsWith("$fixture\Large\Google\")) { $replacement.descended=$true }
    [IO.File]::GetAttributes($p)
  }
  $stopped=Invoke-DataSafeApplicationScan deep "$fixture\resume.json" $resume
  Check ($replacement.paused -and !$replacement.descended -and $stopped.partial -and
    (ScanGroup $stopped chrome profile).status -eq 'unknown') 'changed parent blocks held enumeration'
  $timed=$ctx.Clone()
  $timed.MaxSeconds=1
  $tick=@{paused=$false;later=$false}
  $timed.GetAttributes={
    param($p)
    if ($p -eq "$fixture\Docs\Outlook Files") { Start-Sleep -Milliseconds 1050 }
    if ($tick.paused -and $p -eq "$fixture\Docs") { return 0x400010 }
    if ($tick.paused -and $p -eq "$fixture\Local") { $tick.later=$true }
    [IO.File]::GetAttributes($p)
  }
  $timed.Pause={ $tick.paused=$true; return $true }
  $stopped=Invoke-DataSafeApplicationScan deep "$fixture\resume.json" $timed
  Check ($tick.paused -and !$tick.later -and $stopped.partial) 'time-boundary safety failure stops traversal'
  $large.Remove('MaxEntries')
  $sized=Get-DataSafeApplicationInventory standard $large
  Check ((Found $sized chrome profile).bytes -eq 1506) 'all profile files still sized'
  $large.MaxDepth=1
  $shallow=ConvertTo-DataSafeApplicationReport (Get-DataSafeApplicationInventory standard $large) $limitedJobs $large
  Check ((ScanGroup $shallow chrome profile).status -eq 'unknown' -and
    (ScanGroup $shallow chrome bookmarks).bytes -eq 3) 'depth only interrupts profile sizing'
  $wide=$ctx.Clone()
  $wide.Documents="$fixture\Wide"
  $wide.Profile="$fixture\Large"
  $wide.MaxEntries=400
  Put 'Wide\complete.pst'
  Put 'Large\Google\Chrome\User Data\Bookmarks'
  Put 'Large\Google\Chrome\User Data\Preferences'
  $wideScan=Get-DataSafeApplicationInventory deep $wide
  $wideReport=ConvertTo-DataSafeApplicationReport $wideScan $jobs $wide
  $archive=ScanGroup $wideReport outlookData pst
  Check ($wideScan.reasons -contains 'limit' -and $archive.bytes -eq 3 -and $archive.status -eq 'included') 'completed deep archive before unrelated cutoff'
  $unfinished=ScanGroup $wideReport chrome profile
  Check ($unfinished.count -eq 3 -and $null -eq $unfinished.bytes -and $unfinished.status -eq 'unknown') 'deep child cutoff invalidates enclosing profile'
  # Each local metadata probe costs one entry in this unpruned fixture.
  # Calibrate to the actual enumeration order, including the temp path depth.
  $probe=$ctx.Clone()
  $probe.LocalAppData="$fixture\ProbeLocal"
  $probe.RoamingAppData="$fixture\ProbeRoam"
  $probe.Documents="$fixture\Wide"
  $probe.Profile="$fixture\ProbeUser"
  Put 'ProbeUser\Client\prefs.js'
  Put 'ProbeUser\Client\Mail\Local Folders\Inbox'
  Put 'ProbeUser\Nested\second.pst'
  Put 'ProbeUser\Nested\Preferences'
  $at=@{n=0;mail=0;pst=0}
  $probe.GetAttributes={
    param($p)
    $at.n++
    if ($p.EndsWith('\Local Folders\Inbox')) { $at.mail=$at.n }
    if ($p.EndsWith('\Nested\second.pst')) { $at.pst=$at.n }
    [IO.File]::GetAttributes($p)
  }
  $null=Get-DataSafeApplicationInventory deep $probe
  $probe.Remove('GetAttributes')
  $probe.MaxEntries=$at.pst
  $interrupted=ConvertTo-DataSafeApplicationReport (Get-DataSafeApplicationInventory deep $probe) $jobs $probe
  $pair=ScanGroup $interrupted outlookData pst
  Check ($interrupted.reasons -contains 'limit' -and $pair.count -eq 2 -and $pair.bytes -eq 6 -and $pair.status -eq 'review') 'deep cutoff retains both verified archives and mixed selection'
  $probe.MaxEntries=$at.mail
  $interrupted=ConvertTo-DataSafeApplicationReport (Get-DataSafeApplicationInventory deep $probe) $jobs $probe
  $localMail=ScanGroup $interrupted thunderbird localMail
  Check ($interrupted.reasons -contains 'limit' -and $localMail.count -eq 1 -and $null -eq $localMail.bytes -and
    $localMail.status -eq 'unknown') 'cutoff enumerating Local Folders does not report zero bytes'
  $changed=$ctx.Clone()
  $changedPath="$fixture\Local\Google\Chrome\User Data\Default"
  $seen=@{n=0}
  $changed.GetAttributes={
    param($p)
    if ($p -eq $changedPath) {
      $seen.n++
      if ($seen.n -gt 1) { return 0x410 }
    }
    [IO.File]::GetAttributes($p)
  }
  $replaced=ConvertTo-DataSafeApplicationReport (Get-DataSafeApplicationInventory standard $changed) $jobs $changed
  Check (($replaced.reasons -join ',') -eq 'unsafe' -and (ScanGroup $replaced chrome bookmarks).status -eq 'unknown') 'changed ancestor invalidates queued bookmark'
  $seen.n=0
  $changed.GetAttributes={
    param($p)
    if ($p -eq "$changedPath\Bookmarks") {
      $seen.n++
      if ($seen.n -gt 1) { return 16 }
    }
    [IO.File]::GetAttributes($p)
  }
  $replaced=ConvertTo-DataSafeApplicationReport (Get-DataSafeApplicationInventory standard $changed) $jobs $changed
  Check ((ScanGroup $replaced chrome bookmarks).status -eq 'unknown') 'marker replaced by a directory before sizing'
  $report=ConvertTo-DataSafeApplicationReport -Inventory $scan -Jobs $jobs -Context $ctx
  Check ($report.apps.Count -eq 9 -and !$report.partial) 'all rows'
  Check ((ScanGroup $report chrome bookmarks).status -eq 'review') 'mixed bookmarks'
  Check ((ScanGroup $report chrome profile).status -eq 'excluded') 'disabled folder'
  Check ((ScanGroup $report edge profile).status -eq 'excluded') 'file and sibling prefix do not cover'
  Check ((ScanGroup $report brave profile).status -eq 'included') 'environment expansion'
  Check ((ScanGroup $report outlookData pst).status -eq 'included') 'redirected Documents'
  Check ((ScanGroup $report outlookData pst).count -eq 1 -and @($report.apps.groups | Where-Object kind -eq pst).Count -eq 1) 'one shared archive'
  foreach ($edition in 'outlookClassic','outlookNew') {
    $row=$report.apps | Where-Object id -eq $edition
    Check ($row.installation -eq 'detected' -and !$row.groups.Count) "shared data separate from $edition"
  }
  $denied=$ctx.Clone()
  $denied.GetAttributes={
    param($p)
    if ($p -in "$fixture\Local\Google\Chrome\User Data\Profile 2","$fixture\Local\Microsoft\Outlook","$fixture\Roam\Thunderbird\Profiles\b") {
      throw [UnauthorizedAccessException]::new()
    }
    [IO.File]::GetAttributes($p)
  }
  $mixed=ConvertTo-DataSafeApplicationReport (Get-DataSafeApplicationInventory standard $denied) @(@{enabled=$true;type='folder';path=$fixture}) $denied
  foreach ($group in (ScanGroup $mixed chrome bookmarks),(ScanGroup $mixed outlookData pst),(ScanGroup $mixed thunderbird localMail)) {
    Check ($group.count -eq 1 -and $null -eq $group.bytes -and $group.status -eq 'unknown') "denied sibling $($group.kind)"
  }
  Put 'User\Moved\Mail\Local Folders\Other\Sent'
  $individual=@(
    @{enabled=$true;type='file';path="$fixture\Roam\Microsoft\Templates\item.oft"}
    @{enabled=$true;type='folder';path="$fixture\User\Moved\Mail\Local Folders\Other"}
  )
  $parts=ConvertTo-DataSafeApplicationReport (Get-DataSafeApplicationInventory standard $ctx) $individual $ctx
  Check ((ScanGroup $parts outlookData templates).status -eq 'included') 'individual template'
  $mail=ScanGroup $parts thunderbird localMail
  Check ($mail.count -eq 1 -and $mail.bytes -eq 6 -and $mail.status -eq 'review') 'mixed local folders'
  Check (($report.apps | Where-Object id -eq chrome).installation -eq 'unknown') 'unknown installation'
  $lone=$scan.Clone()
  $lone.items=@(Found $scan outlookData ost)
  Check ((ScanGroup (ConvertTo-DataSafeApplicationReport $lone @() $ctx) outlookData ost).status -eq 'review') 'cache only'
  $exact=@(@{enabled=$true;type='file';path="$fixture\Docs\Outlook Files\SHARED.pst"})
  Check ((ScanGroup (ConvertTo-DataSafeApplicationReport $scan $exact $ctx) outlookData pst).status -eq 'included') 'exact file'
  $exact[0].type='folder'
  Check ((ScanGroup (ConvertTo-DataSafeApplicationReport $scan $exact $ctx) outlookData pst).status -eq 'excluded') 'folder job cannot match a file exactly'
  $lone.items+=[pscustomobject]@{app='outlookData';kind='pst';path=$null;bytes=$null;incomplete=$true;review=$false}
  Check ((ScanGroup (ConvertTo-DataSafeApplicationReport $lone @() $ctx) outlookData ost).status -eq 'review') 'unreadable archive is not PST evidence'
  $worker=Join-Path $PSScriptRoot '../../windows/scan-applications.ps1'
  function Run-FixtureWorker($mode='deep',$expectSizing=$true,$inputMode='normal') {
    $start=[Diagnostics.ProcessStartInfo]::new()
    $start.FileName=(Get-Process -Id $PID).Path
    $start.Arguments="-NoProfile -ExecutionPolicy Bypass -File ""$fixture\scan-applications.ps1"" -Mode $mode -ConfigPath ""$fixture\private-sentinel.json"""
    $start.UseShellExecute=$false
    $start.CreateNoWindow=$true
    $start.RedirectStandardOutput=$true
    $start.RedirectStandardError=$true
    if ($inputMode -ne 'normal') {
      $start.RedirectStandardInput=$true
      $start.EnvironmentVariables['DS_TEST_SLICE']='80'
    }
    $process=[Diagnostics.Process]::Start($start)
    try {
      $err=$process.StandardError.ReadToEndAsync()
      if ($inputMode -ne 'normal') {
        $read=$process.StandardOutput.ReadLineAsync()
        if (!$read.Wait(15000)) { $process.Kill(); throw 'Missing pause' }
        Check ($read.Result -cmatch '^PAUSED \{.+\}$' -and $read.Result -notmatch 'sentinel|ds-scan-|@|\\|shared|\.pst') 'flushed private pause line'
        $interim=$read.Result.Substring(7) | ConvertFrom-Json
        Check ($interim.partial -and $interim.reasons -contains 'limit') 'worker pause contract'
        if ($inputMode -ceq 'continue') {
          $process.StandardInput.WriteLine(('continue'+[Environment]::NewLine)*20)
        } elseif ($inputMode -ne 'eof') { $process.StandardInput.WriteLine($inputMode) }
        $process.StandardInput.Close()
      }
      $out=$process.StandardOutput.ReadToEndAsync()
      if (!$process.WaitForExit(30000)) { $process.Kill(); throw 'Fixture worker timeout' }
      if ($inputMode -ceq 'continue') {
        $lines=@($out.Result.TrimEnd() -split '\r?\n')
        Check (([regex]::Matches($err.Result,'(?m)^paused\r?$')).Count -eq $lines.Count) 'one stderr boundary per pause including first'
        Check ($process.ExitCode -eq 0 -and $lines[-1].StartsWith('{')) 'plain final report after continuation'
        return ($lines[-1] | ConvertFrom-Json)
      } elseif ($inputMode -ne 'normal') {
        Check ($process.ExitCode -eq 2 -and !$out.Result) 'EOF or invalid command cancels without final report'
        return
      }
      Check (!$process.ExitCode) 'worker completed'
      $signals="mail`nbrowsers`nmail`n"
      if ($expectSizing) { $signals+="browsers`n" }
      Check ([Text.Encoding]::UTF8.GetByteCount($err.Result) -le 1520) 'bounded worker activity'
      if ($mode -eq 'deep') { $signals+="folders`n(?:folders:(?:0|[1-9][0-9]{0,5})`n){1,91}" }
      Check (($err.Result.Replace("`r",'')) -cmatch ('^'+$signals+"selections`n\z")) 'fixed activity signals'
      Check ($out.Result -match '^\{[^\r\n]+\}\r?\n\z' -and $out.Result -notmatch 'sentinel|ds-scan-|@|\\|shared|\.pst') 'private JSON line'
      $out.Result | ConvertFrom-Json
    } finally { $process.Dispose() }
  }
  # Only the disposable worker copy has a fixture-only discovery provider.
  [IO.File]::Copy($worker,"$fixture\scan-applications.ps1")
  Put 'DataSafe.ApplicationScan.ps1' (@'
. $env:DS_SCAN_MODULE
function New-DataSafeApplicationContext {
  $provider=@{Profile="$PSScriptRoot\User"; Documents="$PSScriptRoot\Docs"; LocalAppData="$PSScriptRoot\Local";
    RoamingAppData="$PSScriptRoot\Roam"; FixedDrives=@([IO.Path]::GetPathRoot($PSScriptRoot)); Installed=@(); ExcludedRoots=@()}
  if ($env:DS_TEST_SLICE) { $provider.MaxEntries=[int]$env:DS_TEST_SLICE }
  return $provider
}
'@)
  $env:DS_SCAN_MODULE=$scanner
  $legacy=[pscustomobject]@{destination=[pscustomobject]@{mode='label';label='sentinel';baseFolder='legacy'}}
  Check (@(Get-DataSafeScanExclusions $legacy @('C:\','D:\')) -contains 'D:\legacy') 'exclude by label without volume query'
  $rootOnly=[pscustomobject]@{destination=[pscustomobject]@{driveLetter='Q:';baseFolder=''}}
  Check ((Get-DataSafeScanExclusions $rootOnly @()) -eq 'Q:\') 'legacy root destination'
  $blockedCtx=$ctx.Clone()
  $unsafeProbes=[Collections.Generic.List[string]]::new()
  $blockedCtx.GetAttributes={param($p) $unsafeProbes.Add($p); return 0x410}
  $blockedReport=Invoke-DataSafeApplicationScan standard "$fixture\sentinel.json" $blockedCtx
  Check ($blockedReport.partial -and $unsafeProbes.Count -eq 1) 'config reparse ancestor stops all reads'
  $blockedReport=Invoke-DataSafeApplicationScan standard '\\host\share\sentinel.json' $blockedCtx
  Check ($blockedReport.partial -and $unsafeProbes.Count -eq 1) 'network config never probed'
  $blockedCtx.GetAttributes={param($p) $unsafeProbes.Add($p); [IO.File]::GetAttributes($p)}
  foreach ($invalid in '"destination":[]','"destination":{"baseFolder":"custom"}','"knownDestinations":[{"baseFolder":"custom"}]','"knownDestinations":[{}]') {
    $unsafeProbes.Clear()
    Put 'private-sentinel.json' ('{"jobs":[],'+$invalid+'}')
    $blockedReport=Invoke-DataSafeApplicationScan deep "$fixture\private-sentinel.json" $blockedCtx
    Check ($blockedReport.partial -and !($unsafeProbes -match '\\(User|Docs|Local|Roam)$' | Where-Object { $_.StartsWith($fixture) })) 'invalid destination prevents discovery'
  }
  Put 'private-sentinel.json' '{"jobs":[],"destination":{"mode":"driveLetter","driveLetter":"","selectedPath":"","baseFolder":"DataSafe Backup"}}'
  $unconfigured=Invoke-DataSafeApplicationScan standard "$fixture\private-sentinel.json" $ctx
  Check (!$unconfigured.partial -and (ScanGroup $unconfigured outlookData pst).count -eq 1) 'unconfigured destination permits discovery'
  $changing=$ctx.Clone()
  $changing.GetAttributes={
    param($p)
    if ($p -eq "$fixture\Docs\Outlook Files") { Put 'private-sentinel.json' '{"jobs":[]}' }
    [IO.File]::GetAttributes($p)
  }
  Check ($null -eq (Invoke-DataSafeApplicationScan standard "$fixture\private-sentinel.json" $changing)) 'external save discards report'
  Put 'Settings\config.json' '{"jobs":[]}'
  $reads=@{folder=0;file=0}
  $changing.GetAttributes={
    param($p)
    if ($p -eq "$fixture\Settings" -and (++$reads.folder) -eq 2) { return 0x410 }
    if ($p -eq "$fixture\Settings\config.json") { $reads.file++ }
    [IO.File]::GetAttributes($p)
  }
  $recheck=Invoke-DataSafeApplicationScan standard "$fixture\Settings\config.json" $changing
  Check ($null -eq $recheck -and $reads.folder -eq 2 -and $reads.file -eq 1) 'settings recheck stops at changed ancestor'
  $huge=$scan.Clone()
  $huge.items=@([pscustomobject]@{app='chrome';kind='profile';path=$fixture;bytes=9007199254740992L;incomplete=$false;review=$false})
  $over=ConvertTo-DataSafeApplicationReport $huge @() $ctx
  Check ($over.partial -and $null -eq (ScanGroup $over chrome profile).bytes) 'safe integer limit'
  Put 'User\sentinel.pst'
  Put 'private-sentinel.json' (@{jobs=$jobs;name='sentinel@example.invalid';destination=@{selectedPath="$fixture\User\Destination"}
    knownDestinations=@(@{driveLetter=$fixture.Substring(0,1);baseFolder=$fixture.Substring(3)+'\User\Nested'})} | ConvertTo-Json -Depth 6)
  $snapshot=Snapshot
  $wire=Run-FixtureWorker
  Run-FixtureWorker -inputMode eof
  Run-FixtureWorker -inputMode Continue
  $resumedWire=Run-FixtureWorker -inputMode continue
  Check (($wire | ConvertTo-Json -Depth 6) -ceq ($resumedWire | ConvertTo-Json -Depth 6)) 'resumed worker matches full worker'
  Check ((Run-FixtureWorker standard).mode -eq 'standard') 'standard worker activity'
  Check ($wire.version -eq 1 -and $wire.mode -eq 'deep' -and !$wire.partial -and $wire.apps.Count -eq 9) 'wire contract'
  Check ((ScanGroup $wire outlookData pst).count -eq 2) 'saved destinations excluded, including historical'
  Check ((ScanGroup $wire outlookData pst).status -eq 'review') 'saved mixed archive'
  Check ((Snapshot) -eq $snapshot) 'worker read only'
  [IO.File]::Delete("$fixture\User\sentinel.pst")
  foreach ($badConfig in @(
    @{json='{sentinel';sizing=$false}
    @{json='{"jobs":"sentinel"}';sizing=$false}
    @{json='{"jobs":[{"enabled":"false","type":"folder","path":"sentinel"}]}';sizing=$true}
  )) {
    Put 'private-sentinel.json' $badConfig.json
    $badReport=Run-FixtureWorker -expectSizing $badConfig.sizing
    Check ($badReport.partial -and !@($badReport.apps.groups | Where-Object status -ne unknown).Count) 'malformed settings fail closed'
  }
  Put 'Docs\places.sqlite\not-a-marker'
  Put 'Docs\unrelated\places.sqlite'
  Put 'Docs\unrelated\prefs.js\Mail'
  Put 'User\Other\Firefox\Profiles\extra\nested\places.sqlite'
  Put 'Local\Google\Chrome\User Data\Default\nested\Bookmarks'
  Put 'User\Chrome\Fake\Bookmarks\notes'
  Put 'User\Chrome\Fake\Preferences'
  Put 'User\Bogus\Mail'
  Put 'User\Bogus\prefs.js'
  $markers=Get-DataSafeApplicationInventory deep $ctx
  Check (@(Found $markers firefox profile).Count -eq 3) 'directory and lone file do not claim unrelated data'
  Check (@(Found $markers firefox bookmarks).Count -eq 3) 'only direct places database'
  Check (@(Found $markers chrome bookmarks).Count -eq 2) 'only direct bookmark files'
  Check (@(Found $markers chrome profile).Count -eq 2) 'directory is not bookmarks'
  Check (@(Found $markers thunderbird profile).Count -eq 2) 'mail must be a directory'
  Check ((Get-Command ConvertTo-DataSafeScanPath).Definition -notmatch '::GetFullPath') 'no framework expansion before checks'
  Check ((ConvertTo-DataSafeScanPath 'C:/outside//dir~x/') -eq 'C:\outside\dir~x') 'lexical normalization'
  $empty=$ctx.Clone()
  foreach ($k in 'Documents','LocalAppData','RoamingAppData','Profile') {
    $empty[$k]="$fixture\empty\$k"
    [void][IO.Directory]::CreateDirectory($empty[$k])
  }
  [void][IO.Directory]::CreateDirectory("$fixture\empty\Profile\child")
  $attrCount=@{n=0}
  $empty.GetAttributes={param($p) $attrCount.n++; [IO.File]::GetAttributes($p)}
  Check (!(Get-DataSafeApplicationInventory deep $empty).partial) 'empty tree clean'
  $empty.MaxEntries=$attrCount.n
  Check ((Get-DataSafeApplicationInventory deep $empty).partial) 'no movement into empty child after budget'
  $invalid=$ctx.Clone()
  $invalid.ExcludedRoots=@("$fixture\User\..\User\Destination")
  $badExclusion=Get-DataSafeApplicationInventory deep $invalid
  Check ($badExclusion.partial -and !$badExclusion.items.Count) 'unsupported exclusion fails closed'
  Put 'User\real long name~1.pst'
  $tilde=Get-DataSafeApplicationInventory deep $ctx
  Check (@(Found $tilde outlookData pst).Count -eq 3) 'long tilde names preserved'
  Put 'User\short~1.pst'
  Check ((Get-DataSafeApplicationInventory deep $ctx).partial) 'unsupported alias marks scan partial'
  Put 'Docs\Alternate\prefs.js'
  Put 'Docs\Alternate\Mail\Local Folders\Inbox'
  $oldIni=[IO.File]::ReadAllText("$fixture\Roam\Thunderbird\profiles.ini")
  Put 'Roam\Thunderbird\profiles.ini' ("[Profile0]" + [Environment]::NewLine + "IsRelative=0" + [Environment]::NewLine + "Path=$fixture\Docs\Alternate")
  $conflict=Get-DataSafeApplicationInventory standard $ctx
  foreach ($id in 'firefox','thunderbird') {
    Check ($conflict.partial -and @($conflict.items | Where-Object { $_.app -eq $id -and $_.review }).Count -gt 0) 'disputed profile review'
  }
  Check (@($conflict.items | Where-Object { $_.kind -eq 'profile' -and $_.path -eq "$fixture\Docs\Alternate" }).Count -le 1) 'shared profile not counted twice'
  $oldFirefox=[IO.File]::ReadAllText("$fixture\Roam\Mozilla\Firefox\profiles.ini")
  $mailMapping="[Profile0]" + [Environment]::NewLine + "IsRelative=0" + [Environment]::NewLine + "Path=$fixture\User\Moved"
  Put 'Roam\Mozilla\Firefox\profiles.ini' $mailMapping
  Put 'Roam\Thunderbird\profiles.ini' $mailMapping
  $late=Get-DataSafeApplicationInventory standard $ctx
  Check ((ScanGroup (ConvertTo-DataSafeApplicationReport $late @() $ctx) thunderbird localMail).status -eq 'review') 'disputed path review'
  foreach ($kind in 'profile','localMail') {
    $disputed=@(Found $late thunderbird $kind | Where-Object { $_.path.StartsWith("$fixture\User\Moved") })
    Check ($disputed.Count -eq 1 -and $disputed[0].review) "late disputed $kind"
  }
  Put 'Roam\Mozilla\Firefox\profiles.ini' $oldFirefox
  Put 'Roam\Thunderbird\profiles.ini' $oldIni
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
  $partialReport=ConvertTo-DataSafeApplicationReport $unsafe $jobs $ctx
  $archives=ScanGroup $partialReport outlookData pst
  Check ($partialReport.partial -and $archives.count -eq 3 -and $null -eq $archives.bytes -and $archives.status -eq 'unknown') 'partial counts'
  $unreadable=ScanGroup $partialReport chrome bookmarks
  Check ($unreadable.count -eq 0 -and $null -eq $unreadable.bytes -and $unreadable.status -eq 'unknown') 'inaccessible group'
  Check ($unsafe.partial) 'unsafe locations'
  Check (@($unsafe.items | Where-Object { $_.app -eq 'firefox' -and $_.review -and !$_.path }).Count -eq 1) 'unsupported mapping needs review'
  Check (@($unsafe.items | Where-Object { $_.app -eq 'chrome' -and $_.kind -eq 'bookmarks' -and $_.incomplete }).Count -gt 0) 'unknown inaccessible bookmarks'
  Check (!($probes -match '\\(UserOther|blocked\\child|Destination\\|DataSafe Backups\\)')) 'no external or excluded probe'
  Check (@(Found $unsafe outlookData pst).Count -eq 3) 'only expected archives'
  Check (!(@(Found $unsafe outlookData pst) | Where-Object { $_.path -match '(offline|denied|recall)\.pst$' })) 'no placeholder archives'
  Check (@($unsafe.items | Where-Object { $_.kind -eq 'pst' -and $_.incomplete }).Count -gt 0) 'unknown on denied'
  $ctx.FixedDrives=@()
  $probes.Clear()
  Check ((Get-DataSafeApplicationInventory deep $ctx).partial -and !$probes.Count) 'no nonfixed probes'
  # The redirected Documents root has a registered ancestor outside scope.
  $forbiddenCalls=0
  $sync='Q:\PrivateSync'
  $redirect="$sync\Documents"
  $outlook="$redirect\Outlook Files"
  $cloudTag=2415919130L # IO_REPARSE_TAG_CLOUD
  function Entry($name,$attributes=16,$tag=0,$state=0) {
    [pscustomobject]@{Name=$name;Attributes=$attributes;Tag=$tag;State=$state;Length=42L;FileId="ID-$name"}
  }
  $tree=@{
    'Q:\'=@(Entry PrivateSync 0x410 $cloudTag 3)
    $sync=@(Entry Documents 0x410 $cloudTag 9)
    $redirect=@(
      Entry 'Outlook Files' 0x410 $cloudTag 9
      Entry Elsewhere
      Entry Destination
      Entry Junction 0x410 2684354563L 0
      Entry Changed
      Entry Replaced
      Entry Unidentified
    )
    "$redirect\Elsewhere"=@(Entry extra.pst 32)
    $outlook=@(
      Entry local.pst 0x420 $cloudTag 9
      Entry offline.pst 0x1420 $cloudTag 9
      Entry recall.pst 0x40420 $cloudTag 9
      Entry recallData.pst 0x400420 $cloudTag 9
      Entry partial.pst 0x420 $cloudTag 17
      Entry partialDisk.pst 0x420 $cloudTag 33
      Entry invalid.pst 0x420 $cloudTag 4294967295L
      Entry unknown.pst 0x420 123 9
      Entry noState.pst 32 0 $null
    )
  }
  $tree[$redirect][-1].FileId=$null
  $cloud=@{FixedDrives=@('Q:\','R:\');Installed=@();Profile='R:\User';Documents=$redirect
    LocalAppData='R:\Local';RoamingAppData='R:\Roam';ExcludedRoots=@("$redirect\Destination")
    OneDriveRoots=@($sync,'Q:\Private','\\host\share','S:\Other')
    GetAttributes={param($p)
      if (!$p.StartsWith('R:\')) { $script:forbiddenCalls++ }
      if ($p -eq 'R:\') { return 16 }
      throw [IO.FileNotFoundException]::new()
    }
    OpenDirectory={param($parent,$name)
      $p=if ($parent) { [IO.Path]::Combine($parent.Path,$name) } else { $name }
      if ($name -eq 'Changed') { $d=Entry Changed 0x410 2684354563L 0 }
      elseif ($name -eq 'Replaced') { $d=Entry 'new-directory' }
      elseif ($tree.ContainsKey($p)) { $d=Entry $name 0x410 $cloudTag 9 }
      else { $script:forbiddenCalls++; throw 'Forbidden open' }
      if (!$parent) { $d=Entry $name }
      $d | Add-Member NoteProperty Path $p
      $d | Add-Member ScriptMethod Dispose {}
      $d
    }
    OnDiskEntries={param($handle,$filter)
      $p=$handle.Path
      if (($p -eq 'Q:\' -and $filter -ne 'PrivateSync') -or ($p -eq $sync -and $filter -ne 'Documents') -or
        !$tree.ContainsKey($p)) { $script:forbiddenCalls++; throw 'Forbidden enumeration' }
      $rows=@($tree[$p] | Where-Object { !$filter -or $_.Name -eq $filter })
      return ,([Collections.Generic.List[object]]::new([object[]]$rows).GetEnumerator())
    }
  }
  $localScan=Get-DataSafeApplicationInventory standard $cloud
  $archives=@(Found $localScan outlookData pst)
  Check ($archives.Count -eq 1 -and $archives[0].bytes -eq 42 -and $archives[0].path -eq "$outlook\local.pst") 'only verified local PST'
  $tree[$sync][0].FileId='old-Documents'
  $changedScan=Get-DataSafeApplicationInventory standard $cloud
  Check (($changedScan.reasons -join ',') -eq 'unsafe' -and !@(Found $changedScan outlookData pst).Count) 'changed redirected ancestor identity blocks descent'
  $tree[$sync][0].FileId='ID-Documents'
  $cloudDeep=Get-DataSafeApplicationInventory deep $cloud
  Check (@(Found $cloudDeep outlookData pst).Count -eq 2) 'deep local archive counted once'
  $summary=ConvertTo-DataSafeApplicationReport $cloudDeep @() $cloud
  Check ($summary.partial -and $summary.reasons -contains 'cloudUnavailable' -and $summary.reasons -contains 'unsafe') 'fixed causes'
  Check (($summary | ConvertTo-Json -Depth 6) -notmatch 'Private|Q:|local\.pst') 'no cloud paths'
  $allEntries=$tree[$outlook]
  $tree[$outlook]=@($allEntries[0])
  $cleanCloud=Get-DataSafeApplicationInventory standard $cloud
  $chosen=@(@{enabled=$true;type='folder';path='R:\User\Documents';windowsKnownFolder='MyDocuments'})
  $saved=ConvertTo-DataSafeApplicationReport $cleanCloud $chosen $cloud
  $archives=ScanGroup $saved outlookData pst
  Check (!$saved.partial -and $archives.status -eq 'included' -and $archives.bytes -eq 42) 'verified redirected selection without provider probe'
  $cloudBudget=$cloud.Clone()
  $cloudBudget.MaxEntries=8 # Drive, three exact lookups and opens, one file.
  $pinTest=$cloudBudget.Clone()
  $pinTest.MaxEntries=7
  $cloudState=@{paused=$false}
  $pinTest.OpenDirectory={
    param($parent,$name)
    $opened=& $cloud.OpenDirectory $parent $name
    if ($cloudState.paused -and $name -eq 'Documents') { $opened.FileId='changed' }
    return $opened
  }
  $lostPin=Get-DataSafeApplicationInventory deep $pinTest { $cloudState.paused=$true; return $true }
  Check ($cloudState.paused -and $lostPin.reasons -contains 'unsafe' -and
    !@(Found $lostPin outlookData pst).Count) 'changed cloud ancestor stops held iterator'
  $cut=Get-DataSafeApplicationInventory standard $cloudBudget
  Check ($cut.partial -and ($cut.reasons -join ',') -eq 'limit') "registered enumeration only limit: $($cut.reasons)"
  $siblings=$cloud.Clone()
  $siblings.Desktop="$sync\Desktop"
  $siblings.MyPictures="$sync\Pictures"
  $otherJobs=@(
    @{enabled=$true;type='folder';path='R:\User\Desktop';windowsKnownFolder='Desktop'}
    @{enabled=$true;type='folder';path='R:\User\Pictures';windowsKnownFolder='MyPictures'}
  )
  $standard=Get-DataSafeApplicationInventory standard $siblings
  $withSiblings=ConvertTo-DataSafeApplicationReport $standard ($chosen+$otherJobs) $siblings
  Check (!$withSiblings.partial -and (ScanGroup $withSiblings outlookData pst).status -eq 'included') 'unvisited siblings preserve verified Documents'
  $otherJobs[0].path=$redirect
  $ambiguous=ConvertTo-DataSafeApplicationReport $standard $otherJobs $siblings
  Check (($ambiguous.reasons -join ',') -eq 'settings' -and (ScanGroup $ambiguous outlookData pst).status -eq 'unknown') 'uncertain fallback cannot prove coverage'
  $certain=ConvertTo-DataSafeApplicationReport $standard ($chosen+$otherJobs) $siblings
  Check (!$certain.partial -and (ScanGroup $certain outlookData pst).status -eq 'included') 'independent coverage overrides uncertain fallback'
  $combined=$standard.Clone()
  $combined.items=@($standard.items)+@(Found $scan outlookData templates)+@(Found $scan outlookData signatures)
  $otherJobs[0].path="$fixture\Roam\Microsoft\Templates"
  $scoped=ConvertTo-DataSafeApplicationReport $combined ($chosen+$otherJobs) $siblings
  Check ((ScanGroup $scoped outlookData templates).status -eq 'unknown' -and
    (ScanGroup $scoped outlookData signatures).status -eq 'excluded' -and
    (ScanGroup $scoped outlookData pst).status -eq 'included') 'only overlapping assigned files are uncertain'
  $ancestor=$siblings.Clone()
  $ancestor.Desktop=$sync
  $possibleRedirect=ConvertTo-DataSafeApplicationReport $standard $otherJobs $ancestor
  Check ((ScanGroup $possibleRedirect outlookData pst).status -eq 'unknown') 'unverified redirected ancestor may cover archive'
  $otherJobs[0].path='..\invalid'
  $invalidJob=ConvertTo-DataSafeApplicationReport $standard ($chosen+$otherJobs) $siblings
  Check ($invalidJob.partial -and (ScanGroup $invalidJob outlookData pst).status -eq 'unknown') 'malformed fallback fails closed'
  $tree[$outlook]=$allEntries
  $privateConfig=Invoke-DataSafeApplicationScan standard "$redirect\private.json" $cloud
  Check ($privateConfig.reasons -contains 'settings') 'no cloud settings read'
  Check ($mixed.reasons -contains 'access') 'access failure reason'
  $cloud.MaxDepth=0
  $bounded=Get-DataSafeApplicationInventory deep $cloud
  Check ($bounded.reasons -contains 'limit' -and @(Found $bounded outlookData pst).Count -eq 1) 'bounded deep cloud traversal'
  $cloud.Remove('MaxDepth')
  $missing=$cloud.Clone()
  $missing.OnDiskEntries={throw [EntryPointNotFoundException]::new()}
  $unavailable=Get-DataSafeApplicationInventory standard $missing
  Check ($unavailable.reasons -contains 'cloudUnavailable' -and !@(Found $unavailable outlookData pst).Count) 'no unsafe fallback'
  $sibling=$cloud.Clone()
  $sibling.OneDriveRoots=@('Q:\Private')
  $sibling.GetAttributes={param($p)
    if ($p -eq 'Q:\') { return 16 }
    if ($p -eq 'Q:\PrivateSync') { return 0x410 }
    if ($p.StartsWith('Q:\')) { $script:forbiddenCalls++ }
    throw [IO.FileNotFoundException]::new()
  }
  Check (!@(Found (Get-DataSafeApplicationInventory standard $sibling) outlookData pst).Count) 'sibling prefix is not registered'
  Check ($forbiddenCalls -eq 0) 'no hydration or traversal'
  $mixedJobs=$cloud.Clone()
  $mixedJobs.Desktop="$redirect\Desktop"
  $mixedJobs.MyPictures="$redirect\Pictures"
  $tree[$redirect]=@(Entry Desktop; Entry Pictures)
  $tree[$mixedJobs.Desktop]=@(Entry desktop.pst 32)
  $tree[$mixedJobs.MyPictures]=@(Entry pictures.pst 32)
  $redirectJobs=@(
    @{enabled=$true;type='folder';path='R:\User\Desktop';windowsKnownFolder='Desktop'}
    @{enabled=$true;type='folder';path='R:\User\Pictures';windowsKnownFolder='MyPictures'}
    @{enabled=$true;type='folder';path='R:\Other'}
  )
  $mixedScan=Get-DataSafeApplicationInventory deep $mixedJobs
  $mixedSaved=ConvertTo-DataSafeApplicationReport $mixedScan $redirectJobs $mixedJobs
  $mixedGroup=ScanGroup $mixedSaved outlookData pst
  Check (!$mixedSaved.partial -and $mixedGroup.count -eq 2 -and $mixedGroup.status -eq 'included') 'deep redirects keep mixed saved selections'
  $native=$ctx.Clone()
  $native.FixedDrives=@([IO.Path]::GetPathRoot($fixture))
  $native.Remove('GetAttributes')
  $native.OneDriveRoots=@("$fixture\Docs","$fixture\Roam")
  $nativeScan=Get-DataSafeApplicationInventory standard $native
  Check (@(Found $nativeScan outlookData pst).Count -eq 4) 'native on-disk iterator on disposable directories'
  $native.OneDriveRoots+="$fixture\User\Nested"
  $nativeDeep=Get-DataSafeApplicationInventory deep $native
  Check (@(Found $nativeDeep outlookData pst | Where-Object path -eq "$fixture\User\Nested\Archive\deep.pst").Count -eq 1) 'registered root inside ordinary profile'
  Check (!@(Found $nativeScan thunderbird profile | Where-Object path -eq "$fixture\User\Moved").Count) 'never read registered profiles.ini'
  Write-Host "$assertions application scan assertions passed"
} finally {
  if ([IO.Directory]::Exists($fixture)) { [IO.Directory]::Delete($fixture,$true) }
}
