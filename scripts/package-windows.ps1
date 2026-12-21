param(
    [string]$Version = '',
    [string]$NodeExe = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$packageJson = Get-Content -Raw -Encoding UTF8 (Join-Path $root 'package.json') | ConvertFrom-Json
if (-not $Version) { $Version = [string]$packageJson.version }
$releaseDir = Join-Path $root 'release'
$stage = Join-Path $releaseDir "xyzw-game-manager-v$Version-windows"
$archive = Join-Path $releaseDir "xyzw-game-manager-v$Version-windows.zip"

if (-not $NodeExe) {
    $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
    if ($nodeCommand) { $NodeExe = $nodeCommand.Source }
}
if (-not $NodeExe -or -not (Test-Path -LiteralPath $NodeExe)) {
    throw 'node.exe not found. Install Node.js 18+ or pass -NodeExe with the full node.exe path.'
}
$NodeExe = (Resolve-Path -LiteralPath $NodeExe).Path

Push-Location $root
try {
    npm run build
    New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $stage | Out-Null

    $packJson = npm pack --json 2>$null | ConvertFrom-Json
    $packFile = Join-Path $root $packJson[0].filename
    tar -xzf $packFile -C $stage
    $packageRoot = Join-Path $stage 'package'

    New-Item -ItemType Directory -Force -Path (Join-Path $packageRoot 'runtime') | Out-Null
    Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $packageRoot 'runtime\node.exe')

    $wsSource = Join-Path $root 'xyzw-build\node_modules\ws'
    $wsTarget = Join-Path $packageRoot 'xyzw-build\node_modules\ws'
    if (Test-Path -LiteralPath $wsSource) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $wsTarget) | Out-Null
        Copy-Item -LiteralPath $wsSource -Destination $wsTarget -Recurse
    }

    $guide = @(
        'XYZW Game Manager - Windows Portable',
        '',
        '1. Extract the complete ZIP folder.',
        '2. Double-click the startup BAT file or the EXE.',
        '3. Open http://127.0.0.1:8123/ in a browser.',
        '4. On first capture, click Install Security Certificate in the dashboard. The app generates and installs a local certificate automatically.',
        '5. The background worker is independent. Closing the page server window does not stop scheduled work.',
        '6. Stop the worker explicitly with the stop BAT file or "xyzw-game-manager.exe --stop-background".',
        '7. Use "--background-worker" to start only the worker, or "--no-background" to start only the page server.',
        '',
        'Account tokens remain on this computer only.',
        'No ca.cer or leaf.pfx download is required. See README.md for details.'
    ) -join [Environment]::NewLine
    $guide | Set-Content -LiteralPath (Join-Path $packageRoot 'PORTABLE.txt') -Encoding ascii

    if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive -Force }
    Compress-Archive -Path (Join-Path $packageRoot '*') -DestinationPath $archive -CompressionLevel Optimal
    Write-Output $archive
} finally {
    Pop-Location
}
