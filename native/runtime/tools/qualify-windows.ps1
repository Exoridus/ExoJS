#requires -Version 7.2
[CmdletBinding()]
param(
    [string]$Output = ('.workspace/runtime/windows-qualification-' + (Get-Date -Format 'yyyyMMdd-HHmmss')),
    [string]$FixedRuntime,
    [string]$RuntimeInventory,
    [string]$RuntimeArchive,
    [string]$Chromium,
    [string]$Electron,
    [string]$Cef,
    [string]$PresentMon,
    [ValidateRange(3, 20)][int]$Repetitions = 3,
    [ValidateRange(60, 20000)][int]$Samples = 600,
    [ValidateRange(0, 6000)][int]$Warmup = 180,
    [ValidateRange(1, 100000)][int]$Population = 4000,
    [switch]$SkipComparison
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64') {
    throw 'This qualification runner requires native Windows x64, PowerShell 7.2+ and an interactive desktop.'
}
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
Set-Location $root
$outputPath = [IO.Path]::GetFullPath($Output)
if (Test-Path -LiteralPath $outputPath) { throw 'Choose a fresh output directory; previous evidence is never overwritten.' }
$sourceCommit = (& git rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or (& git status --porcelain)) { throw 'Use a clean committed source worktree.' }
New-Item -ItemType Directory -Path (Join-Path $outputPath 'logs') -Force | Out-Null
$summary = [ordered]@{
    schemaVersion = 1; sourceCommit = $sourceCommit; startedUtc = [DateTime]::UtcNow.ToString('o');
    status = 'running'; nativeBuild = 'pending'; nativeContracts = 'pending'; localContentStartup = 'pending';
    disconnectedNetworkStartup = 'manual-pending'; physicalGraphics = 'pending'; visualReview = 'pending';
    inputDisplayLatency = 'not-measured'; signing = 'not-qualified'; stores = 'not-qualified';
    comparisons = @(); offlineLifecycle = @(); output = $outputPath
}
$preview = $null

function Invoke-Checked([string]$Label, [string]$Executable, [string[]]$Arguments) {
    Write-Host "[$Label] $Executable"
    & $Executable @Arguments 2>&1 | Tee-Object -FilePath (Join-Path $outputPath "logs/$Label.txt")
    if ($LASTEXITCODE -ne 0) { throw "$Label failed with exit code $LASTEXITCODE" }
}

function Start-Child([string]$Executable, [string[]]$Arguments) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $Executable
    $start.WorkingDirectory = $root
    $start.UseShellExecute = $false
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    if (-not $process.Start()) { throw "Could not start $Executable" }
    return $process
}

function Read-Events([string]$Path, [switch]$Complete) {
    if (-not (Test-Path -LiteralPath $Path)) { return @() }
    $lines = @(Get-Content -LiteralPath $Path | Where-Object { $_.Trim() -ne '' })
    $events = @()
    for ($index = 0; $index -lt $lines.Count; $index++) {
        try { $events += $lines[$index] | ConvertFrom-Json }
        catch { if ($Complete -or $index -ne $lines.Count - 1) { throw 'Malformed native JSONL evidence.' } }
    }
    return $events
}

try {
    $hardware = [ordered]@{
        schemaVersion = 1; capturedUtc = [DateTime]::UtcNow.ToString('o'); sourceCommit = $sourceCommit;
        os = @(Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber, OSArchitecture);
        cpu = @(Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors);
        memoryBytes = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory;
        gpu = @(Get-CimInstance Win32_VideoController | Select-Object Name, DriverVersion, DriverDate, VideoProcessor, CurrentHorizontalResolution, CurrentVerticalResolution, CurrentRefreshRate);
        powerScheme = (& powercfg.exe /GETACTIVESCHEME | Out-String).Trim();
        boundary = 'OS inventory only. Each rendering cell must separately prove the actual ExoJS adapter. Refresh rate requires display review.'
    }
    $hardware | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 (Join-Path $outputPath 'hardware.json')
    Invoke-Checked 'bootstrap' 'pnpm' @('bootstrap')
    Invoke-Checked 'engine-build' 'pnpm' @('build')
    Invoke-Checked 'contract-typecheck' 'pnpm' @('exec', 'tsc', '-p', 'native/runtime/typescript/tsconfig.json')
    Invoke-Checked 'tool-typecheck' 'pnpm' @('exec', 'tsc', '-p', 'native/runtime/tools/tsconfig.json')
    Invoke-Checked 'consumer-typecheck' 'pnpm' @('exec', 'tsc', '-p', 'native/runtime/consumers/tsconfig.json')
    $tests = @('native/runtime/typescript/test/desktop-runtime.test.ts') + @(Get-ChildItem -LiteralPath 'native/runtime/tools/tests' -Filter '*.test.ts' | Where-Object Name -ne 'native-service.test.ts' | ForEach-Object FullName)
    Invoke-Checked 'typescript-contracts' 'node' (@('--test') + $tests)
    foreach ($configuration in @('Debug', 'Release')) {
        $build = Join-Path $outputPath "build-$($configuration.ToLowerInvariant())"
        $cefOption = if ($configuration -eq 'Release' -and -not $SkipComparison -and -not $Cef) { 'ON' } else { 'OFF' }
        Invoke-Checked "configure-$configuration" 'cmake' @('-S', 'native/runtime', '-B', $build, '-A', 'x64', "-DEXO_RUNTIME_BUILD_CEF=$cefOption")
        Invoke-Checked "build-$configuration" 'cmake' @('--build', $build, '--config', $configuration, '--parallel', '4')
        Invoke-Checked "native-tests-$configuration" 'ctest' @('--test-dir', $build, '-C', $configuration, '--output-on-failure')
    }
    $summary.nativeBuild = 'passed'
    $summary.nativeContracts = 'passed'
    $hostDirectory = Join-Path $outputPath 'host'
    Invoke-Checked 'install-host' 'cmake' @('--install', (Join-Path $outputPath 'build-release'), '--config', 'Release', '--prefix', $hostDirectory)
    if (-not $FixedRuntime) {
        $FixedRuntime = Join-Path $outputPath 'dependencies/webview2-fixed'
        $acquire = @{ Destination = $FixedRuntime }
        if ($RuntimeArchive) { $acquire.Archive = [IO.Path]::GetFullPath($RuntimeArchive) }
        & (Join-Path $PSScriptRoot 'acquire-runtime.ps1') @acquire
        $RuntimeInventory = "$FixedRuntime.inventory.json"
        $RuntimeArchive = (Get-Content -Raw -LiteralPath $RuntimeInventory | ConvertFrom-Json).archive
    }
    if (-not $RuntimeInventory -or -not $RuntimeArchive) { throw 'An existing runtime requires its verified inventory and original pinned CAB.' }
    $consumer = Join-Path $outputPath 'consumer'
    Invoke-Checked 'build-consumer' 'node' @('native/runtime/tools/build-consumers.ts', '--out', $consumer, '--profile', 'release')
    $portable = Join-Path $outputPath 'portable'
    Invoke-Checked 'stage-portable' 'node' @('native/runtime/tools/runtime-artifacts.ts', '--host', (Join-Path $hostDirectory 'exo-runtime.exe'), '--notices', (Join-Path $hostDirectory 'notices'), '--runtime', $FixedRuntime, '--inventory', $RuntimeInventory, '--archive', $RuntimeArchive, '--manifest', (Join-Path $consumer 'application.json'), '--content', (Join-Path $consumer 'game'), '--out', $portable)
    # Staging retains vendor files. Grants are applied only to the new portable runtime.
    & icacls.exe (Join-Path $portable 'runtime') /grant '*S-1-15-2-1:(OI)(CI)(RX)' '*S-1-15-2-2:(OI)(CI)(RX)' /T /C | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Portable AppContainer runtime ACL setup failed.' }
    $hostExecutable = Join-Path $portable 'ExoRuntime.exe'
    $releaseManifest = Join-Path $portable 'application.json'
    Invoke-Checked 'runtime-doctor' $hostExecutable @('--app', $releaseManifest, '--doctor')
    $signature = Get-AuthenticodeSignature -LiteralPath $hostExecutable
    $summary.signing = [string]$signature.Status
    foreach ($run in 1..3) {
        $log = Join-Path $outputPath "logs/offline-$run.jsonl"
        $child = Start-Child $hostExecutable @('--app', $releaseManifest, '--log-file', $log)
        try {
            $deadline = [DateTime]::UtcNow.AddSeconds(45)
            do {
                Start-Sleep -Milliseconds 100
                $events = Read-Events $log
                $navigation = $events | Where-Object { $_.event -eq 'page.navigation' -and $_.success -eq $true }
                if ($child.HasExited) { throw "Local application exited before successful navigation: $($child.ExitCode)" }
            } until ($navigation -or [DateTime]::UtcNow -gt $deadline)
            if (-not $navigation) { throw 'Local application navigation timed out.' }
            Start-Sleep -Milliseconds 1000
            $child.Refresh()
            if (-not $child.CloseMainWindow()) { throw 'Native close request was not delivered.' }
            if (-not $child.WaitForExit(20000) -or $child.ExitCode -ne 0) { throw 'Local application did not shut down successfully.' }
            $events = Read-Events $log -Complete
            if (-not ($events | Where-Object { $_.event -eq 'browser.exited' })) { throw 'Browser process exit was not observed.' }
            $summary.offlineLifecycle += [ordered]@{ run = $run; status = 'passed'; log = $log; boundary = 'Local secure-origin content with no server. Network adapter was not disabled; scene correctness is reviewed separately.' }
        } finally {
            if (-not $child.HasExited) { $child.Kill($true); $child.WaitForExit(10000) | Out-Null }
            $child.Dispose()
        }
    }
    $summary.localContentStartup = 'passed'
    $deniedOptions = @(
        @{ label = 'devtools'; arguments = @('--devtools') },
        @{ label = 'gpu-diagnostics'; arguments = @('--gpu-diagnostics') },
        @{ label = 'debug-port'; arguments = @('--debug-port', '9222') },
        @{ label = 'development-url'; arguments = @('--url', 'http://127.0.0.1:5173') },
        @{ label = 'profile-override'; arguments = @('--profile', 'development') },
        @{ label = 'exit-after'; arguments = @('--exit-after-ms', '100') }
    )
    foreach ($option in $deniedOptions) {
        $child = Start-Child $hostExecutable (@('--app', $releaseManifest) + $option.arguments)
        try {
            if (-not $child.WaitForExit(10000) -or $child.ExitCode -eq 0) { throw "Release profile accepted or stalled on $($option.label)" }
        } finally {
            if (-not $child.HasExited) { $child.Kill($true); $child.WaitForExit(10000) | Out-Null }
            $child.Dispose()
        }
    }
    # Archive the exact release tree before adding local comparison launch settings.
    $archive = Join-Path $outputPath 'ExoJS-Desktop-Qualification-windows-x64.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($portable, $archive, [IO.Compression.CompressionLevel]::Optimal, $true)
    $summary.portableArchive = @{ path = $archive; bytes = (Get-Item -LiteralPath $archive).Length; sha256 = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() }
    if (-not $SkipComparison) {
        if (-not $Chromium) {
            Invoke-Checked 'chromium-control' 'pnpm' @('exec', 'playwright', 'install', 'chromium')
            $Chromium = (& node -e "import('playwright').then(p=>process.stdout.write(p.chromium.executablePath()))").Trim()
        }
        if (-not $Electron) {
            Invoke-Checked 'electron-control' 'npm' @('ci', '--prefix', 'native/runtime/comparisons/electron')
            $Electron = Join-Path $root 'native/runtime/comparisons/electron/node_modules/electron/dist/electron.exe'
        }
        if (-not $Cef) { $Cef = Join-Path $outputPath 'build-release/cef-comparison/Release/exo-cef.exe' }
        foreach ($executable in @($Chromium, $Electron, $Cef)) {
            if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw "Missing comparison executable: $executable" }
        }
        $development = Get-Content -Raw -LiteralPath $releaseManifest | ConvertFrom-Json
        $development.profile = 'development'
        $campaignId = [Guid]::NewGuid().ToString('N')
        $summary.campaignId = $campaignId
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
        $listener.Start()
        $port = $listener.LocalEndpoint.Port
        $listener.Stop()
        $ready = Join-Path $outputPath 'preview-ready.json'
        $preview = Start-Child 'node' @('native/runtime/tools/dev-preview.ts', '--content', (Join-Path $consumer 'game'), '--port', [string]$port, '--ready-file', $ready)
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        while (-not (Test-Path -LiteralPath $ready)) {
            if ($preview.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw 'Comparison fixture server did not start.' }
            Start-Sleep -Milliseconds 100
        }
        $url = (Get-Content -Raw -LiteralPath $ready | ConvertFrom-Json).url
        $configuration = [ordered]@{
            url = $url; repetitions = $Repetitions; samples = $Samples; warmup = $Warmup; population = $Population; expectedAdapter = 'RTX 5070 Ti';
            hosts = @(
                @{ name = 'exo-webview2'; type = 'webview2'; executable = $hostExecutable; manifest = '' },
                @{ name = 'cef'; type = 'cef'; executable = [IO.Path]::GetFullPath($Cef) },
                @{ name = 'chromium'; type = 'chromium'; executable = [IO.Path]::GetFullPath($Chromium) },
                @{ name = 'electron'; type = 'electron'; executable = [IO.Path]::GetFullPath($Electron); application = (Join-Path $root 'native/runtime/comparisons/electron') }
            )
        }
        $measurements = @('timing', 'visual', 'memory')
        if ($PresentMon) { $configuration.presentmon = [IO.Path]::GetFullPath($PresentMon); $measurements += 'presentation' }
        foreach ($measurement in $measurements) {
            # Each mode begins with a fresh browser profile for all four hosts.
            # Retain this identity within the mode's repetitions, and keep the
            # manifest beside the existing relative runtime/content roots.
            $development.id = "org.exojs.desktop.qualification.$campaignId.$measurement"
            $developmentManifest = Join-Path $portable "application.$measurement.json"
            $development | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 $developmentManifest
            $configuration.hosts[0].manifest = $developmentManifest
            $configPath = Join-Path $outputPath "comparison-$measurement.json"
            $configuration | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 $configPath
            $destination = Join-Path $outputPath "comparison/$measurement"
            try {
                Invoke-Checked "comparison-$measurement" 'node' @('native/runtime/tools/compare-hosts.ts', '--config', $configPath, '--output', $destination, '--measurement', $measurement)
                $summary.comparisons += @{ measurement = $measurement; status = 'captured'; output = $destination }
            } catch {
                $summary.comparisons += @{ measurement = $measurement; status = 'failed'; error = $_.Exception.Message; output = $destination }
            }
        }
        $summary.physicalGraphics = if (@($summary.comparisons | Where-Object status -eq 'failed').Count -eq 0) { 'adapter-admitted-captures-review-pending' } else { 'failed' }
    } else { $summary.physicalGraphics = 'not-run-explicitly-skipped' }
    $summary.status = if (@($summary.comparisons | Where-Object status -eq 'failed').Count -gt 0) { 'failed' } else { 'automated-work-complete-review-pending' }
} catch {
    $summary.status = 'failed'
    $summary.error = $_.Exception.Message
    throw
} finally {
    if ($preview) {
        if (-not $preview.HasExited) { $preview.Kill($true); $preview.WaitForExit(10000) | Out-Null }
        $preview.Dispose()
    }
    $summary.finishedUtc = [DateTime]::UtcNow.ToString('o')
    $summary | ConvertTo-Json -Depth 12 | Set-Content -Encoding utf8 (Join-Path $outputPath 'qualification.json')
}
if ($summary.status -eq 'failed') { throw 'One or more comparison passes failed; raw results have been retained.' }
Write-Host "Evidence: $outputPath"
Write-Host 'Automated execution does not replace visual, disconnected-network, physical display/input, signing or store review.'
