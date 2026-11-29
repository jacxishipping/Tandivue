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
Write-Output 'Node runtime version checks passed (supported, old, and invalid versions).'
