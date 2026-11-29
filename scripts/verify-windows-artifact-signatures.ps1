param(
    [string]$ReleaseDirectory = (Join-Path (Get-Location) 'release')
)

$ErrorActionPreference = 'Stop'
$releaseRoot = (Resolve-Path -LiteralPath $ReleaseDirectory).Path
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if (-not $releaseRoot.StartsWith(($projectRoot.TrimEnd('\') + '\'), [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Release directory must be inside the project workspace."
}

$package = Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json
$installerMatches = @(Get-ChildItem -LiteralPath $releaseRoot -File -Filter "*Setup-$($package.version).exe")
if ($installerMatches.Count -ne 1) {
    throw "Expected exactly one version $($package.version) setup executable in the release directory; found $($installerMatches.Count)."
}
$requiredExecutables = @(
    $installerMatches[0].FullName,
    (Join-Path $releaseRoot 'win-unpacked/Insiderview Desktop.exe'),
    (Join-Path $releaseRoot 'win-unpacked/resources/backend/insiderview-backend.exe')
)

foreach ($executablePath in $requiredExecutables) {
    if (-not (Test-Path -LiteralPath $executablePath -PathType Leaf)) {
        throw "Required release executable is missing: $([System.IO.Path]::GetFileName($executablePath))"
    }

    $signature = Get-AuthenticodeSignature -LiteralPath $executablePath
    if ($signature.Status -ne [System.Management.Automation.SignatureStatus]::Valid -or -not $signature.SignerCertificate) {
        throw "Release executable does not have a trusted Authenticode signature ($($signature.Status)): $([System.IO.Path]::GetFileName($executablePath))"
    }

    $certificate = $signature.SignerCertificate
    $now = [DateTime]::UtcNow
    if ($certificate.Subject -eq $certificate.Issuer) {
        throw "Release executable was signed with a self-issued certificate: $([System.IO.Path]::GetFileName($executablePath))"
    }
    if ($certificate.NotBefore.ToUniversalTime() -gt $now -or $certificate.NotAfter.ToUniversalTime() -le $now) {
        throw "Release executable was signed with an expired or not-yet-valid certificate: $([System.IO.Path]::GetFileName($executablePath))"
    }

    $ekuExtension = $certificate.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.37' } | Select-Object -First 1
    if (-not $ekuExtension) {
        throw "Release certificate is missing the Code Signing usage: $([System.IO.Path]::GetFileName($executablePath))"
    }
    $eku = [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]$ekuExtension
    if (-not ($eku.EnhancedKeyUsages | Where-Object { $_.Value -eq '1.3.6.1.5.5.7.3.3' })) {
        throw "Release certificate does not permit Code Signing: $([System.IO.Path]::GetFileName($executablePath))"
    }

    Write-Output "Verified trusted Authenticode signature: $([System.IO.Path]::GetFileName($executablePath))"
}
