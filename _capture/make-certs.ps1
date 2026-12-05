$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$caFile = Join-Path $PSScriptRoot 'ca.cer'
$pfxFile = Join-Path $PSScriptRoot 'leaf.pfx'
if (-not (Test-Path -LiteralPath $caFile)) { throw '缺少 ca.cer，请先恢复证书文件' }
if (-not (Test-Path -LiteralPath $pfxFile)) { throw '缺少 leaf.pfx，请先恢复证书文件' }

Write-Host '[1/2] 安装根证书到当前用户受信任根 ...' -ForegroundColor Cyan
& certutil.exe -user -addstore -f Root $caFile | Out-Null
if ($LASTEXITCODE -ne 0) { throw '根证书导入失败' }

Write-Host '[2/2] 验证证书 ...' -ForegroundColor Cyan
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
