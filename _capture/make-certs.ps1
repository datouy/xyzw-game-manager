# 生成抓包用的根证书 + 站点证书，并把根证书装进「当前用户」受信任根
# 只影响当前 Windows 用户，随时可用 卸载证书.ps1 移除
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$caSubject = 'CN=XYZW Capture Root CA'
$leafSubject = 'CN=xxz-xyzw.hortorgames.com'

Write-Host '[1/4] 根证书 ...' -ForegroundColor Cyan
$ca = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Subject -eq $caSubject } | Select-Object -First 1
if (-not $ca) {
    $ca = New-SelfSignedCertificate -Subject $caSubject `
        -KeyUsage CertSign, CRLSign, DigitalSignature `
        -KeyExportPolicy Exportable -KeyLength 2048 -HashAlgorithm SHA256 `
        -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(5) `
        -TextExtension @('2.5.29.19={text}CA=true&pathlength=0')
    Write-Host ('    已创建 ' + $ca.Thumbprint)
} else {
    Write-Host ('    已存在 ' + $ca.Thumbprint)
}

Write-Host '[2/4] 站点证书（*.hortorgames.com）...' -ForegroundColor Cyan
# 每次都重建：旧证书可能是 SHA1 签名，Node/OpenSSL3 会拒绝
Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Subject -eq $leafSubject } | Remove-Item -Force -ErrorAction SilentlyContinue
$leaf = New-SelfSignedCertificate -Subject $leafSubject `
    -DnsName 'xxz-xyzw.hortorgames.com', '*.hortorgames.com', 'hortorgames.com', '127.0.0.1' `
    -Signer $ca -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy Exportable `
    -NotAfter (Get-Date).AddYears(2) -HashAlgorithm SHA256 `
    -TextExtension @('2.5.29.19={text}CA=false', '2.5.29.37={text}1.3.6.1.5.5.7.3.1')
Write-Host ('    已创建 ' + $leaf.Thumbprint + '  (SHA256 签名)')

Write-Host '[3/4] 导出 ...' -ForegroundColor Cyan
$pwd = ConvertTo-SecureString -String 'xyzw123' -Force -AsPlainText
Export-PfxCertificate -Cert $leaf -FilePath (Join-Path $dir 'leaf.pfx') -Password $pwd -ChainOption BuildChain | Out-Null
Export-Certificate  -Cert $ca   -FilePath (Join-Path $dir 'ca.cer') -Type CERT | Out-Null
Write-Host '    leaf.pfx / ca.cer 已写入'

Write-Host '[4/4] 安装根证书到 CurrentUser\Root ...' -ForegroundColor Cyan
$installed = Get-ChildItem Cert:\CurrentUser\Root | Where-Object { $_.Thumbprint -eq $ca.Thumbprint }
if (-not $installed) {
    Import-Certificate -FilePath (Join-Path $dir 'ca.cer') -CertStoreLocation Cert:\CurrentUser\Root | Out-Null
    Write-Host '    已安装'
} else {
    Write-Host '    已在受信任根中'
}

Write-Host ''
Write-Host '完成。指纹：' -NoNewline
Write-Host $ca.Thumbprint -ForegroundColor Green
