param(
    [string]$OutputDirectory = 'dist/tandivue-windows-x64',
    [string]$NodeLicensePath,
    [string]$Version = '0.1.0',
    [string]$SignCertificatePath = $env:TANDIVUE_SIGNING_CERT_PATH,
    [string]$SignCertificatePassword = $env:TANDIVUE_SIGNING_CERT_PASSWORD,
    [string]$TimestampUrl = 'http://timestamp.digicert.com',
    [string]$MsixPublisher = $env:TANDIVUE_MSIX_PUBLISHER,
    [string]$BundleEnginePath,
    [string]$BundleRuntimePath = 'C:\msys64\ucrt64\bin',
    [switch]$RequireSignature,
    [switch]$Msix,
    [switch]$Zip
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'node-runtime.ps1')
$nodeBinary = Get-NodeExecutable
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
    $runtimeNodeVersion = (& $nodeBinary --version | Out-String).Trim().TrimStart('v')
    $tempLicense = Join-Path $env:TEMP "tandivue-node-license-$runtimeNodeVersion.txt"
    foreach ($tag in @("v$runtimeNodeVersion", "v$($runtimeNodeVersion.Split('.')[0]).x", 'main')) {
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
function Find-SignTool {
    $kitsRoot = ${env:ProgramFiles(x86)}
    if ([string]::IsNullOrWhiteSpace($kitsRoot)) { return $null }
    $kitsBin = Join-Path $kitsRoot 'Windows Kits/10/bin'
    if (-not (Test-Path -LiteralPath $kitsBin)) { return $null }
    return Get-ChildItem -Path $kitsBin -Filter 'signtool.exe' -File -Recurse |
        Where-Object { $_.Directory.Name -eq 'x64' } |
        Sort-Object { [version]($_.Directory.Parent.Name -replace '_', '.') } -Descending |
        Select-Object -First 1 -ExpandProperty FullName
}
function Find-MakeAppx {
    $kitsRoot = ${env:ProgramFiles(x86)}
    if ([string]::IsNullOrWhiteSpace($kitsRoot)) { return $null }
    $kitsBin = Join-Path $kitsRoot 'Windows Kits/10/bin'
    if (-not (Test-Path -LiteralPath $kitsBin)) { return $null }
    return Get-ChildItem -Path $kitsBin -Filter 'makeappx.exe' -File -Recurse |
        Where-Object { $_.Directory.Name -eq 'x64' } |
        Sort-Object { [version]($_.Directory.Parent.Name -replace '_', '.') } -Descending |
        Select-Object -First 1 -ExpandProperty FullName
}
function Write-PackageImage([string]$Path, [int]$Width, [int]$Height) {
    Add-Type -AssemblyName System.Drawing.Common
    $bitmap = [System.Drawing.Bitmap]::new($Width, $Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $background = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(16, 18, 20))
    $foreground = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(188, 244, 155))
    $fontSize = [Math]::Max(12, [int]([Math]::Min($Width, $Height) * .55))
    $font = [System.Drawing.Font]::new('Segoe UI', $fontSize, [System.Drawing.FontStyle]::Bold)
    $format = [System.Drawing.StringFormat]::new()
    $format.Alignment = [System.Drawing.StringAlignment]::Center
    $format.LineAlignment = [System.Drawing.StringAlignment]::Center
    try {
        $graphics.Clear([System.Drawing.Color]::FromArgb(16, 18, 20))
        $graphics.FillRectangle($background, 0, 0, $Width, $Height)
        $graphics.DrawString('T', $font, $foreground, [System.Drawing.RectangleF]::new(0, 0, $Width, $Height), $format)
        $bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $format.Dispose()
        $font.Dispose()
        $foreground.Dispose()
        $background.Dispose()
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}
if ($RequireSignature -and [string]::IsNullOrWhiteSpace($SignCertificatePath)) {
    throw 'A signing certificate is required. Set -SignCertificatePath or TANDIVUE_SIGNING_CERT_PATH.'
}
if (-not [string]::IsNullOrWhiteSpace($SignCertificatePath)) {
    if (-not (Test-Path -LiteralPath $SignCertificatePath -PathType Leaf)) {
        throw "Signing certificate not found: $SignCertificatePath"
    }
    $SignCertificatePath = (Resolve-Path -LiteralPath $SignCertificatePath).Path
    if (-not $SignCertificatePassword) {
        throw 'The signing certificate password is required. Set -SignCertificatePassword or TANDIVUE_SIGNING_CERT_PASSWORD.'
    }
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
    foreach ($file in @('server.mjs', 'host-agent.mjs', 'host-identity.mjs', 'agent-wire.mjs', 'pairing.mjs', 'origin.mjs', 'policy.mjs')) {
        Copy-Item -LiteralPath (Join-Path $repo "bridge/$file") -Destination $bridgeDest -Force
    }
    Copy-Item -LiteralPath (Join-Path $repo 'README.md') -Destination $destination -Force
    Invoke-Checked { npm ci --prefix $destination --omit=dev }
    Copy-Item -LiteralPath $nodeBinary -Destination (Join-Path $destination 'node.exe') -Force
    Copy-Item -LiteralPath $nodeLicense -Destination (Join-Path $destination 'NODE-LICENSE.txt') -Force
    if ($BundleEnginePath) {
        if (-not (Test-Path -LiteralPath $BundleEnginePath -PathType Leaf)) {
            throw "Bundled screen-relay engine not found: $BundleEnginePath"
        }
        $ldd = 'C:\msys64\usr\bin\ldd.exe'
        if (-not (Test-Path -LiteralPath $ldd -PathType Leaf)) {
            throw 'MSYS2 ldd.exe is required to determine the bundled engine runtime.'
        }
        $relayCli = Join-Path $destination 'node_modules\screen-relay\dist\cli'
        if (-not (Test-Path -LiteralPath $relayCli -PathType Container)) {
            throw 'The published screen-relay CLI directory is missing.'
        }
        Copy-Item -LiteralPath $BundleEnginePath -Destination (Join-Path $relayCli 'relay-engine.exe') -Force
        $previousPath = $env:PATH
        try {
            $env:PATH = "$BundleRuntimePath;$previousPath"
            $dependencyOutput = & $ldd $BundleEnginePath 2>&1
        } finally {
            $env:PATH = $previousPath
        }
        if ($LASTEXITCODE -ne 0) { throw 'Unable to enumerate screen-relay engine runtime dependencies.' }
        $runtimeNames = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($line in $dependencyOutput) {
            if ($line -match '=>\s+/ucrt64/bin/([^\s]+)') { $runtimeNames.Add($Matches[1]) | Out-Null }
        }
        if ($runtimeNames.Count -eq 0) { throw 'No MSYS2 runtime dependencies were found for the engine.' }
        foreach ($name in $runtimeNames) {
            $runtimeFile = Join-Path $BundleRuntimePath $name
            if (-not (Test-Path -LiteralPath $runtimeFile -PathType Leaf)) {
                throw "Screen-relay runtime dependency missing: $runtimeFile"
            }
            Copy-Item -LiteralPath $runtimeFile -Destination (Join-Path $relayCli $name) -Force
        }
        $relayPackage = Join-Path $repo 'node_modules\screen-relay'
        foreach ($licenseName in @('LICENSE', 'THIRD-PARTY-NOTICES.md')) {
            $license = Join-Path $relayPackage $licenseName
            if (Test-Path -LiteralPath $license -PathType Leaf) {
                Copy-Item -LiteralPath $license -Destination (Join-Path $destination "SCREEN-RELAY-$licenseName") -Force
            }
        }
        $relayLicenses = Join-Path $relayPackage 'LICENSES'
        if (Test-Path -LiteralPath $relayLicenses -PathType Container) {
            Copy-Item -LiteralPath $relayLicenses -Destination (Join-Path $destination 'SCREEN-RELAY-LICENSES') -Recurse -Force
        }
        $bundledEngine = Join-Path $relayCli 'relay-engine.exe'
        $cleanPath = "$(Join-Path $env:SystemRoot 'System32');$(Join-Path $env:SystemRoot 'System')"
        $previousPath = $env:PATH
        try {
            $env:PATH = $cleanPath
            Invoke-Checked { & $bundledEngine --help | Out-Null }
        } finally {
            $env:PATH = $previousPath
        }
        Write-Host "Bundled offline screen-relay engine with $($runtimeNames.Count) runtime DLLs."
    }
    $signTool = $null
    if ($SignCertificatePath) {
        $signTool = Find-SignTool
        if (-not $signTool) { throw 'SignTool.exe was not found. Install the Windows SDK signing tools.' }
        $signTargets = @(
            (Join-Path $destination 'Tandivue.Host.exe'),
            (Join-Path $destination 'RestartAgent.exe')
        ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }
        if ($signTargets.Count -eq 0) { throw 'No Windows executables were found to sign.' }
        foreach ($target in $signTargets) {
            Invoke-Checked {
                & $signTool sign /fd SHA256 /td SHA256 /tr $TimestampUrl /f $SignCertificatePath /p $SignCertificatePassword $target
            }
        }
    }
    $hostExecutable = Join-Path $destination 'Tandivue.Host.exe'
    $signature = Get-AuthenticodeSignature -LiteralPath $hostExecutable
    if ($RequireSignature -and -not $signature.SignerCertificate) {
        throw "The required Authenticode signature is missing. Signature status: $($signature.Status)."
    }
    $commit = (& git rev-parse HEAD 2>$null | Out-String).Trim()
    $manifest = [ordered]@{
        version = $Version
        commit = $commit
        platform = 'windows-x64'
        nodeVersion = $nodeVersion
        signed = $null -ne $signature.SignerCertificate
        trusted = $signature.Status -eq 'Valid'
        signatureStatus = [string]$signature.Status
        signingCertificateThumbprint = if ($signature.SignerCertificate) { $signature.SignerCertificate.Thumbprint } else { $null }
        createdAt = [DateTimeOffset]::UtcNow.ToString('o')
        screenRelayEngineBundled = [bool]$BundleEnginePath
    }
    $manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $destination 'release-manifest.json') -Encoding utf8
    Write-Host "Portable build prepared: $destination"
    Write-Host "Signature status: $($signature.Status)"
    $msixPath = $null
    if ($Msix) {
        if ($SignCertificatePath) {
            $certificate = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new(
                $SignCertificatePath,
                $SignCertificatePassword,
                [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable)
            if ([string]::IsNullOrWhiteSpace($MsixPublisher)) {
                $MsixPublisher = $certificate.Subject
            } elseif ($MsixPublisher -ne $certificate.Subject) {
                throw "MSIX publisher '$MsixPublisher' must exactly match signing certificate subject '$($certificate.Subject)'."
            }
            $certificate.Dispose()
        }
        if ([string]::IsNullOrWhiteSpace($MsixPublisher)) { $MsixPublisher = 'CN=JacxiLabs' }
        $packageParts = $Version -split '[-+]'
        $packageVersion = "$($packageParts[0]).0"
        if ($packageVersion -notmatch '^\d+\.\d+\.\d+\.\d+$') {
            throw "MSIX package version '$packageVersion' is invalid."
        }
        $makeAppx = Find-MakeAppx
        if (-not $makeAppx) { throw 'MakeAppx.exe was not found. Install the Windows SDK packaging tools.' }
        $msixStaging = "$destination-msix"
        if (Test-Path -LiteralPath $msixStaging) { Remove-Item -LiteralPath $msixStaging -Recurse -Force }
        New-Item -ItemType Directory -Path $msixStaging -Force | Out-Null
        Copy-Item -Path (Join-Path $destination '*') -Destination $msixStaging -Recurse -Force
        $assets = Join-Path $msixStaging 'Assets'
        New-Item -ItemType Directory -Path $assets -Force | Out-Null
        Write-PackageImage (Join-Path $assets 'StoreLogo.png') 50 50
        Write-PackageImage (Join-Path $assets 'Square44x44Logo.png') 44 44
        Write-PackageImage (Join-Path $assets 'Square150x150Logo.png') 150 150
        Write-PackageImage (Join-Path $assets 'Wide310x150Logo.png') 310 150
        Write-PackageImage (Join-Path $assets 'SplashScreen.png') 620 300
        $manifestXml = @"
<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
         xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
         xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
         IgnorableNamespaces="uap rescap">
  <Identity Name="JacxiLabs.Tandivue" Publisher="$MsixPublisher" Version="$packageVersion" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>Tandivue</DisplayName>
    <PublisherDisplayName>JacxiLabs</PublisherDisplayName>
    <Logo>Assets\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.22000.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources><Resource Language="en-us" /></Resources>
  <Applications>
    <Application Id="Tandivue" Executable="Tandivue.Host.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="Tandivue" Description="Private desktop sharing with collaboration controls."
        Square150x150Logo="Assets\Square150x150Logo.png" Square44x44Logo="Assets\Square44x44Logo.png"
        BackgroundColor="#101214">
        <uap:DefaultTile Wide310x150Logo="Assets\Wide310x150Logo.png" />
        <uap:SplashScreen Image="Assets\SplashScreen.png" />
      </uap:VisualElements>
    </Application>
  </Applications>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
"@
        $manifestXml | Set-Content -LiteralPath (Join-Path $msixStaging 'AppxManifest.xml') -Encoding utf8
        $msixPath = Join-Path (Split-Path -Parent $destination) "Tandivue-$Version-windows-x64.msix"
        if (Test-Path -LiteralPath $msixPath) { Remove-Item -LiteralPath $msixPath -Force }
        Invoke-Checked { & $makeAppx pack /d $msixStaging /p $msixPath /o }
        if ($SignCertificatePath) {
            Invoke-Checked { & $signTool sign /fd SHA256 /td SHA256 /tr $TimestampUrl /f $SignCertificatePath /p $SignCertificatePassword $msixPath }
        }
        if ($RequireSignature -and -not (Get-AuthenticodeSignature -LiteralPath $msixPath).SignerCertificate) {
            throw 'The required MSIX signature is missing.'
        }
        Remove-Item -LiteralPath $msixStaging -Recurse -Force
        Write-Host "MSIX package created: $msixPath"
    }
    if ($Zip) {
        $archivePath = Join-Path (Split-Path -Parent $destination) "Tandivue-$Version-windows-x64.zip"
        $checksumPath = "$archivePath.sha256"
        if (Test-Path -LiteralPath $archivePath) { Remove-Item -LiteralPath $archivePath -Force }
        Compress-Archive -Path (Join-Path $destination '*') -DestinationPath $archivePath -CompressionLevel Optimal
        $hash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash  $(Split-Path -Leaf $archivePath)" | Set-Content -LiteralPath $checksumPath -Encoding ascii
        $manifestVersion = (Get-Content -LiteralPath (Join-Path $destination 'release-manifest.json') -Raw | ConvertFrom-Json).version
        if ($manifestVersion -ne $Version) {
            throw "Release manifest version '$manifestVersion' does not match requested version '$Version'."
        }
        if ((Split-Path -Leaf $archivePath) -ne "Tandivue-$Version-windows-x64.zip") {
            throw "Release archive name does not match requested version '$Version'."
        }
        Write-Host "Release archive created: $archivePath"
        Write-Host "SHA256: $hash"
    }
    if ($BundleEnginePath) {
        Write-Host 'Run Tandivue.Host.exe. The screen-relay Windows engine is bundled; no MSYS2 or compiler setup is required.'
    } else {
        Write-Host 'Run Tandivue.Host.exe. First-run engine setup requires network access and Windows build prerequisites.'
    }
} finally {
    Pop-Location
    if ($tempLicense -and (Test-Path -LiteralPath $tempLicense)) {
        Remove-Item -LiteralPath $tempLicense -Force
    }
}
