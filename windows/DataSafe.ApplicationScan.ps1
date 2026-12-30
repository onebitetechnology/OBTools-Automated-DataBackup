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
  $inventory=@{apps=$apps;items=$items;partial=$false}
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
      $item=[pscustomobject]@{app=$App;kind=$Kind;path=$Path;bytes=[long]0;incomplete=$false;review=$Review}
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
      try { $Owner.bytes+=$File.Length }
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
    if ($Depth -gt $limits.MaxDepth) { Set-Incomplete $App $Kind $Owner; return }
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
      Set-Incomplete $App $Kind $Owner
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
    if ($failed) { Set-Incomplete $App $Kind $Owner }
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
      Set-Incomplete $App $Kind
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
        Set-Incomplete $id profile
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
