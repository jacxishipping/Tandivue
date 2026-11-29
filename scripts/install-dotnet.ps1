param([string]$OfflineArchive)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$installDirectory = Join-Path $repo '.dotnet'
$dotnetBinary = Join-Path $installDirectory 'dotnet.exe'
New-Item -ItemType Directory -Path $installDirectory -Force | Out-Null
if ($OfflineArchive) {
    $archivePath = (Resolve-Path -LiteralPath $OfflineArchive).Path
    Expand-Archive -LiteralPath $archivePath -DestinationPath $installDirectory -Force
} elseif (-not (Test-Path -LiteralPath $dotnetBinary)) {
    $installerPath = Join-Path $installDirectory 'dotnet-install.ps1'
    try {
        Invoke-WebRequest -UseBasicParsing -Uri 'https://dot.net/v1/dotnet-install.ps1' -OutFile $installerPath -TimeoutSec 20
    } catch {
        throw "Cannot download the official .NET installer: $($_.Exception.Message). Supply a Microsoft .NET 8 x64 SDK ZIP with -OfflineArchive, or restore network access."
    }
    & $installerPath -Channel 8.0 -Architecture x64 -InstallDir $installDirectory -NoPath
}
if (-not (Test-Path -LiteralPath $dotnetBinary)) { throw 'The SDK archive did not contain dotnet.exe at its root.' }
$installedSdks = & $dotnetBinary --list-sdks
if ($LASTEXITCODE -ne 0 -or -not ($installedSdks -match '^8\.0\.')) { throw 'No .NET 8 SDK was found in the workspace installation.' }
$env:DOTNET_ROOT = $installDirectory
$env:PATH = $installDirectory + [IO.Path]::PathSeparator + $env:PATH
& $dotnetBinary --info
Write-Host "Installed workspace SDK. Use $dotnetBinary or dot-source this script to update the current PowerShell session."
