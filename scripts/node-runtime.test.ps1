$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'node-runtime.ps1')
foreach ($version in @('v22.0.0', 'v22.20.0', 'v24.0.0', 'v26.13.1')) {
    Assert-NodeRuntimeVersion -Version $version
}
foreach ($version in @('v18.20.0', 'v20.19.0', 'v21.7.0', '', 'not-node', 'v22', 'v22.0.0-nightly')) {
    $rejected = $false
    try { Assert-NodeRuntimeVersion -Version $version } catch { $rejected = $true }
    if (-not $rejected) { throw "Expected unsupported Node version '$version' to be rejected." }
}
$probeRoot = Join-Path $env:TEMP ('tandivue-node-resolution-' + [Guid]::NewGuid().ToString('N'))
$firstNodeDirectory = Join-Path $probeRoot 'first'
$secondNodeDirectory = Join-Path $probeRoot 'second'
$originalPath = $env:PATH
try {
    New-Item -ItemType Directory -Path $firstNodeDirectory, $secondNodeDirectory | Out-Null
    New-Item -ItemType File -Path (Join-Path $firstNodeDirectory 'node.exe'), (Join-Path $secondNodeDirectory 'node.exe') | Out-Null
    $env:PATH = $firstNodeDirectory + [IO.Path]::PathSeparator + $secondNodeDirectory + [IO.Path]::PathSeparator + $originalPath
    $commands = @(Get-Command node -CommandType Application)
    if ($commands.Count -lt 2) { throw "Expected duplicate Node commands but found $($commands.Count)." }
    $resolvedNode = Get-NodeExecutable
    if ($resolvedNode -isnot [string] -or $resolvedNode -ne $commands[0].Source) {
        throw "Expected one executable path from the first Node command, got: $resolvedNode"
    }
}
finally {
    $env:PATH = $originalPath
    if (Test-Path -LiteralPath $probeRoot) { Remove-Item -LiteralPath $probeRoot -Recurse -Force }
}
Write-Output 'Node runtime version and duplicate executable resolution checks passed.'
