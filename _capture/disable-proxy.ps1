# 关闭系统代理，恢复到抓包前的状态
$ErrorActionPreference = 'Stop'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$backup = Join-Path $PSScriptRoot 'proxy-backup.json'

if (Test-Path $backup) {
    $old = Get-Content $backup -Raw -Encoding UTF8 | ConvertFrom-Json
    Set-ItemProperty $key -Name ProxyEnable -Value ([int]$old.ProxyEnable)
    if ($old.ProxyServer)   { Set-ItemProperty $key -Name ProxyServer   -Value $old.ProxyServer }
    if ($null -ne $old.ProxyOverride) { Set-ItemProperty $key -Name ProxyOverride -Value $old.ProxyOverride }
    Write-Host '已从备份恢复代理设置' -ForegroundColor Green
} else {
    Set-ItemProperty $key -Name ProxyEnable -Value 0
    Write-Host '已关闭系统代理' -ForegroundColor Green
}

Add-Type -Namespace W -Name I -MemberDefinition @'
[DllImport("wininet.dll", SetLastError=true)]
public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l);
'@ -ErrorAction SilentlyContinue
[void][W.I]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)
[void][W.I]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)

Get-ItemProperty $key | Select-Object ProxyEnable, ProxyServer | Format-List
