#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][int]$RootProcessId,
    [Parameter(Mandatory)][string]$Output,
    [int]$IntervalMilliseconds = 1000,
    [int]$MaximumSeconds = 180
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Process-tree sampling requires Windows.' }
if ($IntervalMilliseconds -lt 250 -or $IntervalMilliseconds -gt 10000 -or $MaximumSeconds -lt 1 -or $MaximumSeconds -gt 600) { throw 'Invalid bounded sampling interval.' }
$directory = Split-Path -Parent ([IO.Path]::GetFullPath($Output))
New-Item -ItemType Directory -Force -Path $directory | Out-Null
$writer = [IO.StreamWriter]::new([IO.Path]::GetFullPath($Output), $false, [Text.UTF8Encoding]::new($false))
$clock = [Diagnostics.Stopwatch]::StartNew()
$known = @{}
$rootIdentity = $null
$finished = $false
try {
    while ($clock.Elapsed.TotalSeconds -lt $MaximumSeconds) {
        $scanStart = $clock.Elapsed.TotalMilliseconds
        $all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name,CommandLine)
        $byPid = @{}
        foreach ($process in $all) { $byPid[[int]$process.ProcessId] = $process }
        $root = $all | Where-Object ProcessId -eq $RootProcessId | Select-Object -First 1
        if ($root -and -not $rootIdentity) { $rootIdentity = $root.CreationDate.ToUniversalTime().ToString('o') }
        $selected = [Collections.Generic.HashSet[int]]::new()
        if ($root -and $root.CreationDate.ToUniversalTime().ToString('o') -eq $rootIdentity) { [void]$selected.Add($RootProcessId) }
        do {
            $added = $false
            foreach ($process in $all) {
                $identity = "$($process.ProcessId):$($process.CreationDate.ToUniversalTime().ToString('o'))"
                $parent = $byPid[[int]$process.ParentProcessId]
                $parentMatches = $selected.Contains([int]$process.ParentProcessId) -and $parent -and $process.CreationDate -ge $parent.CreationDate
                if ($parentMatches -or $known.ContainsKey($identity)) {
                    if ($selected.Add([int]$process.ProcessId)) { $added = $true }
                    $known[$identity] = $true
                }
            }
        } while ($added)
        $rows = @()
        foreach ($process in $all) {
            if (-not $selected.Contains([int]$process.ProcessId)) { continue }
            try {
                $native = [Diagnostics.Process]::GetProcessById([int]$process.ProcessId)
                $native.Refresh()
                $role = if ($process.CommandLine -match '--type=([^\s]+)') { $Matches[1] } elseif ($process.ProcessId -eq $RootProcessId) { 'native-host' } else { 'browser-or-service' }
                $rows += [ordered]@{
                    pid = [int]$process.ProcessId; parentPid = [int]$process.ParentProcessId; name = $process.Name;
                    createdUtc = $process.CreationDate.ToUniversalTime().ToString('o'); role = $role;
                    privateBytes = $native.PrivateMemorySize64; workingSetBytes = $native.WorkingSet64;
                    totalCpuMilliseconds = $native.TotalProcessorTime.TotalMilliseconds
                }
                $native.Dispose()
            } catch {
                $rows += [ordered]@{ pid = [int]$process.ProcessId; unavailable = 'Process exited or access changed during the sample.' }
            }
        }
        $unavailable = @($rows | Where-Object { $_.Contains('unavailable') }).Count
        $complete = $rootIdentity -and $unavailable -eq 0
        $record = [ordered]@{
            schemaVersion = 1; elapsedMs = $clock.Elapsed.TotalMilliseconds; scanMs = $clock.Elapsed.TotalMilliseconds - $scanStart;
            rootPid = $RootProcessId; rootCreatedUtc = $rootIdentity; processes = $rows;
            rootObserved = [bool]$rootIdentity; rootAlive = $selected.Contains($RootProcessId);
            processCoverageComplete = [bool]$complete; unavailableProcesses = $unavailable;
            totalPrivateBytes = $(if ($complete) { ($rows | Measure-Object privateBytes -Sum).Sum } else { $null });
            summedWorkingSetBytes = $(if ($complete) { ($rows | Measure-Object workingSetBytes -Sum).Sum } else { $null });
            boundary = 'Process-tree private committed memory; summed working sets can double-count shared pages. Separate instrumented pass.'
        }
        $writer.WriteLine(($record | ConvertTo-Json -Depth 8 -Compress))
        $writer.Flush()
        if (-not $selected.Contains($RootProcessId) -and $rows.Count -eq 0) { $finished = $true; break }
        Start-Sleep -Milliseconds $IntervalMilliseconds
    }
} finally { $writer.Dispose() }
if (-not $rootIdentity) { throw 'Native root process was never observed; empty memory capture is not evidence.' }
if (-not $finished) { throw 'Process-tree sampling reached its time limit before the observed tree exited.' }
