param(
    [string]$AndroidSdk = $env:ANDROID_SDK_ROOT,
    [string]$Gradle = $env:GRADLE_HOME,
    [string]$Keystore = $env:XYZW_ANDROID_KEYSTORE,
    [string]$KeystorePassword = $env:XYZW_ANDROID_KEYSTORE_PASS,
    [string]$KeyAlias = $env:XYZW_ANDROID_KEY_ALIAS,
    [string]$KeyPassword = $env:XYZW_ANDROID_KEY_PASS
)

$ErrorActionPreference = 'Stop'
Import-Module Microsoft.PowerShell.Security -ErrorAction Stop
$root = Split-Path -Parent $PSScriptRoot
$shell = Join-Path $root 'mobile\android-shell'
$packageJson = Get-Content -Raw -Encoding UTF8 (Join-Path $root 'package.json') | ConvertFrom-Json
$version = [string]$packageJson.version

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

$localSigningDir = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.xyzw\android'
$localSigningMetaPath = Join-Path $localSigningDir 'xyzw-game-manager-release.json'
$localSigningSecretPath = Join-Path $localSigningDir 'xyzw-game-manager-release.secret'
if (Test-Path -LiteralPath $localSigningMetaPath) {
    $localSigning = Get-Content -Raw -Encoding UTF8 $localSigningMetaPath | ConvertFrom-Json
    if (-not $Keystore) { $Keystore = [string]$localSigning.keystore }
    if (-not $KeyAlias) { $KeyAlias = [string]$localSigning.alias }
    if ((-not $KeystorePassword -or -not $KeyPassword) -and (Test-Path -LiteralPath $localSigningSecretPath)) {
        $protectedSecret = (Get-Content -Raw -Encoding UTF8 $localSigningSecretPath).Trim()
        $secretHandle = [IntPtr]::Zero
        try {
            $secureSecret = ConvertTo-SecureString $protectedSecret
            $secretHandle = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureSecret)
            $localSigningPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretHandle)
            if (-not $KeystorePassword) { $KeystorePassword = $localSigningPassword }
            if (-not $KeyPassword) { $KeyPassword = $localSigningPassword }
        }
        finally {
            if ($secretHandle -ne [IntPtr]::Zero) {
                [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretHandle)
            }
            if ($localSigningPassword) { $localSigningPassword = $null }
        }
    }
}

if (-not $AndroidSdk) { throw 'ANDROID_SDK_ROOT is required' }
if (-not $Gradle) {
    $Gradle = Split-Path -Parent (Split-Path -Parent (Get-Command gradle.bat -ErrorAction Stop).Source)
}

$gradleBat = Join-Path $Gradle 'bin\gradle.bat'
$buildTools = Join-Path $AndroidSdk 'build-tools\35.0.0'
$zipalign = Join-Path $buildTools 'zipalign.exe'
$apksigner = Join-Path $buildTools 'apksigner.bat'
if (-not (Test-Path -LiteralPath $gradleBat)) { throw "gradle.bat not found: $gradleBat" }
if (-not (Test-Path -LiteralPath $zipalign)) { throw "zipalign not found: $zipalign" }
if (-not (Test-Path -LiteralPath $apksigner)) { throw "apksigner not found: $apksigner" }
foreach ($required in @($Keystore, $KeystorePassword, $KeyAlias, $KeyPassword)) {
    if (-not $required) {
        throw 'Set XYZW_ANDROID_KEYSTORE, XYZW_ANDROID_KEYSTORE_PASS, XYZW_ANDROID_KEY_ALIAS, and XYZW_ANDROID_KEY_PASS before release signing.'
    }
}

& npm --prefix (Join-Path $root 'xyzw-build') run build:mobile
if ($LASTEXITCODE -ne 0) { throw 'Mobile web build failed' }

$iconDir = Join-Path $shell 'app\src\main\res\mipmap-xxxhdpi'
New-Item -ItemType Directory -Force -Path $iconDir | Out-Null
Copy-Item -LiteralPath (Join-Path $root 'mobile\uni-app\static\icons\192x192.png') -Destination (Join-Path $iconDir 'ic_launcher.png') -Force

$localProperties = Join-Path $shell 'local.properties'
$sdkPath = $AndroidSdk.Replace('\', '\\').Replace(':', '\:')
Set-Content -LiteralPath $localProperties -Value "sdk.dir=$sdkPath" -Encoding ascii

& $gradleBat --no-daemon -p $shell assembleRelease
if ($LASTEXITCODE -ne 0) { throw 'Android release build failed' }

$unsigned = Join-Path $shell 'app\build\outputs\apk\release\app-release-unsigned.apk'
if (-not (Test-Path -LiteralPath $unsigned)) { throw "Unsigned APK not found: $unsigned" }
$releaseDir = Join-Path $root 'release'
New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null
$aligned = Join-Path $releaseDir "xyzw-game-manager-v$version-android-aligned.apk"
$signed = Join-Path $releaseDir "xyzw-game-manager-v$version-android.apk"

& $zipalign -f -p 4 $unsigned $aligned
if ($LASTEXITCODE -ne 0) { throw 'zipalign failed' }
$env:XYZW_ANDROID_KEYSTORE_PASS = $KeystorePassword
$env:XYZW_ANDROID_KEY_PASS = $KeyPassword
& $apksigner sign --ks $Keystore --ks-key-alias $KeyAlias --ks-pass "env:XYZW_ANDROID_KEYSTORE_PASS" --key-pass "env:XYZW_ANDROID_KEY_PASS" --out $signed $aligned
if ($LASTEXITCODE -ne 0) { throw 'apksigner sign failed' }
& $apksigner verify --verbose --print-certs $signed
if ($LASTEXITCODE -ne 0) { throw 'apksigner verify failed' }
Remove-Item Env:XYZW_ANDROID_KEYSTORE_PASS,Env:XYZW_ANDROID_KEY_PASS -ErrorAction SilentlyContinue

$hash = Get-Sha256Hex $signed
$size = (Get-Item -LiteralPath $signed).Length
Write-Output $signed
Write-Output "size=$size"
Write-Output "sha256=$hash"
