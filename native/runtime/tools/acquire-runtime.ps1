#requires -Version 7.2
[CmdletBinding()]
param(
    [string]$Destination = '.workspace/runtime/dependencies/webview2-fixed',
    [string]$Archive,
    [string]$LockFile = (Join-Path $PSScriptRoot '../dependencies.lock.json')
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Fixed-runtime extraction and ACL preparation run on Windows.' }
$lock = Get-Content -Raw -LiteralPath $LockFile | ConvertFrom-Json
if ($lock.formatVersion -ne 1) { throw 'Unsupported native dependency lock.' }
$runtime = $lock.webview2Fixed
$destinationPath = [IO.Path]::GetFullPath($Destination)
if (Test-Path -LiteralPath $destinationPath) { throw 'Destination already exists; choose a fresh directory to preserve verified artifacts.' }
$parent = Split-Path -Parent $destinationPath
New-Item -ItemType Directory -Force -Path $parent | Out-Null
if (-not $Archive) {
    $Archive = Join-Path $parent "webview2-$($runtime.version)-x64.cab"
    if (-not (Test-Path -LiteralPath $Archive)) {
        Invoke-WebRequest -Uri $runtime.url -OutFile $Archive
    }
}
$archivePath = [IO.Path]::GetFullPath($Archive)
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archivePath).Hash.ToLowerInvariant() -ne $runtime.sha256) { throw 'Fixed runtime archive SHA-256 mismatch.' }
if ((Get-Item -LiteralPath $archivePath).Length -ne $runtime.archiveBytes) { throw 'Fixed runtime archive size mismatch.' }
$temporary = Join-Path $parent ('extract-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temporary | Out-Null
try {
    & "$env:SystemRoot/System32/expand.exe" $archivePath '-F:*' $temporary | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "CAB extraction failed: $LASTEXITCODE" }
    $extracted = Join-Path $temporary $runtime.archiveRoot
    if (-not (Test-Path -LiteralPath (Join-Path $extracted 'msedgewebview2.exe'))) { throw 'The verified archive has an unexpected layout.' }
    $files = [Collections.Generic.List[object]]::new()
    foreach ($entry in Get-ChildItem -LiteralPath $extracted -Recurse -Force) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Runtime archive contains a link or reparse point.' }
        if (-not $entry.PSIsContainer) {
            $relative = [IO.Path]::GetRelativePath($extracted, $entry.FullName).Replace('\', '/')
            if ($relative.Contains("`t") -or $relative.Contains("`n") -or $relative.StartsWith('../')) { throw 'Invalid inventory filename.' }
            $files.Add([ordered]@{ path = $relative; bytes = [long]$entry.Length; sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $entry.FullName).Hash.ToLowerInvariant() })
        }
    }
    $paths = [string[]]@($files | ForEach-Object { $_.path })
    [Array]::Sort($paths, [StringComparer]::Ordinal)
    $byPath = @{}
    foreach ($file in $files) { $byPath[$file.path] = $file }
    $inventory = @($paths | ForEach-Object { $byPath[$_] })
    $text = [Text.StringBuilder]::new()
    [long]$total = 0
    foreach ($file in $inventory) {
        $total += $file.bytes
        [void]$text.Append($file.path).Append("`t").Append($file.bytes.ToString([Globalization.CultureInfo]::InvariantCulture)).Append("`t").Append($file.sha256).Append("`n")
    }
    $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($text.ToString()))).ToLowerInvariant()
    if ($hash -ne $runtime.extractedTreeSha256 -or $total -ne $runtime.extractedFileBytes -or $inventory.Count -ne $runtime.extractedFileCount) {
        throw 'Extracted runtime tree differs from the fully inspected pinned distribution.'
    }
    Move-Item -LiteralPath $extracted -Destination $destinationPath
    # Microsoft requires read/execute grants for Fixed Runtime AppContainers on
    # Windows 10. Only the newly extracted runtime tree receives these grants.
    & icacls.exe $destinationPath /grant '*S-1-15-2-1:(OI)(CI)(RX)' '*S-1-15-2-2:(OI)(CI)(RX)' /T /C | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Fixed-runtime AppContainer ACL preparation failed.' }
    $receipt = [ordered]@{
        schemaVersion = 1; runtimeVersion = $runtime.version; architecture = 'x64'; archive = $archivePath;
        archiveSha256 = $runtime.sha256; treeSha256 = $hash; root = $destinationPath;
        bytes = $total; files = $inventory; executionQualification = 'not-run'
    }
    $receipt | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 -LiteralPath "$destinationPath.inventory.json"
    Write-Output "Verified Fixed Runtime $($runtime.version): $($inventory.Count) files, $total bytes."
    Write-Output "Runtime: $destinationPath"
    Write-Output "Inventory: $destinationPath.inventory.json"
} finally {
    # This directory was created exclusively by this invocation.
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Recurse -Force }
}
