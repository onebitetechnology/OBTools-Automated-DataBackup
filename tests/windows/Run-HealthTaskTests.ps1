$ErrorActionPreference='Stop'
$manager=Join-Path $PSScriptRoot '..\..\windows\manage-health-task.ps1'
$exe='C:\Test & Test\DataSafe.exe'
$fixture=@{task=$null;writes=0}
function Get-ScheduledTask { param($TaskPath)
    if ($TaskPath -ne '\') { throw 'wrong folder' }
    if ($fixture.task) { $fixture.task }
}
function Register-ScheduledTask { param($TaskName,$TaskPath,$Xml,[switch]$Force)
    $fixture.writes++
    if ($Force -or $fixture.task -or $TaskPath -ne '\') { throw 'overwrite' }
    $fixture.task=[pscustomobject]@{ TaskName=$TaskName; State='Ready'; Xml=$Xml }
}
function Export-ScheduledTask { param($TaskName,$TaskPath)
    if ($TaskName -eq $fixture.task.TaskName -and $TaskPath -eq '\') { $fixture.task.Xml }
}
function Unregister-ScheduledTask { param($TaskName,$TaskPath,$Confirm)
    $fixture.writes++
    if ($TaskName -eq $fixture.task.TaskName -and $TaskPath -eq '\') { $fixture.task=$null }
}
function Check($action,$expected) {
    $raw=& $manager -Action $action -Executable $exe
    $result=($raw -replace '^__OB_RESULT__:','') | ConvertFrom-Json
    if ($result.verified -ne $expected) { throw "$action expected $expected got $raw" }
}
Check Inspect $false
Check Install $true
Check Inspect $true
Check Install $true
$good=$fixture.task.Xml
function CheckClock($zone,$after,$now,$time,$expected,$slot,$weekday='daily') {
    $clock=Get-BackupCalendar $after $now $time $weekday ([TimeZoneInfo]::FindSystemTimeZoneById($zone))
    if ($clock.dueAt -ne $expected -or $clock.slotId -cne $slot) { throw "Wrong calendar: $($clock | ConvertTo-Json)" }
}
. $manager -Action Inspect -Executable $exe | Out-Null
CheckClock 'Canada Central Standard Time' 1797606697000 1797607350000 '09:20' 1797607200000 '2026-12-18T09:20'
CheckClock 'Eastern Standard Time' 1772902800000 1772953200000 '02:30' 1772953200000 '2026-03-08T02:30'
CheckClock 'Eastern Standard Time' 1793462400000 1793515500000 '01:30' 1793511000000 '2026-11-01T01:30' 'Sunday'
$x=([xml]$good).Task
if ($x.Actions.Exec.Command -ne $exe -or $x.Actions.Exec.Arguments -ne '--health-check' -or
    $x.Principals.Principal.LogonType -ne 'InteractiveToken' -or $x.Principals.Principal.RunLevel -ne 'LeastPrivilege' -or
    $x.Triggers.TimeTrigger.Repetition.Interval -ne 'PT15M' -or !$x.Triggers.LogonTrigger) { throw 'incorrect registration' }
$fixture.task.State='Disabled'
Check Inspect $false
$fixture.task.State='Ready'
$fixture.task.Xml=$good.Replace('<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>', '')
Check Inspect $true
function SetTriggerLimit($trigger) {
    $limit=$trigger.OwnerDocument.CreateElement('ExecutionTimeLimit',$trigger.NamespaceURI)
    $limit.InnerText='PT10M'
    [void]$trigger.InsertAfter($limit,$trigger.SelectSingleNode("*[local-name()='Enabled']"))
}
foreach ($mutation in @(
    { $x.Settings.MultipleInstancesPolicy='StopExisting' },
    { $x.Settings.MultipleInstancesPolicy='Parallel' },
    { $x.Settings.MultipleInstancesPolicy='Queue' },
    { SetTriggerLimit $x.Triggers.LogonTrigger },
    { SetTriggerLimit $x.Triggers.TimeTrigger },
    { $x.Actions.Exec.Command='C:\other.exe' }, { $x.Actions.Exec.Arguments='--other' },
    { $x.Principals.Principal.UserId='S-1-5-18' }, { $x.Principals.Principal.RunLevel='HighestAvailable' },
    { $x.RegistrationInfo.Description='foreign' }, { $x.Triggers.LogonTrigger.UserId='S-1-5-18' },
    { $x.Triggers.TimeTrigger.Repetition.Interval='PT1M' }, { $x.Triggers.TimeTrigger.Enabled='false' },
    { $x.Settings.Enabled='false' }, { $x.Triggers.TimeTrigger.StartBoundary='2099-01-01T00:00:00' }
)) {
    $x=([xml]$good).Task
    & $mutation
    $fixture.task.Xml=$x.OuterXml
    Check Inspect $false
    Check Install $false
    Check Remove $false
    if ($fixture.writes -ne 1) { throw 'conflicting task changed' }
}
$fixture.task.Xml=$good
Check Remove $true
Check Remove $true
if ($fixture.task -or $fixture.writes -ne 2) { throw 'unexpected changes' }
'Mocked health task tests passed'
