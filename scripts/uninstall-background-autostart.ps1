param(
    [switch]$StopWorker
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$name = 'XYZWGameManagerBackground'
if (Test-Path -LiteralPath $runKey) {
    Remove-ItemProperty -Path $runKey -Name $name -ErrorAction SilentlyContinue
}
Write-Output "removed=$name"

if ($StopWorker) {
    $bundled = Join-Path $root 'runtime\node.exe'
    $node = if (Test-Path -LiteralPath $bundled) { $bundled } else { (Get-Command node.exe -ErrorAction Stop).Source }
    & $node (Join-Path $root 'background\lifecycle.mjs') stop
    if ($LASTEXITCODE -ne 0) { throw '后台常驻服务停止失败' }
}
