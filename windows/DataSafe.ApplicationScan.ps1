# Source-only helpers. The worker must project this private inventory before emitting anything.
$script:invalidScanSegment='[<>:"/\\|?*\x00-\x1F]|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)|^[^ .]{1,6}~[0-9]+(\.[^ .]{1,3})?$'
function ConvertTo-DataSafeScanPath([string]$Path) {
  # GetFullPath can resolve short names through filesystem probes on .NET Framework.
  # Keep this strictly lexical until scope and every ancestor have been checked.
  $p=$Path.Replace('/','\') -replace '\\{2,}','\'
  if ($p -notmatch '^[a-z]:\\') { return }
  foreach ($part in $p.Substring(3).Split('\')) {
    # No Win32 trimming, device names, parent traversal, or alternate short-name aliases.
    if ($part -match $script:invalidScanSegment) { return }
  }
  if ($p.Length -gt 3) { return $p.TrimEnd('\') }
  return $p
}

function Test-DataSafeScanWithin([string]$Path,[string]$Root) {
  return ($Root -and ($Path.Equals($Root,[StringComparison]::OrdinalIgnoreCase) -or
    $Path.StartsWith($Root.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)))
}

function Test-DataSafeOneDrivePath($Path,$Context) {
  foreach ($raw in $Context['OneDriveRoots']) {
    $root=ConvertTo-DataSafeScanPath $raw
    if ($root -and $root.Length -gt 3 -and (Test-DataSafeScanWithin $Path $root)) { return $true }
  }
  return $false
}

# Never resolve a child by absolute path after checking its ancestors. Open
# relative to a held parent with no recall or reparse processing. Require a
# matching on-disk directory ID before allowing any enumeration of the handle.
# There is deliberately no compatibility fallback on unsupported Windows builds.
function Initialize-DataSafeDiskDirectory {
  if ('DataSafeDiskDirectory' -as [type]) { return }
  Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public sealed class DataSafeDiskDirectory : IDisposable {
    [StructLayout(LayoutKind.Sequential)]
    struct ObjectAttributes {
        public int Size;
        public IntPtr Parent, Name;
        public int Flags;
        public IntPtr Security, Quality;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct IoStatus { public IntPtr Status, Bytes; }
    [StructLayout(LayoutKind.Sequential)]
    struct AttributeTag { public uint Attributes, Tag; }
    [DllImport("ntdll.dll")]
    static extern int NtOpenFile(out SafeFileHandle handle, int access, ref ObjectAttributes obj,
        out IoStatus status, int share, int options);
    [DllImport("ntdll.dll")]
    static extern int NtQueryDirectoryFileEx(SafeFileHandle handle, IntPtr evt, IntPtr apc, IntPtr context,
        out IoStatus status, [Out] byte[] data, int length, int infoClass, int flags, IntPtr filter);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int infoClass,
        out AttributeTag info, int size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int infoClass,
        [Out] byte[] info, int size);
    [DllImport("cldapi.dll"), DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern uint CfGetPlaceholderStateFromAttributeTag(uint attributes, uint tag);

    // UNICODE_STRING, including native pointer alignment.
    static IntPtr NameBuffer(string value) {
        if (String.IsNullOrEmpty(value)) return IntPtr.Zero;
        short size = checked((short)(value.Length * 2));
        int header = IntPtr.Size * 2;
        IntPtr ptr = Marshal.AllocHGlobal(header + size);
        Marshal.WriteInt16(ptr, size);
        Marshal.WriteInt16(ptr, 2, size);
        Marshal.WriteIntPtr(ptr, IntPtr.Size, IntPtr.Add(ptr, header));
        Marshal.Copy(value.ToCharArray(), 0, IntPtr.Add(ptr, header), value.Length);
        return ptr;
    }
    readonly SafeFileHandle handle;
    public readonly uint Attributes, Tag, State;
    public readonly string FileId;
    static string Identity(byte[] record, int offset) {
        if (BitConverter.ToUInt64(record, offset) == 0 && BitConverter.ToUInt64(record, offset+8) == 0)
            throw new IOException();
        return Convert.ToBase64String(record, offset, 16);
    }
    public DataSafeDiskDirectory(DataSafeDiskDirectory parent, string name) {
        var obj = new ObjectAttributes {
            Size = Marshal.SizeOf(typeof(ObjectAttributes)), Flags = 0x40, // OBJ_CASE_INSENSITIVE
            Parent = parent == null ? IntPtr.Zero : parent.handle.DangerousGetHandle(),
            Name = NameBuffer(parent == null ? @"\??\" + name : name)
        };
        try {
            IoStatus status;
            // LIST_DIRECTORY | READ_ATTRIBUTES | SYNCHRONIZE, no share-delete.
            // SYNCHRONOUS_IO_NONALERT | OPEN_REPARSE_POINT | OPEN_NO_RECALL.
            // DIRECTORY_FILE conflicts with OPEN_NO_RECALL. Verify type and
            // identity on the pinned handle instead; never read file streams.
            int code = NtOpenFile(out handle, 0x100081, ref obj, out status, 3, 0x600020);
            if (code != 0) throw new IOException("Open " + code.ToString("x"));
            AttributeTag info;
            if (!GetFileInformationByHandleEx(handle, 9, out info, 8)) throw new IOException("Info " + Marshal.GetLastWin32Error());
            if ((info.Attributes & 16) == 0) throw new IOException();
            var id = new byte[24]; // FileIdInfo: volume serial, then FILE_ID_128
            if (!GetFileInformationByHandleEx(handle, 18, id, id.Length)) throw new IOException();
            FileId = Identity(id, 8);
            Attributes = info.Attributes;
            Tag = info.Tag;
            State = CfGetPlaceholderStateFromAttributeTag(Attributes, Tag);
        } catch { Dispose(); throw; }
        finally { GC.KeepAlive(parent); Marshal.FreeHGlobal(obj.Name); }
    }
    public void Dispose() { if (handle != null) handle.Dispose(); }
    public sealed class Entry {
        public string Name;
        public string FileId;
        public uint Attributes, Tag, State;
        public long Length;
    }
    // PowerShell 5.1 cannot dispatch explicit iterator interface methods.
    public sealed class Cursor : IDisposable {
        readonly IEnumerator<Entry> iterator;
        internal Cursor(IEnumerable<Entry> entries) { iterator = entries.GetEnumerator(); }
        public Entry Current { get { return iterator.Current; } }
        public bool MoveNext() { return iterator.MoveNext(); }
        public void Dispose() { iterator.Dispose(); }
    }
    public Cursor Search(string name) { return new Cursor(Entries(name)); }
    IEnumerable<Entry> Entries(string name) {
        var buffer = new byte[4096];
        IntPtr filter = NameBuffer(name);
        try {
            // FileIdExtdDirectoryInformation; SL_RETURN_SINGLE_ENTRY |
            // SL_RETURN_ON_DISK_ENTRIES_ONLY. Restart on each new search.
            int flags = 0x0b;
            while (true) {
                IoStatus status;
                int result = NtQueryDirectoryFileEx(handle, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero,
                    out status, buffer, buffer.Length, 60, flags, filter);
                if (result == unchecked((int)0x80000006) ||
                    (filter != IntPtr.Zero && result == unchecked((int)0xc000000f))) yield break;
                if (result != 0 || status.Bytes.ToInt64() < 88) throw new IOException();
                int size = BitConverter.ToInt32(buffer, 60);
                if (size <= 0 || size % 2 != 0 || size > status.Bytes.ToInt64()-88) throw new IOException();
                string child = new System.Text.UnicodeEncoding(false, false, true).GetString(buffer, 88, size);
                flags = 0x0a;
                if (child == "." || child == "..") continue;
                if (filter != IntPtr.Zero && !String.Equals(name, child, StringComparison.OrdinalIgnoreCase))
                    throw new IOException();
                uint attr = BitConverter.ToUInt32(buffer, 56);
                uint tag = BitConverter.ToUInt32(buffer, 68);
                yield return new Entry { Name = child, Length = BitConverter.ToInt64(buffer, 40),
                    FileId = (attr & 16) != 0 ? Identity(buffer, 72) : null,
                    Attributes = attr, Tag = tag, State = CfGetPlaceholderStateFromAttributeTag(attr, tag) };
                if (filter != IntPtr.Zero) yield break;
            }
        } finally { Marshal.FreeHGlobal(filter); }
    }
}
'@
}

function Get-DataSafeApplicationInventory {
  param([ValidateSet('standard','deep')][string]$Mode,[hashtable]$Context,[scriptblock]$Pause)
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $folderProgress=$null
  $deep=$Mode -eq 'deep'
  $limits=@{MaxEntries=50000; MaxSeconds=15; MaxDepth=40}
  if ($deep) { $limits.MaxEntries=250000; $limits.MaxSeconds=90 }
  foreach ($key in @($limits.Keys)) {
    if ($Context.ContainsKey($key)) { $limits[$key]=[Math]::Min($limits[$key],[int]$Context[$key]) }
  }
  $apps=@{}
  $slice=@{entries=$limits.MaxEntries;generation=0;stopped=$false;cancelled=$false}
  $activeDir=$null
  $resumePath=$null
  $pins=[Collections.Generic.List[object]]::new()
  foreach ($id in 'chrome','edge','brave','firefox','opera','thunderbird','outlookClassic','outlookNew','outlookData') {
    $apps[$id]=if ($Context.Installed -contains $id) { 'detected' } else { 'unknown' }
  }
  $items=[Collections.Generic.List[object]]::new()
  $inventory=@{apps=$apps;items=$items;partial=$false;mode=$Mode.ToLowerInvariant()
    reasons=[Collections.Generic.HashSet[string]]::new()
    verifiedFolders=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)}
  $known=@{}
  $claims=@{}
  $disputes=@{}
  $counted=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $visited=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $pending=[Collections.Generic.Queue[object]]::new()
  $scheduled=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $openOwners=@{}
  $cloudBoundaries=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($raw in $Context['OneDriveRoots']) {
    $boundary=ConvertTo-DataSafeScanPath $raw
    if ($boundary -and $boundary.Length -gt 3) { [void]$cloudBoundaries.Add($boundary) }
  }
  $roots=@{}
  $excluded=@()
  $attrHook=$Context['GetAttributes']
  function Note-Limit($Reason) {
    $inventory.partial=$true
    [void]$inventory.reasons.Add($Reason)
  }
  function Skip-Unsafe {
    Note-Limit unsafe
    $exception=[InvalidOperationException]::new('Unsafe scan entry')
    $exception.Data['SafetySkip']=$true
    throw $exception
  }
  function Note-Failure($Exception,$Cloud) {
    while ($Exception) {
      if ($Exception.Data['SafetySkip']) { return }
      if ($Exception -is [UnauthorizedAccessException]) { Note-Limit access; return }
      $Exception=$Exception.InnerException
    }
    if ($Cloud) { Note-Limit cloudUnavailable }
  }
  function Check-Metadata($Entry,$Registered) {
    if ($null -eq $Entry.State -or $null -eq $Entry.Tag) {
      Note-Limit cloudUnavailable
      throw 'No metadata'
    }
    $attr=[long]$Entry.Attributes
    $tag=[long]$Entry.Tag
    $state=[long]$Entry.State
    if ($attr -le 0 -or ($attr -band 0x441000) -or $state -lt 0 -or $state -gt 15) {
      Note-Limit cloudUnavailable
      throw 'Unavailable'
    }
    if ($attr -band 0x400) {
      # IO_REPARSE_TAG_CLOUD and CLOUD_1 through CLOUD_F only.
      if (!$Registered -or ($tag -band 4294905855L) -ne 2415919130L) {
        Skip-Unsafe
      }
      if (!($state -band 1) -or (($state -band 2) -and !($attr -band 16))) {
        Note-Limit cloudUnavailable
        throw 'Unknown placeholder'
      }
    } elseif ($tag -or $state) { Skip-Unsafe }
    return $attr
  }
  function Open-DirectoryHandle($ParentHandle,$Segment,$Registered,$ExpectedId=$null,[switch]$Recheck) {
    if (!$Recheck) { Use-Budget }
    if ($ParentHandle -and !$ExpectedId) { Skip-Unsafe }
    if ($Context['OpenDirectory']) { $handle=& $Context.OpenDirectory $ParentHandle $Segment }
    else {
      Initialize-DataSafeDiskDirectory
      $handle=[DataSafeDiskDirectory]::new($ParentHandle,$Segment)
    }
    try {
      if ($ParentHandle -and $handle.FileId -cne $ExpectedId) { Skip-Unsafe }
      if (!((Check-Metadata $handle $Registered) -band 16)) { throw 'Not a directory' }
      if (!$Recheck -and $Pause) {
        $pins.Add(@{parent=$ParentHandle;name=$Segment;registered=$Registered;id=$handle.FileId})
      }
      return $handle
    } catch { $handle.Dispose(); throw }
  }
  function Confirm-Pins {
    # Use separate handles; never rewind a live on-disk directory cursor.
    foreach ($pin in $pins) {
      $fresh=Open-DirectoryHandle $pin.parent $pin.name $pin.registered $pin.id -Recheck
      try { if ($fresh.FileId -cne $pin.id) { Skip-Unsafe } }
      finally { $fresh.Dispose() }
    }
  }
  function On-DiskIterator($Handle,$Filter) {
    Assert-Budget
    if ($Context['OnDiskEntries']) { return & $Context.OnDiskEntries $Handle $Filter }
    return $Handle.Search($Filter)
  }
  function Visit-Registered($Path,$App,$Kind,$Depth,$Owner) {
    $chain=[Collections.Generic.List[object]]::new()
    try {
      $cursor=$Path.Substring(0,3)
      $handlePath=$cursor
      $handle=Open-DirectoryHandle $null $cursor $false
      $chain.Add($handle)
      foreach ($part in $Path.Substring(3).Split('\')) {
        $cursor=[IO.Path]::Combine($cursor,$part)
        $registered=Test-DataSafeOneDrivePath $cursor $Context
        # Exact, on-disk lookup only. Never attempt an open on a missing child.
        $lookup=On-DiskIterator $handle $part
        try {
          Use-Budget
          if (!$lookup.MoveNext()) {
            if ($Path -eq $roots['Documents'] -or !(In-Scope $handlePath)) { Note-Limit cloudUnavailable }
            return
          }
          if (!((Check-Metadata $lookup.Current $registered) -band 16)) { throw 'Not directory' }
          $expected=$lookup.Current.FileId
        } finally { $lookup.Dispose() }
        $handle=Open-DirectoryHandle $handle $part $registered $expected
        $chain.Add($handle)
        if ($registered -and (In-Scope $cursor)) { [void]$inventory.verifiedFolders.Add($cursor) }
        $handlePath=$cursor
      }
      Visit-Directory $Path $App $Kind $Depth $Owner $handle
    } catch { Assert-Budget; Note-Failure $_.Exception $true; throw }
    finally {
      foreach ($pinned in $chain) { $pinned.Dispose() }
      if ($Pause) { $pins.RemoveRange($pins.Count-$chain.Count,$chain.Count) }
    }
  }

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
    if ($Owner -and $scheduled.Contains($Owner.path)) { return }
    # A candidate directory can contain more than its primary data kind.
    if ($Kind -eq 'profile') {
      if ($App -eq 'thunderbird') { Set-Incomplete $App localMail }
      elseif ($App) { Set-Incomplete $App bookmarks }
    } elseif ($App -eq 'outlookData') {
      if ($Kind -ne 'pst') { Set-Incomplete $App pst }
      if ($Kind -ne 'ost') { Set-Incomplete $App ost }
    }
  }
  function Flush-Folders {
    if ($folderProgress -and $folderProgress.sent -ne $folderProgress.checked) {
      & $Context.Activity ('folders:' + $folderProgress.checked.ToString([Globalization.CultureInfo]::InvariantCulture))
      $folderProgress.sent=$folderProgress.checked
    }
  }
  function Get-PartialInventory {
    $snapshot=$inventory.Clone()
    $snapshot.partial=$true
    $snapshot.reasons=@($inventory.reasons)+@('limit')
    $unfinished=$openOwners.Clone()
    foreach ($queued in $pending) { $unfinished[$queued.owner.path]=$queued.owner }
    $snapshot.items=foreach ($record in $items) {
      if ($record.path -and $unfinished[$record.path] -eq $record) {
        $copy=$record.PSObject.Copy()
        $copy.incomplete=$true
        $copy.bytes=$null
        $copy
      } else { $record }
    }
    return $snapshot
  }
  function Assert-Budget {
    if ($limits.MaxEntries -le 0 -or $clock.Elapsed.TotalSeconds -ge $limits.MaxSeconds) {
      if (!$deep -or !$Pause -or $slice.stopped) { throw [TimeoutException]::new('Scan limit') }
      $slice.stopped=$true
      # Keep all traversal catch guards closed, even for a time-only pause,
      # until the entire resume validation succeeds.
      $limits.MaxEntries=0
      Flush-Folders
      $slice.cancelled=$true
      if (!(& $Pause (Get-PartialInventory))) { throw [TimeoutException]::new('Cancelled') }
      $slice.cancelled=$false
      $clock.Restart()
      # Recheck the current stack before advancing an existing enumerator,
      # probing the next path component, or opening a previously checked file.
      if ($activeDir -and !((Get-DataSafeScanLocalAttributes $activeDir $Context) -band 16)) { Skip-Unsafe }
      if ($resumePath -and $null -eq (Get-DataSafeScanLocalAttributes $resumePath $Context)) { Skip-Unsafe }
      Confirm-Pins
      $slice.generation++
      $limits.MaxEntries=$slice.entries
      if ($folderProgress) { $folderProgress.next=1000 }
      $slice.stopped=$false
    }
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
    $resumePath=[IO.Path]::GetDirectoryName($Path)
    Use-Budget
    try {
      if ($attrHook) { $attr=[int](& $attrHook $Path) }
      else { $attr=[int][IO.File]::GetAttributes($Path) }
    } catch [IO.FileNotFoundException],[IO.DirectoryNotFoundException] { return }
    # Reparse, offline, recall-on-open, recall-on-data-access.
    if ($attr -band 0x441400) { Skip-Unsafe }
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
    if (Test-DataSafeOneDrivePath $ini $Context) { Note-Limit unsafe; throw 'Private mapping' }
    if ($null -eq (Check-Path $ini)) { return }
    $resumePath=$ini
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

  # Probe only fixed names under an already checked local directory. Leave cloud
  # candidates to the pinned-handle walker. Queue paths, never live handles.
  function Queue-Browser($Dir,$App,$Depth) {
    $markers=if ($App -eq 'firefox') { 'places.sqlite','prefs.js' } else { 'Bookmarks','Preferences' }
    foreach ($name in $markers) {
      $path=[IO.Path]::Combine($Dir,$name)
      if (Is-Pruned $path) { continue }
      if (Test-DataSafeOneDrivePath $path $Context) { return $false }
      try { $attr=Read-Attributes $path }
      catch { Assert-Budget; return $false }
      if ($null -eq $attr -or ($attr -band 16)) { continue }
      Register-Claim $Dir $App
      $owner=Add-Item $App profile $Dir
      if ($name -eq $markers[0]) {
        Add-File ([IO.FileInfo]::new($path)) (Add-Item $App bookmarks $path)
      }
      [void]$scheduled.Add($Dir)
      $pending.Enqueue(@{owner=$owner;depth=$Depth;marker=$path})
      return $true
    }
    return $false
  }

  # Stream one directory at a time. Defer descent until sibling marker names establish
  # ownership, so file ordering cannot change the totals. Never open data files.
  function Visit-Directory($Dir,$App,$Kind,$Depth,$Owner=$null,$DiskHandle=$null) {
    if ($Depth -gt $limits.MaxDepth) { Note-Limit limit; Set-LocationIncomplete $App $Kind $Owner; return }
    if (!$DiskHandle -and (Test-DataSafeOneDrivePath $Dir $Context)) {
      Visit-Registered $Dir $App $Kind $Depth $Owner
      return
    }
    if (!$DiskHandle) { $activeDir=$Dir }
    $directoryGeneration=$slice.generation
    # A shallow known-profile probe must not block later deep traversal.
    $visitKey=if ($Kind -eq 'profile' -and !$Owner) { "$App|$Dir" } else { $Dir }
    if (!$visited.Add($visitKey) -or ($visitKey -ne $Dir -and $visited.Contains($Dir))) { return }
    if ($visitKey -ne $Dir -and $scheduled.Contains($Dir)) { return }
    if (!$DiskHandle -and !$Owner -and $Kind -eq 'profile' -and $App -in 'chrome','edge','brave','opera','firefox') {
      if (Queue-Browser $Dir $App $Depth) { return }
    }
    $files=[Collections.Generic.List[object]]::new()
    $dirs=[Collections.Generic.List[string]]::new()
    $directoryIds=[Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    $names=@{}
    $folders=@{}
    $discover=!$DiskHandle -and !$Owner -and !$App -and $Kind -eq 'search'
    $deferredFiles=$false
    $failed=$false
    $iterator=$null
    try {
      Assert-Budget
      if ($DiskHandle) { $iterator=On-DiskIterator $DiskHandle $null }
      else { $iterator=[IO.DirectoryInfo]::new($Dir).EnumerateFileSystemInfos().GetEnumerator() }
      while ($true) {
        # Check before every advance, including the final empty one. Avoid
        # a PowerShell function call per unrelated file on wide searches.
        if ($limits.MaxEntries -le 0 -or $clock.Elapsed.TotalSeconds -ge $limits.MaxSeconds) {
          Assert-Budget
        }
        if (!$iterator.MoveNext()) { break }
        $entry=$iterator.Current
        # Enumeration already identifies ordinary files. Only markers and
        # archives need fresh probes before we know this is a profile.
        if ($discover -and $entry -is [IO.FileInfo] -and
          $entry.Name -notmatch '^(Bookmarks|Preferences|places\.sqlite|prefs\.js)$|\.pst$' -and
          !([int]$entry.Attributes -band 0x441410) -and
          !$cloudBoundaries.Contains($entry.FullName) -and $entry.Name -notmatch $script:invalidScanSegment) {
          $limits.MaxEntries--
          $deferredFiles=$true
          continue
        }
        if ($DiskHandle) {
          if ($entry.Name -match '[\\/:]' -or !$entry.Name) { Skip-Unsafe }
          $path=[IO.Path]::Combine($Dir,$entry.Name)
          $entry=[pscustomobject]@{Name=$entry.Name;FullName=$path;Length=$entry.Length
            Extension=[IO.Path]::GetExtension($entry.Name)}
        } else { $path=$entry.FullName }
        if (Is-Pruned $path) { Use-Budget; continue }
        # Ancestors were validated on descent. Only the new segment can be unsafe.
        if ($entry.Name -match $script:invalidScanSegment) { Use-Budget; Note-Limit unsafe; $failed=$true; continue }
        try {
          if ($DiskHandle) {
            Use-Budget
            $attr=Check-Metadata $iterator.Current $true
          # A direct child of a local parent can only cross at a registered root.
          } elseif ($cloudBoundaries.Contains($path)) {
            Use-Budget
            $dirs.Add($path)
            continue
          } else { $attr=Read-Attributes $path }
          if ($null -eq $attr) { throw 'Changed' }
          if ($attr -band 16) {
            if ($DiskHandle) { $directoryIds.Add($path,$iterator.Current.FileId) }
            if (!$Owner) { $folders[$entry.Name]=$true }
            $dirs.Add($path)
          } elseif ($entry.Extension -eq '.pst' -and ($App -eq 'outlookData' -or (In-DeepScope $path))) {
            # Archives do not depend on sibling profile markers. Commit each
            # verified file before the next budget check can stop enumeration.
            Add-File $entry (Add-Item outlookData pst $path)
          } elseif ($entry.Extension -eq '.ost' -and $App -eq 'outlookData') {
            Add-File $entry (Add-Item outlookData ost $path)
          } else {
            if (!$Owner) { $names[$entry.Name]=$true }
            $files.Add($entry)
          }
        } catch {
          if ($entry.Extension -in '.pst','.ost' -and ($App -eq 'outlookData' -or (In-DeepScope $path))) {
            Set-Incomplete outlookData ($entry.Extension.Substring(1).ToLowerInvariant())
          } elseif ($App -in 'chrome','brave','edge','opera','firefox' -and $entry.Name -in 'Bookmarks','places.sqlite') {
            Set-Incomplete $App bookmarks
          }
          if ($limits.MaxEntries -le 0 -or $clock.Elapsed.TotalSeconds -ge $limits.MaxSeconds) { throw }
          Note-Failure $_.Exception $DiskHandle
          $failed=$true
        }
      }
    } catch {
      Assert-Budget
      Note-Failure $_.Exception $DiskHandle
      Set-LocationIncomplete $App $Kind $Owner
      return
    } finally {
      if ($null -ne $iterator) { $iterator.Dispose() }
    }

    # $visited deduplicates search roots and children. The only revisit
    # is a freshly discovered profile's second, owned sizing pass.
    if ($folderProgress -and !($Owner -and $Owner.path -eq $Dir -and $Kind -eq 'profile')) {
      $folderProgress.checked++
      if ($clock.ElapsedMilliseconds -ge $folderProgress.next) {
        & $Context.Activity ('folders:' + $folderProgress.checked.ToString([Globalization.CultureInfo]::InvariantCulture))
        $folderProgress.sent=$folderProgress.checked
        $folderProgress.next=$clock.ElapsedMilliseconds+1000
      }
    }
    if (!$Owner -and $Kind -in 'profile','search') {
      if (!$App) {
        if ($names['places.sqlite'] -and ($names['prefs.js'] -or $Dir -match '\\Firefox\\Profiles\\[^\\]+$')) { $App='firefox' }
        elseif ($names['prefs.js'] -and ($folders['Mail'] -or $folders['ImapMail'])) { $App='thunderbird' }
        elseif ($names['Bookmarks'] -and $names['Preferences']) {
          $App=switch -Regex ($Dir) {
            '\\Chrome\\' { 'chrome'; break }
            '\\Edge\\' {
              # Managed snapshots copy profile markers; keep searching for other data.
              if (!(Test-DataSafeScanWithin $Dir "$local\Microsoft\Edge\User Data\Snapshots")) { 'edge'; break }
            }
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
    if ($Owner -and $Owner.path -eq $Dir) { $openOwners[$Dir]=$Owner }
    foreach ($file in $files) {
      if ($clock.Elapsed.TotalSeconds -ge $limits.MaxSeconds) { Assert-Budget }
      if ($Owner -and $Owner.path -eq $Dir -and (($App -eq 'firefox' -and $file.Name -eq 'places.sqlite') -or
        ($App -in 'chrome','brave','edge','opera' -and $file.Name -eq 'Bookmarks'))) {
        Add-File $file (Add-Item $App bookmarks $file.FullName)
      } elseif ($Owner) { Add-File $file $Owner }
      elseif ($Kind -in 'templates','signatures') { Add-File $file (Add-Item $App $Kind $Dir) }
    }
    if ($Owner -and $deferredFiles) {
      # Revalidate the chain and charge a fresh, owned pass only for a
      # newly discovered profile. Already counted markers/PSTs deduplicate.
      try {
        if (!((Check-Path $Dir) -band 16)) { throw 'Changed' }
        # A different ordinary directory may now occupy the same path.
        # Require the marker combination that established deep ownership.
        if ($App -eq 'thunderbird') {
          $markers='prefs.js'
          $mailDir=if ($folders['Mail']) { 'Mail' } else { 'ImapMail' }
          if (!((Read-Attributes ([IO.Path]::Combine($Dir,$mailDir))) -band 16)) { throw 'Changed' }
        } elseif ($App -eq 'firefox') {
          $markers=if ($names['prefs.js']) { 'places.sqlite','prefs.js' } else { 'places.sqlite' }
        } else { $markers='Bookmarks','Preferences' }
        foreach ($marker in $markers) {
          $markerAttr=Read-Attributes ([IO.Path]::Combine($Dir,$marker))
          if ($null -eq $markerAttr -or ($markerAttr -band 16)) { throw 'Changed' }
        }
        [void]$visited.Remove($Dir)
        Visit-Directory $Dir $App $Kind $Depth $Owner
      } catch {
        Assert-Budget
        Note-Failure $_.Exception $false
        Set-LocationIncomplete $App $Kind $Owner
      }
      $openOwners.Remove($Dir)
      return
    }
    foreach ($child in $dirs) {
      Assert-Budget
      # A mapped profile can be nested inside another owner. Only its queued
      # sizing pass should visit the root and assign its settings files.
      if ($scheduled.Contains($child)) { continue }
      $mail=$App -eq 'thunderbird' -and $child -match '\\Mail\\Local Folders$'
      if (!$mail -and !$Owner -and $Kind -eq 'profile' -and $Depth -ge 1) { continue }
      $next=$null
      try {
        if (!$DiskHandle -and $directoryGeneration -ne $slice.generation -and !$cloudBoundaries.Contains($child)) {
          if (!((Read-Attributes $child) -band 16)) { throw 'Changed' }
        }
        if ($DiskHandle -and $Depth -lt $limits.MaxDepth) {
          $next=Open-DirectoryHandle $DiskHandle ([IO.Path]::GetFileName($child)) $true $directoryIds[$child]
          [void]$inventory.verifiedFolders.Add($child)
        }
        if ($mail) {
          # Local Folders owns its files before even the first child is read.
          $mailOwner=Add-Item $App localMail $child
          $openOwners[$child]=$mailOwner
          Visit-Directory $child $App localMail ($Depth+1) $mailOwner $next
          $openOwners.Remove($child)
        } else { Visit-Directory $child $App $Kind ($Depth+1) $Owner $next }
      } catch {
        Assert-Budget
        Note-Failure $_.Exception $DiskHandle
        Set-LocationIncomplete $App $Kind $Owner
      } finally {
        if ($next) {
          $next.Dispose()
          if ($Pause) { $pins.RemoveAt($pins.Count-1) }
        }
      }
    }
    $openOwners.Remove($Dir)
  }
  function Scan-Known($Path,$App,$Kind='profile') {
    try {
      $Path=ConvertTo-DataSafeScanPath $Path
      if (!(In-Scope $Path)) { Note-Limit unsafe; throw 'Outside scope' }
      if (Test-DataSafeOneDrivePath $Path $Context) {
        Visit-Registered $Path $App $Kind 0 $null
        return
      }
      $attr=Check-Path $Path
      if ($null -eq $attr) { return }
      if (!($attr -band 16)) { throw 'Directory expected' }
      Visit-Directory $Path $App $Kind 0
    } catch {
      Note-Failure $_.Exception $false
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
    if ($Context['Activity']) { & $Context.Activity 'mail' }
    Scan-Known "$docs\Outlook Files" outlookData pst
    Scan-Known "$local\Microsoft\Outlook" outlookData ost
    Scan-Known "$roaming\Microsoft\Outlook" outlookData pst
    Scan-Known "$roaming\Microsoft\Signatures" outlookData signatures
    Scan-Known "$roaming\Microsoft\Templates" outlookData templates
    if ($Context['Activity']) { & $Context.Activity 'browsers' }
    Scan-Known "$local\Google\Chrome\User Data" chrome
    Scan-Known "$local\Microsoft\Edge\User Data" edge
    Scan-Known "$local\BraveSoftware\Brave-Browser\User Data" brave
    Scan-Known "$roaming\Opera Software\Opera Stable" opera
    Scan-Known "$roaming\Opera Software\Opera GX Stable" opera
    foreach ($id in 'firefox','thunderbird') {
      if ($id -eq 'thunderbird' -and $Context['Activity']) { & $Context.Activity 'mail' }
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
        Note-Failure $_.Exception $false
        Set-LocationIncomplete $id profile
        if ($limits.MaxEntries -le 0 -or $clock.Elapsed.TotalSeconds -ge $limits.MaxSeconds) { throw }
      }
    }
    if ($pending.Count -and $Context['Activity']) { & $Context.Activity 'browsers' }
    while ($pending.Count) {
      $task=$pending.Peek()
      $owner=$task.owner
      try {
        # Revalidate the whole chain before resuming at the original depth.
        if (!((Check-Path $owner.path) -band 16)) { throw 'Changed' }
        $markerAttr=Read-Attributes $task.marker
        if ($null -eq $markerAttr -or ($markerAttr -band 16)) { throw 'Changed' }
        Visit-Directory $owner.path $owner.app profile $task.depth $owner
      } catch [TimeoutException] {
        throw
      } catch {
        Note-Failure $_.Exception $false
        Set-LocationIncomplete $owner.app profile
        Set-Incomplete $owner.app profile $owner
      }
      [void]$pending.Dequeue()
    }
    if ($deep) {
      if ($Context['Activity']) {
        & $Context.Activity 'folders'
        $folderProgress=@{checked=0;sent=-1;next=$clock.ElapsedMilliseconds+1000}
      }
      try {
        foreach ($key in 'Documents','Profile') { Scan-Known $roots[$key] $null search }
      } finally {
        Flush-Folders
      }
    }
  } catch {
    if ($slice.cancelled) { return }
    if ($slice.stopped) { Note-Limit unsafe }
    Note-Limit limit
    foreach ($task in $pending) { Set-Incomplete $task.owner.app profile $task.owner }
    # A nested interruption also leaves its enclosing profile unfinished.
    foreach ($owner in $openOwners.Values) {
      Set-Incomplete $owner.app $owner.kind $owner
    }
  }
  return $inventory
}

function New-DataSafeApplicationContext {
  $context=@{Installed=@();ExcludedRoots=@();FixedDrives=@();OneDriveRoots=@()}
  try {
    $accounts=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\OneDrive\Accounts',$false)
    if ($accounts) {
      try {
        foreach ($name in $accounts.GetSubKeyNames()) {
          if ($name -notmatch '^(Personal|Business[0-9]+)$') { continue }
          $account=$accounts.OpenSubKey($name,$false)
          try {
            $raw=$account.GetValue('UserFolder',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if (!$raw) { continue }
            $root=ConvertTo-DataSafeScanPath $raw
            if (!$root -or $root.Length -le 3) { throw 'Untrusted root' }
            $context.OneDriveRoots+=$root
          } finally { if ($account) { $account.Dispose() } }
        }
      } finally { $accounts.Dispose() }
    }
  } catch { $context.RegistrationUnavailable=$true }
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
  if (Test-DataSafeOneDrivePath $path $Context) { throw 'Private path' }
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

function Get-DataSafeScanSelections($Jobs,$Context,$VerifiedFolders) {
  $selections=@{files=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    folders=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    possibleFiles=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    possibleFolders=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)}
  $known=@{MyDocuments='Documents';Desktop='Desktop';MyPictures='MyPictures'}
  if ($Jobs -isnot [array]) { throw 'Invalid jobs' }
  foreach ($job in $Jobs) {
    if ($job.enabled -isnot [bool] -or $job.type -isnot [string] -or $job.type -notin 'file','folder' -or
        $job.path -isnot [string] -or [string]::IsNullOrWhiteSpace($job.path)) { throw 'Invalid job' }
    if (!$job.enabled) { continue }
    $source=ConvertTo-DataSafeScanPath ([Environment]::ExpandEnvironmentVariables($job.path))
    if (!$source) { throw 'Invalid selection' }
    $name=$null
    if ($job -is [hashtable]) { $name=$job['windowsKnownFolder'] }
    elseif ($job.PSObject.Properties['windowsKnownFolder']) { $name=$job.windowsKnownFolder }
    if ($null -ne $name -and $name -isnot [string]) { throw 'Invalid known folder' }
    if ($name -and $known.ContainsKey($name)) {
      $redirect=ConvertTo-DataSafeScanPath $Context[$known[$name]]
      if ($Context[$known[$name]] -and !$redirect) { throw 'Invalid redirect' }
      if ($redirect -and $VerifiedFolders -and $VerifiedFolders.Contains($redirect)) { $source=$redirect }
      elseif ($redirect -and (Test-DataSafeOneDrivePath $redirect $Context)) {
        # Never probe an unvisited sibling. Either it or the saved fallback may apply.
        $possible=$selections['possible'+$job.type+'s']
        [void]$possible.Add($redirect)
        [void]$possible.Add($source)
        continue
      }
      elseif ($redirect -and ((Get-DataSafeScanLocalAttributes $redirect $Context) -band 16)) { $source=$redirect }
    }
    [void]$selections[$job.type+'s'].Add($source)
  }
  return $selections
}

function ConvertTo-DataSafeApplicationReport {
  param($Inventory,$Jobs,[hashtable]$Context)
  $mode=if ($Inventory.mode -eq 'deep') { 'deep' } else { 'standard' }
  $report=[ordered]@{version=1;mode=$mode;partial=[bool]$Inventory.partial;apps=@()}
  try { $selected=Get-DataSafeScanSelections $Jobs $Context $Inventory['verifiedFolders'] }
  catch { $selected=$null; $report.partial=$true; $report.reasons=@('settings') }
  foreach ($code in 'cloudUnavailable','access','limit','unsafe') {
    if ($Inventory['reasons'] -contains $code) { $report.partial=$true; $report['reasons']+=@($code) }
  }
  $groups=@{}
  foreach ($item in $Inventory.items) {
    $key=$item.app+'|'+$item.kind
    if (!$groups.ContainsKey($key)) {
      $groups[$key]=@{count=0;bytes=[long]0;covered=0;review=$false;unknown=$false;uncertain=$false}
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
          $possibleFolder=$false
          while ($dir -and !$selected.folders.Contains($dir)) {
            if ($selected.possibleFolders.Contains($dir)) { $possibleFolder=$true }
            $dir=[IO.Path]::GetDirectoryName($dir)
          }
          $folderSelected=[bool]$dir
        }
        if ($folderSelected -or $selected.files.Contains($file)) { $any=$true }
        elseif ($possibleFolder -or $selected.possibleFiles.Contains($file)) { $group.uncertain=$true; break }
        else { $miss=$true }
        if ($any -and $miss) { $group.review=$true }
      }
      if ($any) { $group.covered++ }
      continue
    }
    # Walk ancestors lexically, never stat an arbitrary saved selection.
    $cursor=$item.path
    $possible=$false
    if ($item.kind -in 'bookmarks','pst','ost') {
      if ($selected.files.Contains($cursor)) { $group.covered++; continue }
      $possible=$selected.possibleFiles.Contains($cursor)
      $cursor=[IO.Path]::GetDirectoryName($cursor)
    }
    while ($cursor) {
      if ($selected.folders.Contains($cursor)) { $group.covered++; break }
      if ($selected.possibleFolders.Contains($cursor)) { $possible=$true }
      $cursor=[IO.Path]::GetDirectoryName($cursor)
    }
    if (!$cursor -and $possible) { $group.uncertain=$true }
  }
  foreach ($id in 'chrome','edge','brave','firefox','opera','thunderbird','outlookClassic','outlookNew','outlookData') {
    $installation=if ($Inventory.apps[$id] -eq 'detected') { 'detected' } else { 'unknown' }
    $row=[ordered]@{id=$id;installation=$installation;groups=@()}
    foreach ($kind in 'bookmarks','profile','localMail','pst','ost','signatures','templates') {
      $group=$groups["$id|$kind"]
      if (!$group) { continue }
      if ($group.uncertain) {
        $report.partial=$true
        if ($report['reasons'] -notcontains 'settings') { $report['reasons']+=@('settings') }
        $group.unknown=$true
      }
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
    if ($ctx['RegistrationUnavailable']) { throw 'Untrusted roots' }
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
  $pauseHandler=$null
  if ($Mode -eq 'deep' -and $ctx['Pause'] -and $null -ne $config.jobs) {
    $pauseHandler={
      param($interimInventory)
      if (!$json.Equals((Read-DataSafeScanSettings $ConfigPath $ctx))) { return $false }
      $interimReport=ConvertTo-DataSafeApplicationReport $interimInventory $config.jobs $ctx
      if (!(& $ctx.Pause $interimReport)) { return $false }
      return $json.Equals((Read-DataSafeScanSettings $ConfigPath $ctx))
    }
  }
  $inventory=Get-DataSafeApplicationInventory $Mode $ctx $pauseHandler
  if ($null -eq $inventory) { return }
  if ($ctx['RegistrationUnavailable']) { [void]$inventory.reasons.Add('cloudUnavailable') }
  if ($ctx['Activity']) { & $ctx.Activity 'selections' }
  $report=ConvertTo-DataSafeApplicationReport $inventory $config.jobs $ctx
  if ($null -ne $config.jobs) {
    # Revalidate all ancestors before comparing the bounded saved settings.
    try {
      if (!$json.Equals((Read-DataSafeScanSettings $ConfigPath $ctx))) { return }
    } catch { return }
  }
  return $report
}
