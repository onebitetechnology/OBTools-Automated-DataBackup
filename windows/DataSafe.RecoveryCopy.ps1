Set-StrictMode -Version Latest
# The caller loads RecoveryIndex first. Keep directory handles open without
# delete sharing. Create children relative to those handles, not by resolving
# a checked path again. Neither directory creation nor publication can replace.
if (-not ('RecoveryTree' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;
public sealed class RecoveryTree : IDisposable {
    [StructLayout(LayoutKind.Sequential)]
    struct Info {
        public uint attrs,createdLo,createdHi,accessLo,accessHi,writeLo,writeHi,volume,sizeHi,sizeLo,links,indexHi,indexLo;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Name { public ushort len, max; public IntPtr text; }
    [StructLayout(LayoutKind.Sequential)]
    struct Attributes { public int size; public IntPtr parent, name; public int flags; public IntPtr descriptor, qos; }
    [StructLayout(LayoutKind.Sequential)]
    struct Status { public IntPtr status, bytes; }
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFile(string p,uint access,int share,IntPtr sa,int mode,int flags,IntPtr template);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info info);
    [DllImport("ntdll")]
    static extern int NtSetInformationFile(SafeFileHandle h,out Status status,IntPtr data,int len,int kind);
    [DllImport("ntdll")]
    static extern int NtCreateFile(out SafeFileHandle h,uint access,ref Attributes attrs,out Status status,
        IntPtr size,int fileAttrs,int share,int disposition,int options,IntPtr ea,int eaLen);
    static Info Check(SafeFileHandle h,bool directory) {
        Info i;
        if(h.IsInvalid || !GetFileInformationByHandle(h,out i)) throw new Win32Exception();
        if((i.attrs & 0x410)!=(directory?16:0) || (!directory && i.links!=1))
            throw new System.Security.SecurityException("Unsafe link or unexpected file type.");
        return i;
    }
    // FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT and either
    // DIRECTORY_FILE or NON_DIRECTORY_FILE. FILE_CREATE fails if present.
    static SafeFileHandle Child(SafeFileHandle parent,string leaf,bool dir,bool create,bool optional=false) {
        if(leaf.Length<1 || leaf.Length>255 || leaf=="." || leaf==".." || leaf.IndexOfAny(Path.GetInvalidFileNameChars())>=0)
            throw new InvalidDataException("Unsafe name.");
        Name n=new Name();
        n.len=n.max=(ushort)(leaf.Length*2);
        n.text=Marshal.StringToHGlobalUni(leaf);
        Attributes a=new Attributes();
        a.size=Marshal.SizeOf(a); a.flags=64; a.parent=parent.DangerousGetHandle();
        a.name=Marshal.AllocHGlobal(Marshal.SizeOf(n));
        try {
            Marshal.StructureToPtr(n,a.name,false);
            Status s; SafeFileHandle h;
            uint access=dir?0x1000a0u:(create?0x13019fu:0x120089u);
            int rc=NtCreateFile(out h,access,ref a,out s,IntPtr.Zero,0,dir?3:(create?0:1),
                create?2:1,0x200020|(dir?1:(create?64:0)),IntPtr.Zero,0);
            if(optional && rc==unchecked((int)0xC0000034)) return null; // STATUS_OBJECT_NAME_NOT_FOUND
            if(rc<0) throw new IOException("Cannot open recovery item: "+rc.ToString("X"));
            try { Check(h,dir); return h; } catch { h.Dispose(); throw; }
        } finally { Marshal.FreeHGlobal(n.text); Marshal.FreeHGlobal(a.name); GC.KeepAlive(parent); }
    }
    FileSystemWatcher watch;
    public volatile bool Changed;
    public void Monitor(string metadata) {
        watch=new FileSystemWatcher(metadata);
        watch.IncludeSubdirectories=true;
        watch.Created+=delegate {Changed=true;};
        watch.Changed+=delegate {Changed=true;};
        watch.Deleted+=delegate {Changed=true;};
        watch.Renamed+=delegate {Changed=true;};
        watch.Error+=delegate {Changed=true;};
        watch.EnableRaisingEvents=true;
    }
    readonly List<SafeFileHandle> pins=new List<SafeFileHandle>();
    readonly Dictionary<string,SafeFileHandle> created=new Dictionary<string,SafeFileHandle>(StringComparer.OrdinalIgnoreCase);
    SafeFileHandle root;
    public string Identity {get;private set;}
    static string DirectoryId(SafeFileHandle h) {
        Info i=Check(h,true);
        return ":"+i.volume+"-"+i.indexHi+"-"+i.indexLo+"-"+i.createdHi+"-"+i.createdLo;
    }
    public string CreatedIdentity(string leaf) {
        return Identity+DirectoryId(created["\\"+leaf]);
    }
    void Pin(SafeFileHandle h) {
        pins.Add(h);
        Identity+=DirectoryId(h);
        root=h;
    }
    public RecoveryTree(string path) {
        try {
            Pin(CreateFile(@"\\?\"+path.Substring(0,3),0xa0,3,IntPtr.Zero,3,0x2200000,IntPtr.Zero));
            foreach(string part in path.Substring(3).Split(new char[]{'\\'},StringSplitOptions.RemoveEmptyEntries))
                Pin(Child(root,part,true,false));
        } catch { Dispose(); throw; }
    }
    public void Dispose() {
        if(watch!=null) watch.Dispose();
        for(int j=pins.Count-1;j>=0;--j) pins[j].Dispose();
    }
    // Pin only reviewed existing directories. Missing children must still
    // be absent when Make uses FILE_CREATE, even if another process races us.
    public string ReviewDirectory(string relative) {
        SafeFileHandle parent=root;
        string key="", binding="";
        if(relative.Length==0) return binding;
        foreach(string part in relative.Split('\\')) {
            key+="\\"+part;
            SafeFileHandle child;
            if(!created.TryGetValue(key,out child)) {
                child=Child(parent,part,true,false,true);
                if(child==null) return binding+":missing";
                pins.Add(child); created.Add(key,child);
            }
            binding+=DirectoryId(child);
            parent=child;
        }
        return binding;
    }
    public void Make(string relative) {
        if(relative.Length==0) return;
        SafeFileHandle parent=root;
        string key="";
        foreach(string part in relative.Split('\\')) {
            key+="\\"+part;
            SafeFileHandle child;
            if(!created.TryGetValue(key,out child)) {
                child=Child(parent,part,true,true);
                pins.Add(child); created.Add(key,child);
            }
            Check(child,true);
            parent=child;
        }
    }
    public static FileStream Read(string path) {
        int split=path.LastIndexOf('\\');
        using(var tree=new RecoveryTree(path.Substring(0,split+1))) {
            return new FileStream(Child(tree.root,path.Substring(split+1),false,false),FileAccess.Read);
        }
    }
    // Never re-resolve a drive letter for copy input. Open one component
    // at a time relative to the pinned repository. A changed directory
    // boundary is fatal, unlike an individual missing or locked file.
    FileStream OpenRelative(string relative) {
        string[] parts=relative.Split('\\');
        SafeFileHandle parent=root;
        var ancestors=new List<SafeFileHandle>();
        try {
            try {
                Check(root,true);
                for(int i=0;i<parts.Length-1;i++) {
                    parent=Child(parent,parts[i],true,false);
                    ancestors.Add(parent);
                }
            } catch { Changed=true; throw; }
            return new FileStream(Child(parent,parts[parts.Length-1],false,false),FileAccess.Read);
        } catch(System.Security.SecurityException) {
            Changed=true; throw;
        } finally {
            foreach(var h in ancestors) h.Dispose();
        }
    }
    public void Copy(RecoveryTree source,string relative,string folder,string leaf,long length,string sha256) {
        SafeFileHandle parent=folder.Length==0?root:created["\\"+folder];
        using(var input=source.OpenRelative(relative)) {
            if(input.Length!=length) throw new InvalidDataException();
            using(var temp=Child(parent,"Incomplete-"+Guid.NewGuid().ToString("N")+".partial",false,true))
            using(var output=new FileStream(temp,FileAccess.ReadWrite))
            using(var hash=SHA256.Create()) {
                input.CopyTo(output);
                output.Flush(true); output.Position=0;
                if(output.Length!=length || !String.Equals(sha256,BitConverter.ToString(hash.ComputeHash(output)).Replace("-",""),StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("Damaged file.");
                if(Changed) throw new IOException("Backup changed during recovery.");
                // FILE_RENAME_INFO: ReplaceIfExists=false, root, byte length, UTF-16.
                int offset=IntPtr.Size*2, size=offset+4+2*leaf.Length+8;
                IntPtr rename=Marshal.AllocHGlobal(size);
                try {
                    Marshal.WriteIntPtr(rename,IntPtr.Zero);
                    Marshal.WriteIntPtr(rename,IntPtr.Size,parent.DangerousGetHandle());
                    Marshal.WriteInt32(rename,offset,2*leaf.Length);
                    Marshal.Copy(leaf.ToCharArray(),0,IntPtr.Add(rename,offset+4),leaf.Length);
                    Status status;
                    int rc=NtSetInformationFile(temp,out status,rename,size,10);
                    if(rc<0) throw new IOException("Could not publish verified file: "+rc.ToString("X"));
                } finally { Marshal.FreeHGlobal(rename); GC.KeepAlive(parent); }
            }
        }
    }
}
'@
}

function Get-DataSafeRecoveryTargetVolume($Path) {
  Get-DataSafeRecoveryVolume $Path.Substring(0,3)
}
function Get-DataSafeRecoverySyncRoots {
  $env:OneDrive; $env:OneDriveConsumer; $env:OneDriveCommercial
  foreach ($key in 'HKCU:\Software\Microsoft\OneDrive\Accounts','HKCU:\Software\SyncEngines\Providers\OneDrive') {
    foreach ($item in Get-ChildItem -LiteralPath $key -ErrorAction SilentlyContinue) {
      $item.GetValue('UserFolder'); $item.GetValue('MountPoint')
    }
  }
  foreach ($item in Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager' -ErrorAction SilentlyContinue) {
    $users=$item.OpenSubKey('UserSyncRoots')
    if ($users) {
      try { foreach ($sid in $users.GetValueNames()) { $users.GetValue($sid) } } finally { $users.Dispose() }
    }
  }
}
function Get-DataSafeRecoverySourceKey($Pc,$Group,$Source) {
  Get-DataSafeAppOpaqueId ("root|"+$Pc.computerId+"|$Group|$Source")
}
# Unchanged ancestors have no operation. Offer only the children saved at
# that date; a synthesized folder is a selector, never a source of bytes.
function Get-DataSafeRecoveryParents($Pc) {
  $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($e in $Pc.entries) {
    if ($e.group -eq 'history') { $null=$seen.Add($e.source+'|'+$e.createdUtc+'|'+$e.relativePath) }
  }
  foreach ($e in $Pc.entries) {
    if ($e.group -ne 'history') { continue }
    $path=$e.relativePath
    while ($path.Contains('/')) {
      $path=$path.Substring(0,$path.LastIndexOf('/'))
      $identity=$e.source+'|'+$e.createdUtc+'|'+$path
      if (-not $seen.Add($identity)) { break }
      [pscustomobject]@{
        key=Get-DataSafeAppOpaqueId ('folder|'+$Pc.computerId+'|'+$identity)
        source=$e.source;relativePath=$path;kind='directory';version='history';group='history'
        createdUtc=$e.createdUtc;localLabel=$e.localLabel;available=$true;size=0
      }
    }
  }
}
function Resolve-DataSafeRecoverySelection($Pc,$Selection) {
  $group=$Selection.group
  if ($group -cnotin 'latest','history' -or $Selection.all -isnot [bool] -or
      ($Selection.all -and ($group -ne 'latest' -or $Selection.keys.Count)) -or
      (-not $Selection.all -and -not $Selection.keys.Count)) { throw 'Choose files again.' }
  $wanted=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  foreach ($key in $Selection.keys) { if (-not $wanted.Add($key)) { throw 'Repeated selection.' } }
  $entries=@($Pc.entries | Where-Object group -eq $group)
  $folders=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $roots=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $matched=0
  $choices=$entries
  if ($group -eq 'history') { $choices+=@(Get-DataSafeRecoveryParents $Pc) }
  foreach ($entry in $choices) {
    if ($group -eq 'latest' -and $roots.Add($entry.source) -and $wanted.Contains((Get-DataSafeRecoverySourceKey $Pc $group $entry.source))) {
      $matched++
      $null=$folders.Add($entry.source+'|')
    }
    if ($wanted.Contains($entry.key)) {
      $matched++
      if ($entry.kind -eq 'directory') {
        $null=$folders.Add($entry.source+'|'+$entry.createdUtc+'|'+$entry.relativePath)
      }
    }
  }
  if ($matched -ne $wanted.Count) { throw 'The selection changed. Refresh and choose files again.' }
  foreach ($entry in $entries) {
    $include=$Selection.all -or $wanted.Contains($entry.key) -or $folders.Contains($entry.source+'|')
    $parent=$entry.relativePath
    while (-not $include -and $parent.Contains('/')) {
      $parent=$parent.Substring(0,$parent.LastIndexOf('/'))
      $include=$folders.Contains($entry.source+'|'+$entry.createdUtc+'|'+$parent)
    }
    if ($include) { $entry }
  }
}
function Resolve-DataSafeOriginalJob($Context,$Pc,$Entries) {
  $identity=Read-DataSafeRepositoryJson $Context.identityPath
  Assert-DataSafeIdentitySchema $identity 1
  if ($identity.computerId -ne $Pc.computerId) { throw 'Choose another location on this computer.' }
  $config=Read-DataSafeRepositoryJson $Context.configPath
  $compare=[StringComparer]::OrdinalIgnoreCase
  $jobs=@($config.jobs | Where-Object { $_.id -is [string] -and $compare.Equals($_.id,$Entries[0].sourceId) })
  if ($jobs.Count -ne 1 -or $jobs[0].enabled -isnot [bool] -or !$jobs[0].enabled -or
      $jobs[0].type -isnot [string] -or $jobs[0].type -cnotin 'file','folder') {
    throw 'Choose another location. The protected source is unavailable.'
  }
  $job=$jobs[0]
  # Mirror backup-engine's local path expansion. Never accept a redirected
  # known folder or legacy Public overlay as authority for a fallback path.
  $path=Expand-DataSafePath (Get-DataSafeManifestScalar $job path)
  Assert-DataSafeManifestSourcePath $path
  $root=$path.Replace('/','\').TrimEnd('\')
  if ((Get-DataSafeProperty $job includePublicFolder) -or (Get-DataSafeProperty $job includePublicDesktop)) {
    throw 'Choose another location. Merged Public folders are unsupported.'
  }
  $known=Get-DataSafeProperty $job windowsKnownFolder
  if ($known) {
    $special=switch ($known) {
      'Desktop' { 'DesktopDirectory' }
      'MyDocuments' { 'MyDocuments' }
      'MyPictures' { 'MyPictures' }
      default { throw 'Choose another location. Unknown protected folder.' }
    }
    if (!$compare.Equals($root,[Environment]::GetFolderPath([Environment+SpecialFolder]$special))) {
      throw 'Choose another location. The protected folder was redirected.'
    }
  }
  if ($root -notmatch '\A[A-Za-z]:\\.') { throw 'Choose another location. Select a local folder or file.' }
  Assert-DataSafeRecoveryRelative $root.Substring(3)
  $parent=$root
  if ($job.type -eq 'file') {
    $parent=[IO.Path]::GetDirectoryName($root)
    Assert-DataSafeNoReparsePath $root
    if (Test-DataSafeDirectory $root) { throw 'Choose another location. The protected file changed.' }
  }
  foreach ($e in $Entries) {
    if (!$e.evidence -or !$compare.Equals($job.id,$e.sourceId) -or !$compare.Equals($job.id,$e.evidence.sourceId) -or
        !$compare.Equals($root,$e.evidence.root) -or
        ($job.type -eq 'file' -and ($e.kind -ne 'file' -or !$compare.Equals($e.relativePath,[IO.Path]::GetFileName($root))))) {
      throw 'Choose another location. Select one verified protected source.'
    }
  }
  return $parent
}

function Get-DataSafeOriginalName($Prefix,$Requested,$Paths) {
  $extension=[IO.Path]::GetExtension($Requested)
  $stem=$Requested.Substring(0,$Requested.Length-$extension.Length)
  for ($n=0;$n -le 10000;$n++) {
    $candidate=if (!$n) { $Requested } elseif ($n -eq 1) { "$stem (recovered)$extension" } else { "$stem (recovered $n)$extension" }
    if (!$Paths.Contains($candidate) -and !(Test-DataSafeDirectory ($Prefix+$candidate)) -and !(Test-DataSafeFile ($Prefix+$candidate))) {
      return $candidate
    }
  }
  throw 'Choose another location. Too many files with similar names.'
}

function New-DataSafeRecoveryPlan($Index,$Selection,[string]$TargetParent,$OriginalContext=$null) {
  $pcs=@($Index.pcs | Where-Object { $_.computerId -eq $Selection.computerId -and $_.state -eq 'ready' })
  if ($pcs.Count -ne 1) { throw 'Refresh and select a readable backup.' }
  $pc=$pcs[0]
  $entries=@(Resolve-DataSafeRecoverySelection $pc $Selection)
  if (-not $entries.Count) { throw 'There are no saved files in this selection.' }
  $original=$null -ne $OriginalContext
  if ($original) {
    if ($TargetParent -or $Selection.all) { throw 'Choose files or folders from one protected source.' }
    $TargetParent=Resolve-DataSafeOriginalJob $OriginalContext $pc $entries
  }
  $marker='\DataSafe Backups\'
  $physical=$entries[0].physicalPath
  $drive=$physical.Substring(0,$physical.IndexOf($marker,[StringComparison]::OrdinalIgnoreCase)+1)
  if ($drive.Length -gt 3) { $drive=$drive.TrimEnd('\') }
  if ($TargetParent -notmatch '^[A-Za-z]:\\' -or $TargetParent.Contains('/')) { throw 'Choose a local folder.' }
  if ($TargetParent.Length -gt 3) {
    $TargetParent=$TargetParent.TrimEnd('\')
    Assert-DataSafeRecoveryRelative $TargetParent.Substring(3)
  }
  $target=[RecoveryTree]::new($TargetParent)
  try {
    $targetId=Get-DataSafeRecoveryTargetVolume $TargetParent
    if (-not $targetId -or $targetId -eq $Index.volumeId) { throw 'Choose a folder on another local drive.' }
    $prefix=$TargetParent.TrimEnd('\')+'\'
    $syncRoots=@(Get-DataSafeRecoverySyncRoots)
    foreach ($sync in $syncRoots) {
      if ($sync -and $prefix.StartsWith(($sync.TrimEnd('\')+'\'),[StringComparison]::OrdinalIgnoreCase)) {
        throw 'Choose a local folder outside OneDrive or other synced folders.'
      }
    }
    $cap=Get-DataSafeDestinationCapabilities $TargetParent
    if (-not $cap.Supported) { throw 'Choose an NTFS, exFAT or FAT32 drive.' }
    $free=Get-DataSafeFreeBytes $TargetParent.Substring(0,3)
    if ($original) {
      $name=''
      $output=$TargetParent
      $destinations=[Collections.Generic.List[object]]::new()
      $previewChars=0
      $directories=[Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
    } else {
      $name='Recovered files'
      for ($n=2;(Test-DataSafeDirectory ($prefix+$name)) -or (Test-DataSafeFile ($prefix+$name));$n++) {
        if ($n -gt 10000) { throw 'Choose another local folder.' }
        $name="Recovered files ($n)"
      }
      $output=$prefix+$name
    }
    $identity=$target.Identity
    $items=[Collections.Generic.List[object]]::new()
    $issues=[Collections.Generic.List[string]]::new()
    $paths=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $binding=[Collections.Generic.List[string]]::new()
    $fileCount=0; $bytes=0L; $skipped=0; $partialHistory=$false
    # Keep even JSON-escaped details well inside the 8 MiB worker channel.
    $issueChars=0; $overflow=$false
    if ($Selection.group -eq 'history') {
      $partialHistory=@($entries | Where-Object { $Selection.keys -contains $_.key }).Count -lt $Selection.keys.Count
    }
    $groups=@{}
    if ($original) {
      # Reserve even implicit parents before allocating any file name. A
      # historical file may have become a directory in a later version.
      foreach ($e in $entries) {
        if (![StringComparer]::OrdinalIgnoreCase.Equals($targetId,$e.evidence.volumeId)) {
          throw 'Choose another location. The protected drive changed.'
        }
        $requested=$e.relativePath.Replace('/','\')
        Assert-DataSafeRecoveryRelative $requested
        $folder=if ($e.kind -eq 'directory') { $requested } else { [IO.Path]::GetDirectoryName($requested) }
        if (!$directories.ContainsKey($folder)) {
          $directories.Add($folder,$target.ReviewDirectory($folder))
          $binding.Add($folder+'|'+$directories[$folder])
          while ($folder -and $paths.Add($folder)) { $folder=[IO.Path]::GetDirectoryName($folder) }
        }
      }
    }
    foreach ($e in $entries) {
      if ($original) {
        $requested=$e.relativePath.Replace('/','\')
        $relative=$requested
        if ($e.kind -eq 'file') { $relative=Get-DataSafeOriginalName $prefix $requested $paths }
        foreach ($sync in $syncRoots) {
          if ($sync -and ($prefix+$relative+'\').StartsWith(($sync.TrimEnd('\')+'\'),[StringComparison]::OrdinalIgnoreCase)) {
            throw 'Choose another location outside synced folders.'
          }
        }
      } else {
        $groupId=$e.source+'|'+$e.createdUtc
        if (-not $groups.ContainsKey($groupId)) {
          $label=$e.source.Replace('/','\')
          $candidate=$label
          for ($n=2;$groups.ContainsValue($candidate);$n++) { $candidate="$label ($n)" }
          $groups.Add($groupId,$candidate)
        }
        $relative=$groups[$groupId]+'\'+$e.relativePath.Replace('/','\')
      }
      Assert-DataSafeRecoveryRelative $relative
      if (!($original -and $e.kind -eq 'directory') -and !$paths.Add($relative)) {
        throw 'Conflicting names. Choose one version at a time.'
      }
      $reason=$null
      if ($relative.Length+$output.Length -gt 32600 -or @($relative.Split('\') | Where-Object Length -gt 255).Count) {
        $reason='Path too long. Choose a shorter destination.'
      } elseif (-not $e.available) { $reason='Missing or unavailable.' }
      elseif ($e.kind -eq 'file') {
        if ($e.size -gt $cap.MaxFileBytes) { $reason='File too large for this disk. Choose NTFS or exFAT.' }
        else {
          try {
            $stream=[RecoveryTree]::Read($e.physicalPath)
            try { if ($stream.Length -ne $e.size) { $reason='File size changed.' } } finally { $stream.Dispose() }
          } catch { $reason='Locked or unreadable. Check permissions and close other apps.' }
        }
      }
      if ($e.kind -eq 'directory' -and $e.group -eq 'history') { $partialHistory=$true }
      $binding.Add($e.key+'|'+$relative+'|'+$reason)
      if ($reason) {
        $skipped++
        $issue="$relative - $reason"
        $issueChars+=$issue.Length
        if ($skipped -gt 1000 -or $issueChars -gt 524288) { $overflow=$true }
        else { $issues.Add($issue) }
        continue
      }
      if ($e.kind -eq 'file') { $fileCount++; $bytes+=$e.size }
      $items.Add(@{entry=$e;relative=$relative})
      if ($original) {
        $previewChars+=$requested.Length+$relative.Length
        if ($destinations.Count -lt 100 -and $previewChars -le 32768) {
          $destinations.Add(@{
            requested=$requested;actual=$relative
            createdUtc=Get-DataSafeProperty $e createdUtc
            localLabel=Get-DataSafeProperty $e localLabel
          })
        }
      }
    }
  } finally { $target.Dispose() }
  if ($overflow) {
    $issues.Clear()
    $issues.Add('Cannot show every skipped item. Choose a smaller selection.')
  }
  if ($bytes -gt $free) { $issues.Add('Not enough free space. Choose another drive.') }
  $canRun=-not $overflow -and ($fileCount -gt 0 -or ($items.Count -gt 0 -and -not $skipped)) -and $bytes -le $free
  if (-not $canRun -and -not $fileCount) { $issues.Add('No files available to recover.') }
  $review=Get-DataSafeAppOpaqueId (@($drive,$Index.volumeId,$pc.computerId,$pc.authorityDigest,$output,$identity,$targetId,$cap.FileSystem,($binding -join '|')) -join '|')
  $plan=[pscustomobject]@{driveRoot=$drive;selection=$Selection;targetParent=$TargetParent;review=$review}
  $summary=[pscustomobject]@{outputFolder=$output;fileCount=$fileCount;bytes=$bytes;freeBytes=$free;skipped=$skipped;issues=$issues.ToArray();partialHistory=$partialHistory;canRun=$canRun}
  if ($original) {
    $plan | Add-Member destinationMode original
    $plan | Add-Member originalContext $OriginalContext
    $summary | Add-Member destinationMode original
    $summary | Add-Member destinations $destinations.ToArray()
    $summary | Add-Member destinationsTruncated ($destinations.Count -lt $items.Count)
    return [pscustomobject]@{plan=$plan;summary=$summary;items=$items;identity=$identity;name=$name;targetId=$targetId;directories=$directories}
  }
  [pscustomobject]@{plan=$plan;summary=$summary;items=$items;identity=$identity;name=$name;targetId=$targetId}
}

function Invoke-DataSafeRecoveryPlan($Plan,[bool]$AllowPartial) {
  $index=Get-DataSafeRecoveryIndex $Plan.driveRoot
  $original=(Get-DataSafeProperty $Plan destinationMode) -ceq 'original'
  if ($original) {
    $fresh=New-DataSafeRecoveryPlan $index $Plan.selection -OriginalContext $Plan.originalContext
    if ($fresh.plan.targetParent -cne $Plan.targetParent) { throw 'Refresh and review the original location again.' }
  } else {
    $fresh=New-DataSafeRecoveryPlan $index $Plan.selection $Plan.targetParent
  }
  $summary=$fresh.summary
  if ($Plan.review -cne $fresh.plan.review -or -not $summary.canRun) { throw 'Backup or destination changed. Refresh and review again.' }
  if ($summary.skipped -and -not $AllowPartial) { throw 'Confirm that you want available files only.' }
  $tree=[RecoveryTree]::new($fresh.plan.targetParent)
  $verified=0; $failed=0; $processed=0
  $issues=[Collections.Generic.List[string]]::new()
  $issues.AddRange([string[]]$summary.issues)
  $source=$fresh.items[0].entry.physicalPath
  $base=$Plan.driveRoot.TrimEnd('\')+'\DataSafe Backups\'
  $repository=$source.Substring(0,$source.IndexOf('\',$base.Length))
  $meta=$repository+'\.datasafe'
  $inputTree=$null
  $watch=$null
  try {
    if ($tree.Identity -cne $fresh.identity -or (Get-DataSafeRecoveryTargetVolume $Plan.targetParent) -ne $fresh.targetId -or
        (Get-DataSafeRecoveryVolume $Plan.driveRoot) -ne $index.volumeId) { throw 'Drive changed. Refresh and review again.' }
    $inputTree=[RecoveryTree]::new($repository)
    $watch=[RecoveryTree]::new($meta)
    $tree.Monitor($meta)
    # Establish authority while the metadata directory is pinned and watched.
    # A completed change during the availability scan left no pending event.
    $confirmed=Get-DataSafeRecoveryIndex $Plan.driveRoot
    $expected=$index.pcs | Where-Object computerId -eq $Plan.selection.computerId
    $current=@($confirmed.pcs | Where-Object computerId -eq $Plan.selection.computerId)
    if ($tree.Changed -or $confirmed.volumeId -ne $index.volumeId -or $current.Count -ne 1 -or
        $current[0].state -ne 'ready' -or $current[0].authorityDigest -cne $expected.authorityDigest) {
      throw 'Backup changed. Refresh and review again.'
    }
    if ($original) {
      foreach ($folder in $fresh.directories.Keys) {
        if ($tree.ReviewDirectory($folder) -cne $fresh.directories[$folder]) { throw 'Refresh and review changed folders.' }
      }
      if ((Get-DataSafeFreeBytes $fresh.plan.targetParent.Substring(0,3)) -lt $summary.bytes) { throw 'Choose a drive with more free space.' }
      $outputIdentity=$tree.Identity
    } else {
      $tree.Make($fresh.name)
      $outputIdentity=$tree.CreatedIdentity($fresh.name)
    }
    try {
      foreach ($item in $fresh.items) {
        if ($tree.Changed -or (Test-DataSafeFile "$meta\operation.lock")) { throw 'Backup changed.' }
        $entry=$item.entry
        $path=if ($original) { $item.relative } else { $fresh.name+'\'+$item.relative }
        if ($entry.kind -eq 'directory') { $tree.Make($path); continue }
        $split=$path.LastIndexOf('\')
        $folder=$path.Substring(0,[Math]::Max(0,$split))
        $tree.Make($folder)
        try {
          $relative=$entry.physicalPath.Substring($repository.Length+1)
          $tree.Copy($inputTree,$relative,$folder,$path.Substring($split+1),$entry.size,$entry.sha256)
          $verified++
        } catch {
          if ($inputTree.Changed -or $tree.Changed) { throw 'Backup changed.' }
          if ($original) { throw 'Cannot safely publish the verified file.' }
          $failed++
          if ($failed -le 100) { $issues.Add("$($item.relative) - Could not copy or verify. Check the drive, permissions and free space.") }
          if ((Get-DataSafeRecoveryVolume $Plan.driveRoot) -ne $index.volumeId -or
              (Get-DataSafeRecoveryTargetVolume $Plan.targetParent) -ne $fresh.targetId) { throw 'Drive changed.' }
        }
        $processed++
        if ($processed -eq $summary.fileCount -or $processed % 20 -eq 1) {
          Write-Host ('__OB_PROGRESS__:'+(@{processed=$processed;total=$summary.fileCount;verified=$verified;failed=$failed} | ConvertTo-Json -Compress))
          if ($processed -lt $summary.fileCount -and (Get-DataSafeRecoveryVolume $Plan.driveRoot) -ne $index.volumeId) {
            throw 'Drive changed.'
          }
        }
      }
    } catch {
      $failed+=[Math]::Max(1,($summary.fileCount-$verified-$failed))
      $issues.Add('Recovery stopped. Check both drives and review again. Keep verified files; ignore Incomplete-*.partial files.')
    }
  } finally {
    if ($watch) { $watch.Dispose() }
    if ($inputTree) { $inputTree.Dispose() }
    $tree.Dispose()
  }
  $status=if ($failed -and -not $verified) {'failed'} elseif ($failed -or $summary.skipped) {'incomplete'} else {'complete'}
  [pscustomobject]@{status=$status;verified=$verified;skipped=$summary.skipped;failed=$failed;issues=$issues.ToArray();outputFolder=$summary.outputFolder;outputIdentity=$outputIdentity}
}
