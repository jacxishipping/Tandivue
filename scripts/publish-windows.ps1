param([string]$OutputDirectory = 'dist/tandivue-windows-x64', [string]$NodeLicensePath)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'node-runtime.ps1')
$nodeBinary = (Get-Command node -CommandType Application -ErrorAction Stop).Source
$nodeVersion = (& $nodeBinary --version | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Unable to run the installed Node.js runtime.' }
Assert-NodeRuntimeVersion -Version $nodeVersion
if (-not $NodeLicensePath) { $NodeLicensePath = Join-Path (Split-Path -Parent $nodeBinary) 'LICENSE' }
if (-not (Test-Path -LiteralPath $NodeLicensePath -PathType Leaf)) {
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
Push-Location $repo
try {
    Invoke-Checked { & $dotnetBinary publish windows/ScreenShare.Host.csproj -c Release -p:Platform=x64 -r win-x64 --self-contained true -o $destination }
    if (-not (Test-Path -LiteralPath (Join-Path $destination 'Tandivue.Host.pri') -PathType Leaf)) { throw 'Published WinUI resource index is missing.' }
    Copy-Item -LiteralPath (Join-Path $repo 'package.json') -Destination $destination -Force
    Copy-Item -LiteralPath (Join-Path $repo 'package-lock.json') -Destination $destination -Force
    Copy-Item -LiteralPath (Join-Path $repo 'bridge') -Destination $destination -Recurse -Force
    Copy-Item -LiteralPath (Join-Path $repo 'README.md') -Destination $destination -Force
    Invoke-Checked { npm ci --prefix $destination --omit=dev }
    Copy-Item -LiteralPath $nodeBinary -Destination (Join-Path $destination 'node.exe') -Force
    $targetLicense = Join-Path $destination 'NODE-LICENSE.txt'
    if (-not $nodeLicense.Equals($targetLicense, [StringComparison]::OrdinalIgnoreCase)) {
        Copy-Item -LiteralPath $nodeLicense -Destination $targetLicense -Force
    }
    Write-Host "Portable build prepared: $destination"
    Write-Host 'Run Tandivue.Host.exe. First-run engine setup still requires network access and Windows build prerequisites.'
} finally { Pop-Location }
