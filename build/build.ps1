# Builds Glazecode for Windows x64.
#   powershell -ExecutionPolicy Bypass -File build/build.ps1
# Output (in dist/):
#   Glazecode-Setup-x64-<ver>.exe          one-click installer (needs Inno Setup 6)
#   Glazecode-win32-x64-<ver>-portable.zip unzip-and-run, keeps data next to the exe
param(
    [string]$AppVersion,
    [string]$VSCodiumVersion,
    [switch]$NoInstaller,
    [string]$OutDir   # default: <repo>/dist. Use a short path if your repo path is long (Windows 260-char limit).
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Root = Split-Path $PSScriptRoot -Parent
$brand = Get-Content (Join-Path $Root 'brand.json') -Raw | ConvertFrom-Json
if (-not $AppVersion) { $AppVersion = $brand.version }
if (-not $VSCodiumVersion) { $VSCodiumVersion = $brand.vscodiumVersion }
$ua = @{ 'User-Agent' = 'glazecode-build' }

if ($VSCodiumVersion -eq 'latest') {
    $api = @{ 'User-Agent' = 'glazecode-build' }
    if ($env:GITHUB_TOKEN) { $api.Authorization = "Bearer $env:GITHUB_TOKEN" }
    $VSCodiumVersion = (Invoke-RestMethod 'https://api.github.com/repos/VSCodium/vscodium/releases/latest' -Headers $api).tag_name
}
Write-Host "==> $($brand.nameLong) $AppVersion (base: VSCodium $VSCodiumVersion)"

$cache = Join-Path $Root '.cache'
$dist = if ($OutDir) { $OutDir } else { Join-Path $Root 'dist' }
New-Item -ItemType Directory -Force $cache, $dist | Out-Null

# 1. Download VSCodium (cached) and verify its published SHA-256
$zipName = "VSCodium-win32-x64-$VSCodiumVersion.zip"
$zip = Join-Path $cache $zipName
$base = "https://github.com/VSCodium/vscodium/releases/download/$VSCodiumVersion"
if (-not (Test-Path $zip)) {
    Write-Host "==> Downloading $zipName"
    Invoke-WebRequest "$base/$zipName" -OutFile "$zip.part" -Headers $ua -UseBasicParsing
    Move-Item "$zip.part" $zip -Force
}
Invoke-WebRequest "$base/$zipName.sha256" -OutFile "$zip.sha256" -Headers $ua -UseBasicParsing
$expected = ((Get-Content "$zip.sha256" -Raw).Trim() -split '\s+')[0].ToLower()
$actual = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
if ($expected -ne $actual) { Remove-Item $zip -Force; throw "SHA-256 mismatch for $zipName (expected $expected, got $actual)" }
Write-Host "==> SHA-256 verified ($actual)"

# 2. Extract to dist/<Name>
$stage = Join-Path $dist $brand.nameShort
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($zip, $stage)
if (-not (Get-ChildItem $stage -Filter *.exe)) {
    $inner = Get-ChildItem $stage -Directory | Select-Object -First 1
    Get-ChildItem $inner.FullName -Force | Move-Item -Destination $stage
    Remove-Item $inner.FullName -Recurse -Force
}

# 3. Rebrand + bundle AI + UI polish
Write-Host '==> Rebranding'
node (Join-Path $PSScriptRoot 'patch-app.js') $stage $AppVersion
if ($LASTEXITCODE) { throw 'patch-app.js failed' }

# 4. Exe icon + version info, using Electron's rcedit (official release, pinned by SHA-256)
$rceditUrl = 'https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe'
$rceditSha = '3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a'
$rcedit = Join-Path $cache 'tools\rcedit-x64.exe'
if (-not (Test-Path $rcedit)) {
    New-Item -ItemType Directory -Force (Split-Path $rcedit) | Out-Null
    Invoke-WebRequest $rceditUrl -OutFile $rcedit -Headers $ua -UseBasicParsing
}
if ((Get-FileHash $rcedit -Algorithm SHA256).Hash.ToLower() -ne $rceditSha) { Remove-Item $rcedit -Force; throw 'rcedit-x64.exe SHA-256 mismatch' }
Write-Host '==> Setting exe icon and version info'
$fileVer = if ($AppVersion -match '^\d+\.\d+\.\d+$') { "$AppVersion.0" } else { '0.0.0.0' }
& $rcedit (Join-Path $stage "$($brand.nameShort).exe") `
    --set-icon (Join-Path $PSScriptRoot 'assets\icon.ico') `
    --set-file-version $fileVer --set-product-version $fileVer `
    --set-version-string ProductName $brand.nameLong `
    --set-version-string FileDescription $brand.nameLong `
    --set-version-string CompanyName "$($brand.nameLong) contributors" `
    --set-version-string InternalName $brand.nameShort `
    --set-version-string OriginalFilename "$($brand.nameShort).exe" `
    --set-version-string LegalCopyright 'MIT License. Based on VSCodium / Code - OSS (MIT).'
if ($LASTEXITCODE) { throw 'rcedit failed' }

# Optional Authenticode signing. Set SIGN_CERT_PFX (path to .pfx) and SIGN_CERT_PASSWORD to enable.
function Invoke-Sign([string]$file) {
    if (-not $env:SIGN_CERT_PFX) { return }
    $signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
    if (-not $signtool) { throw 'SIGN_CERT_PFX is set but signtool.exe was not found (install the Windows SDK).' }
    & $signtool.FullName sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 /f $env:SIGN_CERT_PFX /p $env:SIGN_CERT_PASSWORD $file
    if ($LASTEXITCODE) { throw "Signing failed: $file" }
    Write-Host "  • signed $(Split-Path $file -Leaf)"
}
Invoke-Sign (Join-Path $stage "$($brand.nameShort).exe")

# 5. Portable zip (a "data" folder next to the exe turns on portable mode)
$portable = Join-Path $dist "$($brand.nameShort)-win32-x64-$AppVersion-portable.zip"
if (Test-Path $portable) { Remove-Item $portable -Force }
Write-Host '==> Creating portable zip'
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $portable, [IO.Compression.CompressionLevel]::Optimal, $true)
$z = [IO.Compression.ZipFile]::Open($portable, 'Update')
[void]$z.CreateEntry("$($brand.nameShort)/data/")
$z.Dispose()

# 6. Installer
$iscc = @(
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { $cmd = Get-Command iscc -ErrorAction SilentlyContinue; if ($cmd) { $iscc = $cmd.Source } }

if ($NoInstaller) {
    Write-Host '==> Installer skipped (-NoInstaller)'
} elseif (-not $iscc) {
    Write-Warning 'Inno Setup 6 not found, so no installer was built. Get it with:  winget install JRSoftware.InnoSetup'
} else {
    Write-Host '==> Building installer'
    & $iscc /Q `
        "/DAppName=$($brand.nameLong)" `
        "/DAppVersion=$AppVersion" `
        "/DAppId=$($brand.win32AppId)" `
        "/DExeName=$($brand.nameShort).exe" `
        "/DCliName=$($brand.applicationName)" `
        "/DSourceDir=$stage" `
        "/DOutputDir=$dist" `
        "/DIconFile=$(Join-Path $PSScriptRoot 'assets\icon.ico')" `
        "/DRepoUrl=https://github.com/$($brand.githubRepo)" `
        (Join-Path $PSScriptRoot 'installer.iss')
    if ($LASTEXITCODE) { throw 'Inno Setup failed' }
    Get-ChildItem $dist -Filter "*-Setup-x64-$AppVersion.exe" | ForEach-Object { Invoke-Sign $_.FullName }
}

# 7. Checksums for every release file (the in-app updater refuses an installer that doesn't match)
$sums = Get-ChildItem $dist -File | Where-Object { $_.Extension -in '.exe', '.zip' } | ForEach-Object {
    '{0}  {1}' -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower(), $_.Name
}
[IO.File]::WriteAllLines((Join-Path $dist 'SHA256SUMS.txt'), [string[]]$sums)
Write-Host '==> SHA256SUMS.txt written'

Write-Host ''
Write-Host "==> Done. Run it now:  & '$stage\$($brand.nameShort).exe'"
Get-ChildItem $dist -File | ForEach-Object { '{0,-50} {1,8:N1} MB' -f $_.Name, ($_.Length / 1MB) }
