# 打开系统代理（当前用户 WinINET），指向本地抓包代理
# 运行前请先启动 capture-proxy.mjs
$ErrorActionPreference = 'Stop'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$proxy = '127.0.0.1:8899'

$backup = Join-Path $PSScriptRoot 'proxy-backup.json'
if (-not (Test-Path $backup)) {
    Get-ItemProperty $key | Select-Object ProxyEnable, ProxyServer, ProxyOverride |
        ConvertTo-Json | Set-Content -Path $backup -Encoding UTF8
    Write-Host ('已备份原代理设置 → ' + $backup)
}

Set-ItemProperty $key -Name ProxyEnable   -Value 1
Set-ItemProperty $key -Name ProxyServer   -Value $proxy
Set-ItemProperty $key -Name ProxyOverride -Value '<local>'

Add-Type -Namespace W -Name I -MemberDefinition @'
[DllImport("wininet.dll", SetLastError=true)]
public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l);
'@ -ErrorAction SilentlyContinue
[void][W.I]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)  # SETTINGS_CHANGED
[void][W.I]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)  # REFRESH

Write-Host ('系统代理已开启 → ' + $proxy) -ForegroundColor Green
Write-Host '现在去微信里打开《咸鱼之王》小游戏并登录，抓完记得运行 disable-proxy.ps1'
