param(
    [string]$Repo = 'C:\Users\Administrator\Downloads\Viewer',
    [string]$Exe = 'C:\Users\Administrator\Downloads\Viewer\windows\bin\x64\Release\net8.0-windows10.0.22621.0\win-x64\Tandivue.Host.exe'
)
$ErrorActionPreference = 'Stop'
$Repo = [IO.Path]::GetFullPath($Repo)
if (-not (Test-Path $Exe)) { throw "Missing $Exe — run dotnet build first." }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$scope = [System.Windows.Automation.TreeScope]::Descendants
$config = Join-Path $env:TEMP ('tandivue-pair-verify-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $config | Out-Null
$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = $Exe
$info.WorkingDirectory = Split-Path $Exe
$info.UseShellExecute = $false
$info.EnvironmentVariables['TANDIVUE_ROOT'] = $Repo
$info.EnvironmentVariables['TANDIVUE_CONFIG_HOME'] = $config
$info.EnvironmentVariables['TANDIVUE_WEB_ORIGIN'] = 'https://tandivue.jacxilabs.com'
$info.EnvironmentVariables['TANDIVUE_GATEWAY_URL'] = 'https://tandivue-edge.onrender.com'
$app = [Diagnostics.Process]::Start($info)
function Wait-Until([scriptblock]$Condition, [string]$Description, [int]$Seconds = 120) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while ($watch.Elapsed.TotalSeconds -lt $Seconds) {
        if (& $Condition) { return }
        if ($app.HasExited) { throw "App exited during: $Description" }
        Start-Sleep -Milliseconds 200
    }
    throw "Timed out during: $Description"
}
function Field([string]$Id) {
    $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $Id)
    $element = $script:window.FindFirst($scope, $condition)
    if (-not $element) { throw "Missing control: $Id" }
    return $element
}
function Status-Text {
    $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
    return ((Field 'Status').FindAll($scope, $condition) | ForEach-Object { $_.Current.Name }) -join ' '
}
try {
    Wait-Until { $app.Refresh(); $app.MainWindowHandle -ne 0 } 'window'
    $script:window = [System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
    Wait-Until { (Field 'Start').Current.IsEnabled } 'ready'
    $expander = $window.FindFirst($scope, (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Connection settings')))
    $pattern = $null
    if ($expander.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) { $pattern.Expand() }
    Wait-Until { try { $null = Field 'ProjectPath'; return $true } catch { return $false } } 'settings'
    (Field 'ProjectPath').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Repo)
    (Field 'Start').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Wait-Until {
        $t = Status-Text
        if ($t.Contains('Sharing your desktop') -or $t.Contains('Sharing paused')) { return $true }
        if ($t.Contains('needs attention') -or $t.Contains('Desktop Duplication') -or $t.Contains('already in use')) { return $true }
        return $false
    } 'share startup' 600
    $status = Status-Text
    if ($status.Contains('needs attention') -or $status.Contains('Desktop Duplication') -or $status.Contains('already in use')) {
        Write-Output "HOST_BLOCKED: $status"
        exit 2
    }
    if (-not ($status.Contains('Sharing your desktop') -or $status.Contains('Sharing paused'))) {
        throw "Unexpected status: $status"
    }
    Wait-Until { try { $null = Field 'PairingCode'; $v = (Field 'PairingCode').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value; return $v.Length -ge 9 } catch { return $false } } 'pairing code' 30
    $pairing = (Field 'PairingCode').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
    $body = @{ code = $pairing } | ConvertTo-Json -Compress
    $resp = Invoke-RestMethod -Method Post -Uri 'https://tandivue-edge.onrender.com/pair' -ContentType 'application/json' -Headers @{ Origin = 'https://tandivue.jacxilabs.com' } -Body $body
    if ($resp.hostKey.Length -lt 32) { throw 'Invalid pair response' }
    $hostResp = Invoke-RestMethod -Uri 'https://tandivue-edge.onrender.com/host' -Headers @{ Authorization = "Bearer $($resp.hostKey)" }
    Write-Output "PASS pairing code=$pairing hostConnected=$($null -ne $hostResp.id)"
    if ($hostResp.id) { Write-Output "PASS active session id=$($hostResp.id)" }
    else { Write-Output 'PAIR_OK (session not started from dashboard yet; host may need Start from web)' }
} finally {
    if (-not $app.HasExited) {
        $null = $app.CloseMainWindow()
        if (-not $app.WaitForExit(30000)) { $app.Kill() | Out-Null }
    }
    Remove-Item -Recurse -Force $config -ErrorAction SilentlyContinue
}