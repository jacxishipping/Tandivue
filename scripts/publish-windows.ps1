param(
    [string]$OutputDirectory = 'dist/tandivue-windows-x64',
    [string]$NodeLicensePath,
    [string]$Version = '0.1.0',
    [switch]$Zip
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'node-runtime.ps1')
$nodeBinary = (Get-Command node -CommandType Application -ErrorAction Stop).Source
$nodeVersion = (& $nodeBinary --version | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Unable to run the installed Node.js runtime.' }
Assert-NodeRuntimeVersion -Version $nodeVersion
if ([string]::IsNullOrWhiteSpace($NodeLicensePath)) {
    $nodeDir = Split-Path -Parent $nodeBinary
    foreach ($candidate in @('LICENSE', 'LICENSE.txt', 'license')) {
        $probe = Join-Path $nodeDir $candidate
        if (Test-Path -LiteralPath $probe -PathType Leaf) { $NodeLicensePath = $probe; break }
    }
}
if ([string]::IsNullOrWhiteSpace($NodeLicensePath) -or -not (Test-Path -LiteralPath $NodeLicensePath -PathType Leaf)) {
    $version = (& $nodeBinary --version | Out-String).Trim().TrimStart('v')
    $tempLicense = Join-Path $env:TEMP "tandivue-node-license-$version.txt"
    foreach ($tag in @("v$version", "v$($version.Split('.')[0]).x", 'main')) {
        $url = "https://raw.githubusercontent.com/nodejs/node/$tag/LICENSE"
        try {
            Invoke-WebRequest -Uri $url -OutFile $tempLicense -UseBasicParsing
            if ((Get-Item -LiteralPath $tempLicense).Length -gt 0) { $NodeLicensePath = $tempLicense; break }
        } catch { }
    }
}
if ([string]::IsNullOrWhiteSpace($NodeLicensePath) -or -not (Test-Path -LiteralPath $NodeLicensePath -PathType Leaf)) {
    throw 'Node LICENSE missing. Supply its matching license with -NodeLicensePath before distributing the bundled runtime.'
}
$nodeLicense = (Resolve-Path -LiteralPath $NodeLicensePath).Path
$dotnetBinary = Join-Path $repo '.dotnet/dotnet.exe'
if (Test-Path -LiteralPath $dotnetBinary) {
    $env:DOTNET_ROOT = Split-Path -Parent $dotnetBinary
} else {
    $dotnetBinary = (Get-Command dotnet -CommandType Application -ErrorAction Stop).Source
}
$destination = [IO.Path]::GetFullPath((Join-Path $repo $OutputDirectory))
if (-not $destination.StartsWith($repo + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Publish output must stay inside the repository.'
}
function Invoke-Checked([scriptblock]$Operation) {
    & $Operation
    if ($LASTEXITCODE -ne 0) { throw "Build command failed with exit code $LASTEXITCODE" }
}
$tempLicense = $null
if ($nodeLicense.StartsWith($destination + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    $tempLicense = Join-Path ([IO.Path]::GetTempPath()) ('tandivue-node-license-' + [guid]::NewGuid().ToString('N') + '.txt')
    Copy-Item -LiteralPath $nodeLicense -Destination $tempLicense -Force
    $nodeLicense = $tempLicense
}
Push-Location $repo
try {
    if (Test-Path -LiteralPath $destination) {
        Remove-Item -LiteralPath $destination -Recurse -Force
    }
    Invoke-Checked { & $dotnetBinary publish windows/ScreenShare.Host.csproj -c Release -p:Platform=x64 -p:Version=$Version -r win-x64 --self-contained true -o $destination }
    if (-not (Test-Path -LiteralPath (Join-Path $destination 'Tandivue.Host.pri') -PathType Leaf)) { throw 'Published WinUI resource index is missing.' }
    Copy-Item -LiteralPath (Join-Path $repo 'package.json') -Destination $destination -Force
    Copy-Item -LiteralPath (Join-Path $repo 'package-lock.json') -Destination $destination -Force
    $bridgeDest = Join-Path $destination 'bridge'
    New-Item -ItemType Directory -Path $bridgeDest -Force | Out-Null
    foreach ($file in @('server.mjs', 'host-agent.mjs', 'agent-wire.mjs', 'pairing.mjs', 'origin.mjs', 'policy.mjs')) {
        Copy-Item -LiteralPath (Join-Path $repo "bridge/$file") -Destination $bridgeDest -Force
    }
    Copy-Item -LiteralPath (Join-Path $repo 'README.md') -Destination $destination -Force
    Invoke-Checked { npm ci --prefix $destination --omit=dev }
    Copy-Item -LiteralPath $nodeBinary -Destination (Join-Path $destination 'node.exe') -Force
    Copy-Item -LiteralPath $nodeLicense -Destination (Join-Path $destination 'NODE-LICENSE.txt') -Force
    Write-Host "Portable build prepared: $destination"
    if ($Zip) {
        $archivePath = Join-Path (Split-Path -Parent $destination) "Tandivue-$Version-windows-x64.zip"
        $checksumPath = "$archivePath.sha256"
        if (Test-Path -LiteralPath $archivePath) { Remove-Item -LiteralPath $archivePath -Force }
        Compress-Archive -Path (Join-Path $destination '*') -DestinationPath $archivePath -CompressionLevel Optimal
        $hash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash  $(Split-Path -Leaf $archivePath)" | Set-Content -LiteralPath $checksumPath -Encoding ascii
        Write-Host "Release archive created: $archivePath"
        Write-Host "SHA256: $hash"
    }
    Write-Host 'Run Tandivue.Host.exe. First-run engine setup still requires network access and Windows build prerequisites.'
} finally {
    Pop-Location
    if ($tempLicense -and (Test-Path -LiteralPath $tempLicense)) {
        Remove-Item -LiteralPath $tempLicense -Force
    }
}
