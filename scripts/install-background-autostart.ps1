param(
    [string]$NodeExe = '',
    [int]$Port = 8137,
    [switch]$StartNow
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$name = 'XYZWGameManagerBackground'
$autostart = Join-Path $PSScriptRoot 'background-autostart.ps1'
if (-not $NodeExe) {
    $bundled = Join-Path $root 'runtime\node.exe'
    if (Test-Path -LiteralPath $bundled) { $NodeExe = $bundled }
    else { $NodeExe = (Get-Command node.exe -ErrorAction Stop).Source }
}
$NodeExe = [System.IO.Path]::GetFullPath($NodeExe)
if (-not (Test-Path -LiteralPath $NodeExe)) { throw "node.exe not found: $NodeExe" }

$command = 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -NodeExe "{1}" -Port {2}' -f $autostart, $NodeExe, $Port
New-Item -Path $runKey -Force | Out-Null
Set-ItemProperty -Path $runKey -Name $name -Value $command
Write-Output "installed=$name"
Write-Output "command=$command"

if ($StartNow) {
    & $NodeExe (Join-Path $root 'background\lifecycle.mjs') start --port $Port
    if ($LASTEXITCODE -ne 0) { throw '后台常驻服务启动失败' }
}
