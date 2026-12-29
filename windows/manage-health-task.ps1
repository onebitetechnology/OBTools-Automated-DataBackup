param(
    [ValidateSet('Inspect','Install','Remove','DisplayOffsets')][string]$Action = 'Inspect',
    [string]$Executable, [string]$EpochMs,
    [string]$ConfigPath, [string]$StatusPath,
    [long]$AfterMs, [string]$LocalTime, [string]$Weekday='daily',
    [long]$VerifiedMs, [long]$AttemptMs
)
$ErrorActionPreference = 'Stop'

function Get-DisplayOffsets([string]$Batch,[TimeZoneInfo]$Zone) {
    $times = $Batch.Split(',')
    if ($times.Count -gt 128) { throw 'Too many display dates.' }
    $offsets = @{}
    foreach ($time in $times) {
        if ($time -cnotmatch '^-?(0|[1-9][0-9]{0,14})$') { throw 'Invalid display date.' }
        if (!$offsets.ContainsKey($time)) {
            $instant = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$time)
            $offsets[$time] = [int]$Zone.GetUtcOffset($instant).TotalMinutes
        }
    }
    return $offsets
}

if ($Action -eq 'DisplayOffsets') {
    $offsets = Get-DisplayOffsets $EpochMs ([TimeZoneInfo]::Local)
    '__OB_RESULT__:' + ($offsets | ConvertTo-Json -Compress)
    return
}
if (!$Executable) { throw 'Executable required for task operations.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User.Value
$name = "DataSafe-Health-$sid"
$marker = "ca.onebitetechnology.backupcompanion/health/v1/$sid"

function Get-BackupCalendar([long]$After,[long]$NowMs,$Time,$Day,$Zone) {
    $culture = [Globalization.CultureInfo]::InvariantCulture
    $span = [TimeSpan]::ParseExact($Time,'hh\:mm',$culture)
    $result = @{slotId=$null; checkedAt=$NowMs}
    # First missed time anchors reminders; only the latest due slot runs.
    foreach ($direction in 1,-1) {
        $anchor = if ($direction -eq 1) { $After } else { $NowMs }
        $date = [TimeZoneInfo]::ConvertTime([DateTimeOffset]::FromUnixTimeMilliseconds($anchor),$Zone).Date
        for ($i=0; $i -le 7; $i++) {
            $wall = $date.AddDays($i*$direction).Add($span)
            if ($Day -ne 'daily' -and $wall.DayOfWeek.ToString() -ne $Day) { continue }
            $label = $wall.ToString("yyyy-MM-dd'T'HH:mm",$culture)
            # Advance through a skipped hour, or take the earlier UTC instant
            # of a repeated hour. Keep the original local label in the journal.
            while ($Zone.IsInvalidTime($wall)) { $wall = $wall.AddMinutes(1) }
            $offset = $Zone.GetUtcOffset($wall)
            if ($Zone.IsAmbiguousTime($wall)) {
                $offset = $Zone.GetAmbiguousTimeOffsets($wall) | Sort-Object -Descending | Select-Object -First 1
            }
            $at = [DateTimeOffset]::new($wall,$offset).ToUnixTimeMilliseconds()
            if ($direction -eq 1 -and $at -gt $After) {
                $result.dueAt = $at
                $result.dueOffset = [int]$offset.TotalMinutes
                if ($at -gt $NowMs) { return $result }
                break
            }
            if ($direction -eq -1 -and $at -le $NowMs) {
                $result.slotId = $label
                return $result
            }
        }
    }
    throw 'Unable to resolve Windows backup schedule.'
}

function IsCurrentUser($value) {
    return ($value -eq $sid -or $value -eq $identity.Name)
}

function ReadHealthTask {
    $found = @(Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $name)
    if (!$found.Count) { return 'missing' }
    if ($found.Count -ne 1 -or $found[0].State -notin 'Ready','Running') { return 'blocked' }
    $xml = [xml](Export-ScheduledTask -TaskName $name -TaskPath '\')
    $task = $xml.Task
    $principal = $task.Principals.Principal
    $exec = $task.Actions.Exec
    $logon = $task.Triggers.LogonTrigger
    $timer = $task.Triggers.TimeTrigger
    $settings = $task.Settings
    # Windows may omit schema defaults when exporting a registered task.
    if ($task.RegistrationInfo.Description -cne $marker -or
        $task.Principals.ChildNodes.Count -ne 1 -or !(IsCurrentUser $principal.UserId) -or
        $principal.LogonType -ne 'InteractiveToken' -or ($principal.RunLevel -and $principal.RunLevel -ne 'LeastPrivilege') -or
        $task.Actions.ChildNodes.Count -ne 1 -or $exec.Command -ne $Executable -or
        $exec.Arguments -cne '--health-check' -or $exec.WorkingDirectory -or
        $task.Triggers.ChildNodes.Count -ne 2 -or !(IsCurrentUser $logon.UserId) -or
        $logon.StartBoundary -or $logon.EndBoundary -or $logon.Delay -or $logon.Repetition -or
        $timer.EndBoundary -or !$timer.StartBoundary -or [datetime]$timer.StartBoundary -gt (Get-Date) -or
        $timer.RandomDelay -or $timer.Repetition.Interval -ne 'PT15M' -or $timer.Repetition.Duration -or
        ($null -ne $settings.MultipleInstancesPolicy -and $settings.MultipleInstancesPolicy -cne 'IgnoreNew') -or
        ($null -ne $logon.ExecutionTimeLimit -and $logon.ExecutionTimeLimit -cne 'PT0S') -or
        ($null -ne $timer.ExecutionTimeLimit -and $timer.ExecutionTimeLimit -cne 'PT0S') -or
        $settings.RestartOnFailure -or $settings.ExecutionTimeLimit -ne 'PT0S' -or
        $settings.DisallowStartIfOnBatteries -ne 'false' -or $settings.StopIfGoingOnBatteries -ne 'false' -or
        $settings.RunOnlyIfIdle -eq 'true' -or $settings.RunOnlyIfNetworkAvailable -eq 'true') { return 'blocked' }
    foreach ($part in $settings,$logon,$timer) {
        if ($part.Enabled -and $part.Enabled -ne 'true') { return 'blocked' }
    }
    return 'verified'
}

function InstallHealthTask {
    $escaped = [Security.SecurityElement]::Escape($Executable)
    $start = (Get-Date).ToString("yyyy-MM-dd'T'HH:mm:ss", [Globalization.CultureInfo]::InvariantCulture)
    $definition = @"
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>$marker</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>$sid</UserId></LogonTrigger>
    <TimeTrigger>
      <Repetition><Interval>PT15M</Interval></Repetition>
      <StartBoundary>$start</StartBoundary><Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals><Principal id="Owner">
    <UserId>$sid</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>
  </Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <Enabled>true</Enabled><ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Owner"><Exec><Command>$escaped</Command><Arguments>--health-check</Arguments></Exec></Actions>
</Task>
"@
    Register-ScheduledTask -TaskName $name -TaskPath '\' -Xml $definition | Out-Null
}

$verified = $false
try {
    $state = ReadHealthTask
    if ($Action -eq 'Install' -and $state -eq 'missing') {
        InstallHealthTask
        $state = ReadHealthTask
    } elseif ($Action -eq 'Remove' -and $state -eq 'verified') {
        Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false
        $state = ReadHealthTask
    }
    $verified = if ($Action -eq 'Remove') { $state -eq 'missing' } else { $state -eq 'verified' }
} catch { $verified = $false }
$response = @{verified=$verified}
if ($Action -eq 'Inspect' -and $LocalTime) {
    $zone = [TimeZoneInfo]::Local
    $clock = Get-BackupCalendar $AfterMs ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) $LocalTime $Weekday $zone
    $clock.verifiedMs = $VerifiedMs
    $clock.attemptMs = $AttemptMs
    $clock.verifiedOffset = [int]$zone.GetUtcOffset([DateTimeOffset]::FromUnixTimeMilliseconds($VerifiedMs)).TotalMinutes
    $clock.attemptOffset = [int]$zone.GetUtcOffset([DateTimeOffset]::FromUnixTimeMilliseconds($AttemptMs)).TotalMinutes
    $response.calendar = $clock
}
'__OB_RESULT__:' + ($response | ConvertTo-Json -Compress)
