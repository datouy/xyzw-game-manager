$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$rootSubject = 'CN=XYZW Capture Root CA'
$leafSubject = 'CN=xxz-xyzw.hortorgames.com'
$removed = 0

foreach ($spec in @(@('Root', $rootSubject), @('My', $rootSubject), @('My', $leafSubject))) {
    $storeName = $spec[0]
    $subject = $spec[1]
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store($storeName, 'CurrentUser')
    $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
    try {
        $certs = @($store.Certificates | Where-Object { $_.Subject -eq $subject })
    } finally {
        $store.Close()
    }
    foreach ($cert in $certs) {
        & certutil.exe -user -delstore $storeName $cert.Thumbprint | Out-Null
        if ($LASTEXITCODE -eq 0) { $removed++ }
    }
}

Write-Host "已卸载 $removed 个 XYZW 抓包证书"
