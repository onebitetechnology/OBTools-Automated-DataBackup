# Source-only helpers. The worker must project this private inventory before emitting anything.
function ConvertTo-DataSafeScanPath([string]$Path) {
  # GetFullPath can resolve short names through filesystem probes on .NET Framework.
  # Keep this strictly lexical until scope and every ancestor have been checked.
  $p=$Path.Replace('/','\') -replace '\\{2,}','\'
  if ($p -notmatch '^[a-z]:\\' -or $p.Substring(3) -match '[<>:"|?*\x00-\x1F]') { return }
  foreach ($part in $p.Substring(3).Split('\')) {
    # No Win32 trimming, device names, parent traversal, or alternate short-name aliases.
    if ($part -match '[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)|^[^ .]{1,6}~[0-9]+(\.[^ .]{1,3})?$') { return }
  }
  if ($p.Length -gt 3) { return $p.TrimEnd('\') }
  return $p
}

function Test-DataSafeScanWithin([string]$Path,[string]$Root) {
  return ($Root -and ($Path.Equals($Root,[StringComparison]::OrdinalIgnoreCase) -or
    $Path.StartsWith($Root.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)))
}

function Get-DataSafeApplicationInventory {
  param([ValidateSet('standard','deep')][string]$Mode,[hashtable]$Context)
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $deep=$Mode -eq 'deep'
  $limits=@{MaxEntries=50000; MaxSeconds=15; MaxDepth=40}
  if ($deep) { $limits.MaxEntries=250000; $limits.MaxSeconds=90 }
  foreach ($key in @($limits.Keys)) {
    if ($Context.ContainsKey($key)) { $limits[$key]=[Math]::Min($limits[$key],[int]$Context[$key]) }
  }
  $apps=@{}
  foreach ($id in 'chrome','edge','brave','firefox','opera','thunderbird','outlookClassic','outlookNew','outlookData') {
    $apps[$id]=if ($Context.Installed -contains $id) { 'detected' } else { 'unknown' }
  }
  $items=[Collections.Generic.List[object]]::new()
  $inventory=@{apps=$apps;items=$items;partial=$false;mode=$Mode.ToLowerInvariant()}
  $known=@{}
  $claims=@{}
  $disputes=@{}
  $counted=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $visited=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $roots=@{}
  $excluded=@()
  $attrHook=$Context['GetAttributes']

  function Add-Item($App,$Kind,$Path,$Review=$false) {
    $key="$App|$Kind|$Path|$Review"
    if (!$known.ContainsKey($key)) {
      # A mapping can establish a dispute before either app has a marker here.
      if ($Path -and $disputes.ContainsKey($App)) {
        foreach ($dir in $disputes[$App].Keys) {
          Assert-Budget
          if (Test-DataSafeScanWithin $Path $dir) { $Review=$true; break }
        }
      }
      $item=[pscustomobject]@{app=$App;kind=$Kind;path=$Path;bytes=[long]0;incomplete=$false;review=$Review;files=$null}
      $known[$key]=$item
      $items.Add($item)
    }
    return $known[$key]
  }
  function Set-Incomplete($App,$Kind,$Owner=$null) {
    $inventory.partial=$true
    if (!$App) { return }
    if (!$Owner) { $Owner=Add-Item $App $Kind $null }
    $Owner.incomplete=$true
    $Owner.bytes=$null
  }
  function Set-LocationIncomplete($App,$Kind,$Owner=$null) {
    Set-Incomplete $App $Kind $Owner
    # A candidate directory can contain more than its primary data kind.
    if ($Kind -eq 'profile') {
      if ($App -eq 'thunderbird') { Set-Incomplete $App localMail }
      elseif ($App) { Set-Incomplete $App bookmarks }
    } elseif ($App -eq 'outlookData') {
      if ($Kind -ne 'pst') { Set-Incomplete $App pst }
      if ($Kind -ne 'ost') { Set-Incomplete $App ost }
    }
  }
  function Assert-Budget {
    if ($limits.MaxEntries -le 0 -or $clock.Elapsed.TotalSeconds -ge $limits.MaxSeconds) { throw 'Scan limit' }
  }
  function Use-Budget {
    Assert-Budget
    $limits.MaxEntries--
  }
  function Register-Claim($Dir,$App) {
    if (!$claims.ContainsKey($Dir)) { $claims[$Dir]=$App; return }
    if ($claims[$Dir] -eq $App) { return }
    foreach ($id in $claims[$Dir],$App) {
      if (!$disputes.ContainsKey($id)) { $disputes[$id]=@{} }
      if ($disputes[$id].ContainsKey($Dir)) { continue }
      $disputes[$id][$Dir]=$true
      Set-Incomplete $id profile (Add-Item $id profile $null $true)
      foreach ($item in $items) {
        Assert-Budget
        if ($item.app -eq $id -and (Test-DataSafeScanWithin $item.path $Dir)) {
          $item.review=$true
        }
      }
    }
  }
  function In-DeepScope($Path) {
    return ($deep -and ((Test-DataSafeScanWithin $Path $roots['Profile']) -or
      (Test-DataSafeScanWithin $Path $roots['Documents'])))
  }
  function Is-Pruned($Path) {
    if ($Path -match '\\(DataSafe Backups|Latest Backup|Earlier Versions|\.datasafe|Cache|Code Cache|GPUCache|Cache2|Service Worker\\CacheStorage|ShaderCache|startupCache)(\\|$)') { return $true }
    foreach ($skip in $excluded) { if (Test-DataSafeScanWithin $Path $skip) { return $true } }
    return $false
  }
  function Read-Attributes($Path) {
    Use-Budget
    try {
      if ($attrHook) { $attr=[int](& $attrHook $Path) }
      else { $attr=[int][IO.File]::GetAttributes($Path) }
    } catch [IO.FileNotFoundException],[IO.DirectoryNotFoundException] { return }
    # Reparse, offline, recall-on-open, recall-on-data-access.
    if ($attr -band 0x441400) { throw 'Unavailable' }
    return $attr
  }
  function In-Scope($Path) {
    if (!$Path -or $Context.FixedDrives -notcontains $Path.Substring(0,3) -or (Is-Pruned $Path)) { return $false }
    foreach ($root in $roots.Values) {
      if (Test-DataSafeScanWithin $Path $root) { return $true }
    }
    return $false
  }
  function Check-Path($Path) {
    $path=ConvertTo-DataSafeScanPath $Path
    if (!(In-Scope $path)) { throw 'Outside scope' }
    $cursor=$path.Substring(0,3)
    $attr=Read-Attributes $cursor
    foreach ($part in $path.Substring(3).Split('\')) {
      if ($null -eq $attr) { return }
      if (!($attr -band 16)) { throw 'Invalid ancestor' }
      $cursor=[IO.Path]::Combine($cursor,$part)
      $attr=Read-Attributes $cursor
    }
    return $attr
  }

  function Add-File($File,$Owner) {
    if ($Owner -and $counted.Add($File.FullName) -and !$Owner.incomplete) {
      try {
        $Owner.bytes+=$File.Length
        if ($Owner.kind -in 'profile','localMail','templates','signatures') {
          # At most one reference per counted file, bounded by the traversal budget.
          if ($null -eq $Owner.files) { $Owner.files=[Collections.Generic.List[string]]::new() }
          $Owner.files.Add($File.FullName)
        }
      }
      catch { Set-Incomplete $Owner.app $Owner.kind $Owner }
    }
  }

  # Only directory mappings are consumed. Cap the read itself, not just the initial size check.
  function Read-Mappings($Base) {
    $ini=[IO.Path]::Combine($Base,'profiles.ini')
    if ($null -eq (Check-Path $ini)) { return }
    Assert-Budget
    $stream=[IO.File]::OpenRead($ini)
    try {
      if ($stream.Length -gt 65536) { throw 'Mapping limit' }
      $buffer=[byte[]]::new([int]$stream.Length)
      $offset=0
      while ($offset -lt $buffer.Length) {
        $n=$stream.Read($buffer,$offset,$buffer.Length-$offset)
        if (!$n) { throw 'Short mapping' }
        $offset+=$n
      }
    } finally { $stream.Dispose() }
    $lines=[Text.UTF8Encoding]::new($false,$true).GetString($buffer).TrimStart([char]0xfeff) -split '\r?\n'
    $profile=$false
    foreach ($line in ($lines + '[end]')) {
      if ($line -match '^\s*\[') {
        if ($profile) {
          if (!$mapping -or ($relative -and $mapping -match '^[\\/]|:')) { throw 'Invalid mapping' }
          if ($relative) { [IO.Path]::Combine($Base,$mapping) } else { $mapping }
        }
        $profile=$line -match '^\s*\[Profile\d+\]'
        $relative=$true
        $mapping=$null
      } elseif ($profile -and $line -match '^\s*Path\s*=(.*)$') { $mapping=$Matches[1].Trim() }
      elseif ($profile -and $line -match '^\s*IsRelative\s*=(.*)$') {
        if ($Matches[1].Trim() -notin '0','1') { throw 'Invalid mapping' }
        $relative=$Matches[1].Trim() -eq '1'
      }
    }
  }

  # Stream one directory at a time. Defer descent until sibling marker names establish
  # ownership, so file ordering cannot change the totals. Never open data files.
  function Visit-Directory($Dir,$App,$Kind,$Depth,$Owner=$null) {
    if ($Depth -gt $limits.MaxDepth) { Set-LocationIncomplete $App $Kind $Owner; return }
    # A shallow known-profile probe must not block later deep traversal.
    $visitKey=if ($Kind -eq 'profile' -and !$Owner) { "$App|$Dir" } else { $Dir }
    if (!$visited.Add($visitKey) -or ($visitKey -ne $Dir -and $visited.Contains($Dir))) { return }
    $files=[Collections.Generic.List[object]]::new()
    $dirs=[Collections.Generic.List[string]]::new()
    $names=@{}
    $folders=@{}
    $failed=$false
    $iterator=$null
    try {
      Assert-Budget
      $iterator=[IO.DirectoryInfo]::new($Dir).EnumerateFileSystemInfos().GetEnumerator()
      while ($true) {
        Assert-Budget
        if (!$iterator.MoveNext()) { break }
        $entry=$iterator.Current
        $path=$entry.FullName
        if (Is-Pruned $path) { Use-Budget; continue }
        if (!(ConvertTo-DataSafeScanPath $path)) { Use-Budget; $failed=$true; continue }
        try {
          $attr=Read-Attributes $path
          if ($null -eq $attr) { throw 'Changed' }
          if ($attr -band 16) { $folders[$entry.Name]=$true; $dirs.Add($path) }
          else { $names[$entry.Name]=$true; $files.Add($entry) }
        } catch {
          if ($limits.MaxEntries -le 0 -or $clock.Elapsed.TotalSeconds -ge $limits.MaxSeconds) { throw }
          $failed=$true
          if ($entry.Extension -in '.pst','.ost' -and ($App -eq 'outlookData' -or (In-DeepScope $path))) {
            Set-Incomplete outlookData ($entry.Extension.Substring(1).ToLowerInvariant())
          } elseif ($App -in 'chrome','brave','edge','opera','firefox' -and $entry.Name -in 'Bookmarks','places.sqlite') {
            Set-Incomplete $App bookmarks
          }
        }
      }
    } catch {
      Set-LocationIncomplete $App $Kind $Owner
      if ($limits.MaxEntries -le 0 -or $clock.Elapsed.TotalSeconds -ge $limits.MaxSeconds) { throw }
      return
    } finally {
      if ($null -ne $iterator) { $iterator.Dispose() }
    }

    if (!$Owner -and $Kind -in 'profile','search') {
      if (!$App) {
        if ($names['places.sqlite'] -and ($names['prefs.js'] -or $Dir -match '\\Firefox\\Profiles\\[^\\]+$')) { $App='firefox' }
        elseif ($names['prefs.js'] -and ($folders['Mail'] -or $folders['ImapMail'])) { $App='thunderbird' }
        elseif ($names['Bookmarks'] -and $names['Preferences']) {
          $App=switch -Regex ($Dir) {
            '\\Chrome\\' { 'chrome'; break }
            '\\Edge\\' { 'edge'; break }
            '\\Brave(-Browser)?\\' { 'brave'; break }
            '\\Opera( Stable| GX Stable| Software)?(\\|$)' { 'opera'; break }
          }
        }
      }
      if (($App -in 'chrome','edge','brave','opera' -and ($names['Bookmarks'] -or $names['Preferences'])) -or
        ($App -eq 'firefox' -and ($names['places.sqlite'] -or $names['prefs.js'])) -or
        ($App -eq 'thunderbird' -and ($folders['Mail'] -or $names['prefs.js']))) {
        Register-Claim $Dir $App
        [void]$visited.Add($Dir)
        $Kind='profile'
        $Owner=Add-Item $App profile $Dir
      }
    }
    if ($failed) { Set-LocationIncomplete $App $Kind $Owner }
    foreach ($file in $files) {
      if ($clock.Elapsed.TotalSeconds -ge $limits.MaxSeconds) { throw 'Scan limit' }
      if ($file.Extension -eq '.pst' -and ($App -eq 'outlookData' -or (In-DeepScope $file.FullName))) {
        Add-File $file (Add-Item outlookData pst $file.FullName)
      } elseif ($file.Extension -eq '.ost' -and $App -eq 'outlookData') {
        Add-File $file (Add-Item outlookData ost $file.FullName)
      } elseif ($Owner -and $Owner.path -eq $Dir -and (($App -eq 'firefox' -and $file.Name -eq 'places.sqlite') -or
        ($App -in 'chrome','brave','edge','opera' -and $file.Name -eq 'Bookmarks'))) {
        Add-File $file (Add-Item $App bookmarks $file.FullName)
      } elseif ($Owner) { Add-File $file $Owner }
      elseif ($Kind -in 'templates','signatures') { Add-File $file (Add-Item $App $Kind $Dir) }
    }
    foreach ($child in $dirs) {
      Assert-Budget
      if ($App -eq 'thunderbird' -and $child -match '\\Mail\\Local Folders$') {
        Visit-Directory $child $App localMail ($Depth+1) (Add-Item $App localMail $child)
      } elseif ($Owner -or $Kind -ne 'profile' -or $Depth -lt 1) {
        Visit-Directory $child $App $Kind ($Depth+1) $Owner
      }
    }
  }
  function Scan-Known($Path,$App,$Kind='profile') {
    try {
      $attr=Check-Path $Path
      if ($null -eq $attr) { return }
      if (!($attr -band 16)) { throw 'Directory expected' }
      Visit-Directory (ConvertTo-DataSafeScanPath $Path) $App $Kind 0
    } catch {
      Set-LocationIncomplete $App $Kind
      if ($limits.MaxEntries -le 0 -or $clock.Elapsed.TotalSeconds -ge $limits.MaxSeconds) { throw }
    }
  }
  foreach ($raw in $Context.ExcludedRoots) {
    $skip=ConvertTo-DataSafeScanPath $raw
    if (!$skip) { $inventory.partial=$true; return $inventory }
    $excluded+=$skip
  }
  foreach ($key in 'Profile','Documents','LocalAppData','RoamingAppData') {
    $root=ConvertTo-DataSafeScanPath $Context[$key]
    if ($root -and $root.Length -gt 3 -and $Context.FixedDrives -contains $root.Substring(0,3)) { $roots[$key]=$root }
    else { $inventory.partial=$true }
  }
  try {
    $local=$roots['LocalAppData']
    $roaming=$roots['RoamingAppData']
    $docs=$roots['Documents']
    Scan-Known "$docs\Outlook Files" outlookData pst
    Scan-Known "$local\Microsoft\Outlook" outlookData ost
    Scan-Known "$roaming\Microsoft\Outlook" outlookData pst
    Scan-Known "$roaming\Microsoft\Signatures" outlookData signatures
    Scan-Known "$roaming\Microsoft\Templates" outlookData templates
    Scan-Known "$local\Google\Chrome\User Data" chrome
    Scan-Known "$local\Microsoft\Edge\User Data" edge
    Scan-Known "$local\BraveSoftware\Brave-Browser\User Data" brave
    Scan-Known "$roaming\Opera Software\Opera Stable" opera
    Scan-Known "$roaming\Opera Software\Opera GX Stable" opera
    foreach ($id in 'firefox','thunderbird') {
      $base=if ($id -eq 'firefox') { "$roaming\Mozilla\Firefox" } else { "$roaming\Thunderbird" }
      Scan-Known "$base\Profiles" $id
      try {
        foreach ($mapped in (Read-Mappings $base)) {
          Assert-Budget
          $target=ConvertTo-DataSafeScanPath $mapped
          if (!(In-Scope $target)) {
            Set-Incomplete $id profile (Add-Item $id profile $null $true)
            continue
          }
          Register-Claim $target $id
          Scan-Known $target $id
        }
      } catch {
        Set-LocationIncomplete $id profile
        if ($limits.MaxEntries -le 0 -or $clock.Elapsed.TotalSeconds -ge $limits.MaxSeconds) { throw }
      }
    }
    if ($deep) {
      foreach ($key in 'Documents','Profile') { Scan-Known $roots[$key] $null search }
    }
  } catch {
    $inventory.partial=$true
    foreach ($item in $items) { $item.incomplete=$true; $item.bytes=$null }
  }
  return $inventory
}

function New-DataSafeApplicationContext {
  $context=@{Installed=@();ExcludedRoots=@();FixedDrives=@()}
  foreach ($drive in [IO.DriveInfo]::GetDrives()) {
    if ($drive.DriveType -eq 'Fixed') { $context.FixedDrives+=$drive.Name }
  }
  $folders=@{Profile='UserProfile';Documents='MyDocuments';LocalAppData='LocalApplicationData'
    RoamingAppData='ApplicationData';Desktop='DesktopDirectory';MyPictures='MyPictures'}
  foreach ($key in $folders.Keys) {
    try { $context[$key]=[Environment]::GetFolderPath($folders[$key],'DoNotVerify') }
    catch { $context[$key]=$null }
  }
  # Check only registration keys; do not resolve executable paths or commands.
  $executables=@{chrome='chrome';edge='msedge';brave='brave';firefox='firefox'
    opera='opera';thunderbird='thunderbird';outlookClassic='OUTLOOK';outlookNew='olk'}
  foreach ($id in $executables.Keys) {
    $suffix="Microsoft\Windows\CurrentVersion\App Paths\$($executables[$id]).exe"
    $paths=@("Software\$suffix","Software\WOW6432Node\$suffix")
    if ($id -eq 'outlookNew') {
      $paths+='Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Families\Microsoft.OutlookForWindows_8wekyb3d8bbwe'
    }
    foreach ($root in [Microsoft.Win32.Registry]::CurrentUser,[Microsoft.Win32.Registry]::LocalMachine) {
      foreach ($path in $paths) {
        try {
          $marker=$root.OpenSubKey($path,$false)
          if ($null -ne $marker) { $marker.Dispose(); $context.Installed+=$id; break }
        } catch { continue }
      }
      if ($context.Installed -contains $id) { break }
    }
  }
  return $context
}

function Get-DataSafeScanLocalAttributes($Path,$Context) {
  $path=ConvertTo-DataSafeScanPath $Path
  if (!$path -or $Context.FixedDrives -notcontains $path.Substring(0,3)) { throw 'Not local' }
  $cursor=$path.Substring(0,3)
  foreach ($part in @('')+$path.Substring(3).Split('\')) {
    $cursor=[IO.Path]::Combine($cursor,$part)
    try {
      if ($Context['GetAttributes']) { $attr=[int](& $Context.GetAttributes $cursor) }
      else { $attr=[int][IO.File]::GetAttributes($cursor) }
    } catch [IO.FileNotFoundException],[IO.DirectoryNotFoundException] { return }
    if ($attr -band 0x441400) { throw 'Unavailable' }
  }
  return $attr
}

function Get-DataSafeScanSelections($Jobs,$Context) {
  $selections=@{files=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    folders=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)}
  $known=@{MyDocuments='Documents';Desktop='Desktop';MyPictures='MyPictures'}
  if ($Jobs -isnot [array]) { throw 'Invalid jobs' }
  foreach ($job in $Jobs) {
    if ($job.enabled -isnot [bool] -or $job.type -isnot [string] -or $job.type -notin 'file','folder' -or
        $job.path -isnot [string] -or [string]::IsNullOrWhiteSpace($job.path)) { throw 'Invalid job' }
    if (!$job.enabled) { continue }
    $source=[Environment]::ExpandEnvironmentVariables($job.path)
    $name=$null
    if ($job -is [hashtable]) { $name=$job['windowsKnownFolder'] }
    elseif ($job.PSObject.Properties['windowsKnownFolder']) { $name=$job.windowsKnownFolder }
    if ($null -ne $name -and $name -isnot [string]) { throw 'Invalid known folder' }
    if ($name -and $known.ContainsKey($name)) {
      $redirect=$Context[$known[$name]]
      if ($redirect -and ((Get-DataSafeScanLocalAttributes $redirect $Context) -band 16)) { $source=$redirect }
    }
    $path=ConvertTo-DataSafeScanPath $source
    if (!$path) { throw 'Invalid selection' }
    [void]$selections[$job.type+'s'].Add($path)
  }
  return $selections
}

function ConvertTo-DataSafeApplicationReport {
  param($Inventory,$Jobs,[hashtable]$Context)
  $mode=if ($Inventory.mode -eq 'deep') { 'deep' } else { 'standard' }
  $report=[ordered]@{version=1;mode=$mode;partial=[bool]$Inventory.partial;apps=@()}
  try { $selected=Get-DataSafeScanSelections $Jobs $Context }
  catch { $selected=$null; $report.partial=$true }
  $groups=@{}
  foreach ($item in $Inventory.items) {
    $key=$item.app+'|'+$item.kind
    if (!$groups.ContainsKey($key)) {
      $groups[$key]=@{count=0;bytes=[long]0;covered=0;review=$false;unknown=$false}
    }
    $group=$groups[$key]
    if ($item.review) { $group.review=$true }
    if ($item.incomplete -or $null -eq $item.bytes -or $item.bytes -lt 0 -or $item.bytes -gt (9007199254740991L-$group.bytes)) {
      $report.partial=$true
      $group.bytes=$null
      if (!$item.review) { $group.unknown=$true }
    } elseif ($null -ne $group.bytes) { $group.bytes+=$item.bytes }
    if (!$item.path) { continue }
    $group.count++
    if (!$selected) { continue }
    # Keep one logical count per folder, testing its assigned files independently.
    # Sibling files arrive consecutively, so walk their ancestors just once.
    if ($item.PSObject.Properties['files'] -and $item.files) {
      $lastDir=$null
      $any=$false
      $miss=$false
      foreach ($file in $item.files) {
        $dir=[IO.Path]::GetDirectoryName($file)
        if ($dir -ne $lastDir) {
          $lastDir=$dir
          while ($dir -and !$selected.folders.Contains($dir)) { $dir=[IO.Path]::GetDirectoryName($dir) }
          $folderSelected=[bool]$dir
        }
        if ($folderSelected -or $selected.files.Contains($file)) { $any=$true }
        else { $miss=$true }
        if ($any -and $miss) { $group.review=$true; break }
      }
      if ($any) { $group.covered++ }
      continue
    }
    # Walk ancestors lexically, never stat an arbitrary saved selection.
    $cursor=$item.path
    if ($item.kind -in 'bookmarks','pst','ost') {
      if ($selected.files.Contains($cursor)) { $group.covered++; continue }
      $cursor=[IO.Path]::GetDirectoryName($cursor)
    }
    while ($cursor) {
      if ($selected.folders.Contains($cursor)) { $group.covered++; break }
      $cursor=[IO.Path]::GetDirectoryName($cursor)
    }
  }
  foreach ($id in 'chrome','edge','brave','firefox','opera','thunderbird','outlookClassic','outlookNew','outlookData') {
    $installation=if ($Inventory.apps[$id] -eq 'detected') { 'detected' } else { 'unknown' }
    $row=[ordered]@{id=$id;installation=$installation;groups=@()}
    foreach ($kind in 'bookmarks','profile','localMail','pst','ost','signatures','templates') {
      $group=$groups["$id|$kind"]
      if (!$group) { continue }
      $status=if (!$selected -or $group.unknown) { 'unknown' }
        elseif ($group.review -or ($kind -eq 'ost' -and (!$groups['outlookData|pst'] -or !$groups['outlookData|pst'].count)) -or
          ($group.covered -and $group.covered -lt $group.count)) { 'review' }
        elseif ($group.covered) { 'included' }
        else { 'excluded' }
      $row.groups+=[ordered]@{kind=$kind;count=$group.count;bytes=$group.bytes;status=$status}
    }
    $report.apps+=$row
  }
  return $report
}

function Get-DataSafeScanExclusions($Config,$FixedDrives) {
  $records=@()
  $current=$null
  if ($Config.PSObject.Properties['destination']) {
    $current=$Config.destination
    if ($current -isnot [System.Management.Automation.PSCustomObject]) { throw 'Invalid destination' }
    $records+=,$current
  }
  if ($Config.PSObject.Properties['knownDestinations']) {
    if ($Config.knownDestinations -isnot [array]) { throw 'Invalid destinations' }
    $records+=$Config.knownDestinations
  }
  foreach ($record in $records) {
    if ($record -isnot [System.Management.Automation.PSCustomObject]) { throw 'Invalid destination' }
    $fields=@{selectedPath='';driveLetter='';baseFolder='';mode='';label=''}
    foreach ($key in @($fields.Keys)) {
      if ($record.PSObject.Properties[$key]) {
        if ($record.$key -isnot [string]) { throw 'Invalid destination' }
        $fields[$key]=$record.$key.Trim()
      }
    }
    if ($fields.driveLetter -and $fields.driveLetter -notmatch '^[A-Z]:?$') { throw 'Invalid drive' }
    $selected=ConvertTo-DataSafeScanPath $fields.selectedPath
    if ($fields.selectedPath -and !$selected) { throw 'Invalid destination' }
    $letter=$fields.driveLetter.TrimEnd(':')
    if ($selected) {
      if ($letter -and $letter -ne $selected[0].ToString()) { throw 'Invalid drive' }
      $letter=$selected.Substring(0,1)
    }
    # Label-based destinations may have moved. Never inspect volume labels.
    $roots=@()
    if ($fields.mode -eq 'label' -and $fields.label) { $roots=@($FixedDrives) }
    elseif ($letter) { $roots=@($letter+':\') }
    elseif ([object]::ReferenceEquals($record,$current) -and
      (!@($record.PSObject.Properties).Count -or
        ($record.PSObject.Properties['driveLetter'] -and $record.driveLetter -eq '' -and
          !$fields.label -and $fields.mode -in '','driveLetter' -and
          $fields.baseFolder -in '','DataSafe Backup','DataSafe Backups'))) {
      # The default active destination has no drive yet. Historical records must resolve.
      continue
    }
    if (!$roots.Count) { throw 'Unresolved destination' }
    foreach ($root in $roots) {
      if ($selected -and $selected.Length -gt 3) {
        $root+$selected.Substring(3)
        if (!$record.PSObject.Properties['baseFolder']) { continue }
      }
      $path=ConvertTo-DataSafeScanPath ($root+$fields.baseFolder)
      if (!$path) { throw 'Invalid destination' }
      $path
    }
  }
}

function Read-DataSafeScanSettings($ConfigPath,$ctx) {
  $path=ConvertTo-DataSafeScanPath $ConfigPath
  $attr=Get-DataSafeScanLocalAttributes $path $ctx
  if ($null -eq $attr -or ($attr -band 16)) { throw 'Invalid settings' }
  $stream=[IO.File]::OpenRead($path)
  try {
    if ($stream.Length -gt 8388608) { throw 'Settings limit' }
    $reader=[IO.BinaryReader]::new($stream)
    $bytes=$reader.ReadBytes([int]$stream.Length)
    if ($bytes.Length -ne $stream.Length) { throw 'Settings changed' }
  } finally { $stream.Dispose() }
  return [Text.UTF8Encoding]::new($false,$true).GetString($bytes).TrimStart([char]0xfeff)
}

function Invoke-DataSafeApplicationScan($Mode,$ConfigPath,$Context) {
  $ctx=$Context.Clone()
  try {
    $json=Read-DataSafeScanSettings $ConfigPath $ctx
    if ($json -notmatch '^\s*\{') { throw 'Invalid settings' }
    $config=ConvertFrom-Json -InputObject $json -ErrorAction Stop
    if ($config.jobs -isnot [array]) { throw 'Invalid jobs' }
    $ctx.ExcludedRoots=@($ctx.ExcludedRoots)+@(Get-DataSafeScanExclusions $config $ctx.FixedDrives)
  } catch {
    # Without trusted exclusions, do not enumerate possible backup destinations.
    $ctx.FixedDrives=@()
    $ctx.ExcludedRoots=@()
    $config=@{jobs=$null}
  }
  $inventory=Get-DataSafeApplicationInventory $Mode $ctx
  $report=ConvertTo-DataSafeApplicationReport $inventory $config.jobs $ctx
  if ($null -ne $config.jobs) {
    # Revalidate all ancestors before comparing the bounded saved settings.
    try {
      if (!$json.Equals((Read-DataSafeScanSettings $ConfigPath $ctx))) { return }
    } catch { return }
  }
  return $report
}
