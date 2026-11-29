function Get-NodeExecutable {
    $command = Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1
    $path = $command.Source
    if ([string]::IsNullOrWhiteSpace($path) -or -not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "Node.js executable not found: $path"
    }
    return $path
}

function Assert-NodeRuntimeVersion {
    param([string]$Version)
    if ($Version -notmatch '^v(?<Major>\d+)\.\d+\.\d+$') {
        throw 'Unable to determine a stable installed Node.js version.'
    }
    if ([int]$Matches.Major -lt 22) {
        throw "Node.js 22 or newer is required for publishing; found $Version."
    }
}
