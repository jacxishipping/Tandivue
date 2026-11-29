# Run a named Cloudflare Tunnel so https://streaming.jacxilabs.com proxies to 127.0.0.1:8090.
param(
    [string]$ConfigPath = "$env:USERPROFILE\.cloudflared\config.yml"
)

$ErrorActionPreference = 'Stop'
$gateway = 'http://127.0.0.1:8090'
$hostname = 'streaming.jacxilabs.com'

function Get-CloudflaredPath {
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $dest = Join-Path $env:LOCALAPPDATA 'Tandivue\cloudflared\cloudflared.exe'
    if (-not (Test-Path $dest)) {
        New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
        $zip = Join-Path $env:TEMP 'cloudflared-windows-amd64.exe'
        Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile $zip
        Copy-Item $zip $dest -Force
    }
    return $dest
}

$cloudflared = Get-CloudflaredPath
if (-not (Test-Path $ConfigPath)) {
    $example = Join-Path $PSScriptRoot '..\config\cloudflared-streaming.example.yml'
    Write-Host @"

Missing Cloudflare tunnel config: $ConfigPath

One-time setup (jacxilabs.com zone in Cloudflare):
  & '$cloudflared' tunnel login
  & '$cloudflared' tunnel create tandivue-streaming
  Copy and edit: $example
  & '$cloudflared' tunnel route dns tandivue-streaming $hostname

Then start Tandivue sharing (gateway on port 8090) and run this script again.

"@
    exit 1
}

try {
    Invoke-WebRequest -Uri $gateway -Method GET -TimeoutSec 2 -UseBasicParsing | Out-Null
} catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 403) {
        Write-Warning "Gateway at $gateway may not be running yet. Start Tandivue sharing, then keep this tunnel running."
    }
}

Write-Host "Tunnel: $hostname -> $gateway (config: $ConfigPath)"
& $cloudflared tunnel --config $ConfigPath run