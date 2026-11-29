function Assert-NodeRuntimeVersion {
    param([string]$Version)
    if ($Version -notmatch '^v(?<Major>\d+)\.\d+\.\d+$') {
        throw 'Unable to determine a stable installed Node.js version.'
    }
    if ([int]$Matches.Major -lt 22) {
        throw "Node.js 22 or newer is required for publishing; found $Version."
    }
}
