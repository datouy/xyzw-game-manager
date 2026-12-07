param(
    [string]$Version = '',
    [string]$PayloadZip = '',
    [switch]$SkipPackage
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$packageJson = Get-Content -Raw -Encoding UTF8 (Join-Path $root 'package.json') | ConvertFrom-Json
function Get-Sha256Hex([string]$Path) {
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        $hasher = [System.Security.Cryptography.SHA256]::Create()
        try {
            $bytes = $hasher.ComputeHash($stream)
            return ([System.BitConverter]::ToString($bytes)).Replace('-', '')
        } finally {
            $hasher.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
}

if (-not $Version) { $Version = [string]$packageJson.version }
if (-not $PayloadZip) { $PayloadZip = Join-Path $root "release\xyzw-game-manager-v$Version-windows.zip" }

if (-not (Test-Path -LiteralPath $PayloadZip)) {
    if ($SkipPackage) { throw "Payload ZIP not found: $PayloadZip" }
    & (Join-Path $PSScriptRoot 'package-windows.ps1') -Version $Version
}
$PayloadZip = (Resolve-Path -LiteralPath $PayloadZip).Path

$csc = @(
    'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe',
    'C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe'
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $csc) { throw 'C# compiler not found' }

$releaseDir = Join-Path $root 'release'
New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null
$output = Join-Path $releaseDir "xyzw-game-manager-v$Version-windows.exe"
$manifest = Join-Path $PSScriptRoot 'exe-launcher.manifest'
$launcher = Join-Path $PSScriptRoot 'exe-launcher.cs'
$tempInfo = Join-Path ([System.IO.Path]::GetTempPath()) "xyzw-launcher-info-$([Guid]::NewGuid().ToString('N')).cs"
$tempIcon = Join-Path ([System.IO.Path]::GetTempPath()) "xyzw-launcher-$([Guid]::NewGuid().ToString('N')).ico"

$payloadHash = Get-Sha256Hex $PayloadZip
$versionParts = @($Version.Split('.') | ForEach-Object { [int]$_ })
while ($versionParts.Count -lt 4) { $versionParts += 0 }
$assemblyVersion = ($versionParts[0..3] -join '.')

$infoSource = @"
[assembly: System.Reflection.AssemblyVersion("$assemblyVersion")]
[assembly: System.Reflection.AssemblyFileVersion("$assemblyVersion")]
namespace XYZWLauncher
{
    internal static class LauncherInfo
    {
        public const string Version = "$Version";
        public const string PayloadSha256 = "$payloadHash";
    }
}
"@

try {
    [System.IO.File]::WriteAllText($tempInfo, $infoSource, (New-Object System.Text.UTF8Encoding($false)))

    $compileArgs = @(
        '/nologo',
        '/target:exe',
        '/platform:x64',
        '/optimize+',
        '/codepage:65001',
        '/utf8output',
        "/out:$output",
        "/win32manifest:$manifest",
        "/resource:$PayloadZip,XYZW.Payload.zip",
        '/reference:System.dll',
        '/reference:System.Core.dll',
        '/reference:System.IO.Compression.dll',
        '/reference:System.IO.Compression.FileSystem.dll',
        $launcher,
        $tempInfo
    )

    $magick = Get-Command magick.exe -ErrorAction SilentlyContinue
    $iconSource = Join-Path $root 'xyzw-build\icons\ta.png'
    if ($magick -and (Test-Path -LiteralPath $iconSource)) {
        & $magick.Source $iconSource -define 'icon:auto-resize=256,128,64,48,32,16' $tempIcon
        if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $tempIcon)) {
            $compileArgs = @("/win32icon:$tempIcon") + $compileArgs
        }
    }

    & $csc $compileArgs
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $output)) { throw 'EXE compilation failed' }

    $exe = Get-Item -LiteralPath $output
    $exeHash = Get-Sha256Hex $output
    Write-Output $output
    Write-Output "size=$($exe.Length)"
    Write-Output "sha256=$exeHash"
}
finally {
    Remove-Item -LiteralPath $tempInfo -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $tempIcon -Force -ErrorAction SilentlyContinue
}
