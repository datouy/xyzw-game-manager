param(
    [string]$NodeExe = '',
    [int]$Port = 8137
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $NodeExe) {
    $bundled = Join-Path $root 'runtime\node.exe'
    $NodeExe = if (Test-Path -LiteralPath $bundled) { $bundled } else { 'node' }
}

$lifecycle = Join-Path $PSScriptRoot '..\background\lifecycle.mjs'
& $NodeExe $lifecycle start --port $Port
exit $LASTEXITCODE
