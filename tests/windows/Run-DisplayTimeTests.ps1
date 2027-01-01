$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '../../windows/manage-health-task.ps1'
$winter = [DateTimeOffset]::Parse('2026-12-28T15:18:16.797Z').ToUnixTimeMilliseconds()
$summer = [DateTimeOffset]::Parse('2026-07-01T15:00:00Z').ToUnixTimeMilliseconds()
$transition = [DateTimeOffset]::Parse('2020-03-08T07:00:00Z').ToUnixTimeMilliseconds()
$count = 0
function Check($actual,$expected) {
    if ($actual -ne $expected) { throw "Expected $expected, got $actual" }
    $script:count++
}
$batch = "$winter,$summer,$winter"
$line = & $scriptPath -Action DisplayOffsets -EpochMs $batch
Check ($line.StartsWith('__OB_RESULT__:')) $true
$output = $line.Substring('__OB_RESULT__:'.Length) | ConvertFrom-Json
foreach ($ms in $winter,$summer) {
    Check $output."$ms" ([TimeZoneInfo]::Local.GetUtcOffset([DateTimeOffset]::FromUnixTimeMilliseconds($ms)).TotalMinutes)
}
. $scriptPath -Action DisplayOffsets -EpochMs $batch | Out-Null
$east = [TimeZoneInfo]::FindSystemTimeZoneById('Eastern Standard Time')
$data = Get-DisplayOffsets "$batch,$($transition-1),$transition" $east
Check $data.Count 4
Check $data["$winter"] -300
Check $data["$summer"] -240
Check $data["$($transition-1)"] -300
Check $data["$transition"] -240
Check (Get-DisplayOffsets $batch ([TimeZoneInfo]::FindSystemTimeZoneById('India Standard Time')))["$winter"] 330
foreach ($bad in 'a','2.5','1,,2','253402300800000',((1..129) -join ',')) {
    $rejected = $false
    try { Get-DisplayOffsets $bad $east | Out-Null } catch { $rejected = $true }
    Check $rejected $true
}
"PASS: $count display time assertions"
