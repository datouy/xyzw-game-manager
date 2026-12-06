$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$env:PSModulePath = @(
    (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'WindowsPowerShell\Modules'),
    (Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules'),
    (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules')
) -join ';'
Import-Module Microsoft.PowerShell.Security -ErrorAction Stop
Import-Module PKI -ErrorAction Stop

$rootSubject = 'CN=XYZW Capture Root CA'
$leafSubject = 'CN=xxz-xyzw.hortorgames.com'
$leafDnsNames = @('xxz-xyzw.hortorgames.com', '*.xxz-xyzw.hortorgames.com')
$caFile = Join-Path $PSScriptRoot 'ca.cer'
$pfxFile = Join-Path $PSScriptRoot 'leaf.pfx'
$pfxPasswordText = 'xyzw123'
$pfxPassword = New-Object System.Security.SecureString
foreach ($character in $pfxPasswordText.ToCharArray()) { $pfxPassword.AppendChar($character) }
$pfxPassword.MakeReadOnly()

function Remove-KnownCertificates([string]$storeName) {
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store($storeName, 'CurrentUser')
    $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
    try {
        $certificates = @($store.Certificates | Where-Object {
            $_.Subject -eq $rootSubject -or $_.Subject -eq $leafSubject
        })
    } finally {
        $store.Close()
    }
    foreach ($certificate in $certificates) {
        & certutil.exe -user -delstore $storeName $certificate.Thumbprint 2>$null | Out-Null
    }
}

function Remove-GeneratedCertificates([object[]]$certificates) {
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store('My', 'CurrentUser')
    $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
    try {
        foreach ($certificate in $certificates) {
            if (-not $certificate) { continue }
            $match = @($store.Certificates | Where-Object { $_.Thumbprint -eq $certificate.Thumbprint })
            foreach ($item in $match) { $store.Remove($item) }
        }
    } finally {
        $store.Close()
    }
}

function New-CertificatePair {
    Write-Host '[1/3] 正在为当前 Windows 用户生成抓号证书 ...' -ForegroundColor Cyan
    Remove-KnownCertificates 'Root'
    Remove-KnownCertificates 'My'

    $root = $null
    $leaf = $null
    try {
        $root = New-SelfSignedCertificate `
            -Type Custom `
            -Subject $rootSubject `
            -CertStoreLocation 'Cert:\CurrentUser\My' `
            -KeyAlgorithm RSA `
            -KeyLength 3072 `
            -HashAlgorithm SHA256 `
            -KeyExportPolicy Exportable `
            -KeyUsage CertSign, CRLSign, DigitalSignature `
            -TextExtension @('2.5.29.19={text}ca=1&pathlength=0') `
            -NotAfter (Get-Date).AddYears(10)

        $leaf = New-SelfSignedCertificate `
            -Type Custom `
            -Subject $leafSubject `
            -DnsName $leafDnsNames `
            -Signer $root `
            -CertStoreLocation 'Cert:\CurrentUser\My' `
            -KeyAlgorithm RSA `
            -KeyLength 2048 `
            -HashAlgorithm SHA256 `
            -KeyExportPolicy Exportable `
            -KeyUsage DigitalSignature, KeyEncipherment `
            -TextExtension @('2.5.29.19={text}ca=0', '2.5.29.37={text}1.3.6.1.5.5.7.3.1') `
            -NotAfter (Get-Date).AddYears(5)

        Export-Certificate -Cert $root -FilePath $caFile -Type CERT -Force | Out-Null
        Export-PfxCertificate -Cert $leaf -FilePath $pfxFile -Password $pfxPassword -ChainOption EndEntityCertOnly -Force | Out-Null
    } finally {
        Remove-GeneratedCertificates @($root, $leaf)
    }
}

$certificateFilesAreValid = $false
if ((Test-Path -LiteralPath $caFile) -and (Test-Path -LiteralPath $pfxFile)) {
    try {
        $ca = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($caFile)
        $leaf = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($pfxFile, $pfxPasswordText)
        $certificateFilesAreValid = $leaf.HasPrivateKey -and $leaf.Issuer -eq $ca.Subject
    } catch {
        $certificateFilesAreValid = $false
    }
}

if (-not $certificateFilesAreValid) {
    New-CertificatePair
} else {
    Write-Host '[1/3] 已找到本机抓号证书，跳过生成' -ForegroundColor Cyan
}

Write-Host '[2/3] 安装根证书到当前用户受信任根 ...' -ForegroundColor Cyan
& certutil.exe -user -addstore -f Root $caFile | Out-Null
if ($LASTEXITCODE -ne 0) { throw '根证书导入失败' }

Write-Host '[3/3] 验证证书 ...' -ForegroundColor Cyan
$root = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($caFile)
$store = New-Object System.Security.Cryptography.X509Certificates.X509Store('Root', 'CurrentUser')
$store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
try {
    $installed = @($store.Certificates | Where-Object { $_.Thumbprint -eq $root.Thumbprint }).Count -gt 0
} finally {
    $store.Close()
}
if (-not $installed) { throw '根证书安装后未在受信任存储中找到' }

Write-Host ('完成。根证书指纹: ' + $root.Thumbprint) -ForegroundColor Green
