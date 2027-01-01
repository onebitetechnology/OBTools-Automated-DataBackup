param([Parameter(Mandatory)][string]$RequestPath)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'DataSafe.RecoveryIndex.ps1')
. (Join-Path $PSScriptRoot 'DataSafe.RecoveryCopy.ps1')

function Invoke-GuidedRequest($Request) {
  if ($Request.action -ceq 'identify') {
    if ($Request.folder -notmatch '^[A-Za-z]:\\') { throw 'Choose a local folder.' }
    Assert-DataSafeRecoveryRelative $Request.folder.Substring(3)
    $tree=[RecoveryTree]::new($Request.folder)
    try { return @{identity=$tree.Identity} }
    finally { $tree.Dispose() }
  }
  if ($Request.action -ceq 'volume') {
    return @{volumeId=Get-DataSafeRecoveryVolume $Request.driveRoot}
  }
  if ($Request.action -ceq 'run') {
    if ($Request.allowPartial -isnot [bool]) { throw 'Confirm the selection again.' }
    return Invoke-DataSafeRecoveryPlan $Request.plan $Request.allowPartial
  }
  $index=Get-DataSafeRecoveryIndex $Request.driveRoot
  if ($Request.action -ceq 'discover') {
    $pcs=@(foreach ($pc in $index.pcs) {
      $label=if ($pc.state -eq 'ready') { (Get-DataSafeHistoryName $pc.createdUtc).Substring(12) }
      $pc | Select-Object computerId,name,state,createdUtc,issues,authorityDigest,@{Name='localLabel';Expression={$label}}
    })
    return @{volumeId=$index.volumeId;pcs=$pcs}
  }
  $matchesPc=@($index.pcs | Where-Object { $_.computerId -eq $Request.computerId -and $_.state -eq 'ready' })
  if ($matchesPc.Count -ne 1 -or $index.volumeId -cne $Request.volumeId -or $matchesPc[0].authorityDigest -cne $Request.authorityDigest) {
    throw 'Backup changed. Reconnect the drive and refresh.'
  }
  $pc=$matchesPc[0]
  if ($Request.action -ceq 'plan') {
    $selection=[pscustomobject]@{computerId=$pc.computerId;group=$Request.group;keys=$Request.keys;all=$Request.all}
    return New-DataSafeRecoveryPlan $index $selection (Get-DataSafeProperty $Request targetParent) (Get-DataSafeProperty $Request originalContext) | Select-Object plan,summary
  }
  if ($Request.action -cne 'list' -or $Request.group -cnotin 'latest','history') { throw 'Choose files again.' }
  if ((Get-DataSafeProperty $Request source) -or (Get-DataSafeProperty $Request search)) {
    if ($Request.group -eq 'history') { $pc.entries+=@(Get-DataSafeRecoveryParents $pc) }
    return Get-DataSafeRecoveryPage $index $Request
  }
  $sources=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $rows=[Collections.Generic.List[object]]::new()
  $cursor=Get-DataSafeProperty $Request cursor
  if ($cursor -and $cursor -notmatch '\A[0-9]{1,9}\z') { throw 'Refresh the list.' }
  $next=$null
  foreach ($e in $pc.entries) {
    if ($e.group -ne $Request.group -or -not $sources.Add($e.source) -or $sources.Count -le [int]$cursor) { continue }
    if ($rows.Count -eq 100) { $next=$sources.Count-1; break }
    $rows.Add(@{key=Get-DataSafeRecoverySourceKey $pc $e.group $e.source;source=$e.source;group=$e.group;kind='directory';relativePath='';available=$true;size=0;localLabel='';createdUtc='';version=$e.group})
  }
  return @{rows=$rows.ToArray();nextCursor=$next}
}
try {
  $request=ConvertFrom-DataSafeTransactionJson ([IO.File]::ReadAllText($RequestPath,[Text.UTF8Encoding]::new($false,$true)))
  $result=Invoke-GuidedRequest $request
} catch {
  $message='Cannot read the backup or destination. Check permissions, reconnect the drives and refresh.'
  if ($_.Exception -is [Management.Automation.RuntimeException] -and $_.Exception.Message -match '^(Choose |Refresh |Backup |Confirm |Drive |There are |The selection |Conflicting )') { $message=$_.Exception.Message }
  $result=@{error=$message}
}
Write-Output ('__OB_RESULT__:'+($result | ConvertTo-Json -Depth 12 -Compress))
