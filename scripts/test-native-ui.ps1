param([string]$ApplicationDirectory = 'dist/tandivue-windows-x64', [switch]$LiveCapture)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$directory = [IO.Path]::GetFullPath((Join-Path $repo $ApplicationDirectory))
$executable = Join-Path $directory 'Tandivue.Host.exe'
if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw 'Publish the Windows app before this check.' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$scope = [System.Windows.Automation.TreeScope]::Descendants
$isolated = Join-Path $repo ('.dotnet/verification/native-ui-' + [guid]::NewGuid().ToString('N'))
$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = $executable
$info.WorkingDirectory = $directory
$info.UseShellExecute = $false
$info.WindowStyle = 'Hidden'
$info.EnvironmentVariables['TANDIVUE_ROOT'] = $directory
$info.EnvironmentVariables['TANDIVUE_CONFIG_HOME'] = $isolated
$info.EnvironmentVariables['TANDIVUE_WEB_ORIGIN'] = 'http://localhost:3000'
$info.EnvironmentVariables['TANDIVUE_GATEWAY_URL'] = 'http://localhost:8090'
$app = [Diagnostics.Process]::Start($info)
function Wait-Until([scriptblock]$Condition, [string]$Description, [int]$Seconds = 15) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while ($watch.Elapsed.TotalSeconds -lt $Seconds) {
        if (& $Condition) { return }
        if ($app.HasExited) { throw "App exited during: $Description" }
        Start-Sleep -Milliseconds 150
    }
    throw "Timed out during: $Description"
}
function Field([string]$Id) {
    $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $Id)
    $element = $script:window.FindFirst($scope, $condition)
    if (-not $element) { throw "Missing control: $Id" }
    return $element
}
function Set-Field([string]$Id, [string]$Value) {
    $element = Field $Id
    $element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Value)
}
function Invoke-Start {
    (Field 'Start').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Status-Text {
    $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
    return ((Field 'Status').FindAll($scope, $condition) | ForEach-Object { $_.Current.Name }) -join ' '
}
try {
    Wait-Until { $app.Refresh(); $app.MainWindowHandle -ne 0 } 'native window startup'
    $script:window = [System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
    Wait-Until { (Field 'Start').Current.IsEnabled } 'initial ready state'
    if ((Field 'Pause').Current.IsEnabled -or (Field 'Control').Current.IsEnabled) { throw 'Inactive session actions must be disabled.' }
    Write-Output 'PASS inactive session actions disabled'
    $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Connection settings')
    $expanded = $false
    foreach ($element in $window.FindAll($scope, $condition)) {
        $pattern = $null
        if ($element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
            $pattern.Expand(); $expanded = $true; break
        }
    }
    if (-not $expanded) { throw 'Connection settings expander not found.' }
    Wait-Until { try { $null = Field 'WebOrigin'; return $true } catch { return $false } } 'settings expansion'
    Set-Field 'ProjectPath' (Join-Path $isolated 'missing-project')
    Invoke-Start
    Wait-Until { (Status-Text).Contains('Choose the Tandivue project folder') } 'project path validation'
    Wait-Until { (Field 'Start').Current.IsEnabled } 'retry after path validation'
    Set-Field 'ProjectPath' $directory
    Write-Output 'PASS invalid project path is actionable and retryable'
    Set-Field 'WebOrigin' 'http://remote.example'
    Invoke-Start
    Wait-Until { (Status-Text).Contains('must use HTTPS outside localhost') } 'origin validation'
    Wait-Until { (Field 'Start').Current.IsEnabled } 'retry after origin validation'
    Set-Field 'WebOrigin' 'http://localhost:3000'
    Write-Output 'PASS insecure remote origin rejected before engine startup'
    Set-Field 'PublicEndpoint' 'https://gateway.example/path'
    Invoke-Start
    Wait-Until { (Status-Text).Contains('without credentials, paths, queries, or fragments') } 'gateway validation'
    Wait-Until { (Field 'Start').Current.IsEnabled } 'retry after gateway validation'
    Set-Field 'PublicEndpoint' 'http://localhost:8090'
    Write-Output 'PASS malformed gateway origin rejected before engine startup'
    if ($LiveCapture) {
        Invoke-Start
        Wait-Until { (Field 'Start').Current.IsEnabled } 'real engine startup' 100
        $status = Status-Text
        if ($status.Contains('Sharing your desktop')) {
            Write-Output 'LIVE_CAPTURE: engine and authenticated gateway started successfully; browser decoding/input/clipboard are not covered by this check.'
            if (-not (Field 'Pause').Current.IsEnabled -or -not (Field 'Control').Current.IsEnabled) { throw 'Active session actions should be enabled.' }
            Start-Sleep -Seconds 4
            if (-not (Status-Text).Contains('Sharing your desktop')) { throw 'Native polling lost the active session.' }
            Write-Output 'PASS active-session polling remains healthy'
            $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id)" | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*server.mjs*' })
            if ($children.Count -ne 1) { throw 'Expected exactly one app-owned gateway for crash recovery testing.' }
            Stop-Process -Id $children[0].ProcessId -ErrorAction Stop
            Wait-Until { (Status-Text).Contains('gateway exited unexpectedly') } 'gateway crash recovery' 45
            if ((Field 'Pause').Current.IsEnabled -or (Field 'Control').Current.IsEnabled) { throw 'Gateway crash must disable session actions.' }
            $linkValue = (Field 'Link').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
            if ($linkValue) { throw 'Gateway crash must clear the stale share link.' }
            Write-Output 'PASS gateway crash clears stale session and remains retryable'

        } elseif ($status.Contains('Desktop Duplication is unavailable')) {
            Write-Output ('LIVE_CAPTURE_BLOCKED: ' + $status)
            if ((Field 'Pause').Current.IsEnabled -or (Field 'Control').Current.IsEnabled) { throw 'Failed capture must not enable session actions.' }
        } elseif ($status.Contains('already in use')) {
            Write-Output ('LIVE_CAPTURE_BLOCKED: ' + $status)
        } else { throw ('Unexpected live startup result: ' + $status) }
    }
} finally {
    if (-not $app.HasExited) {
        $null = $app.CloseMainWindow()
        if (-not $app.WaitForExit(45000)) { $app.Kill(); throw 'The verification app did not shut down within 45 seconds.' }
    }
    $exitCode = $app.ExitCode
    $app.Dispose()
    Write-Output "Verification app exited with code $exitCode."
    if ($exitCode -ne 0) { throw 'Native verification process exited unsuccessfully.' }
}
