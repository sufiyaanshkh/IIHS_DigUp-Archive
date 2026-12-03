# Download and install portable ExifTool into var\tools\exiftool\ inside this repo.
# Zero changes to Windows PATH, registry, Start Menu, or Desktop. Idempotent.
param(
    [string]$Version = "",
    [switch]$Force
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Root = Split-Path -Parent $PSScriptRoot
$InstallDir = Join-Path $Root "var\tools\exiftool"
$TargetExe = Join-Path $InstallDir "exiftool.exe"
$TargetFilesDir = Join-Path $InstallDir "exiftool_files"

if ((Test-Path -LiteralPath $TargetExe -PathType Leaf) -and -not $Force) {
    $InstalledVersion = (& $TargetExe -ver 2>$null | Out-String).Trim()
    if ($LASTEXITCODE -eq 0 -and $InstalledVersion) {
        Write-Host "Portable ExifTool $InstalledVersion is already installed at $TargetExe (pass -Force to reinstall)."
        exit 0
    }
    Write-Host "Existing exiftool.exe did not respond cleanly; reinstalling..."
}

if (-not $Version) {
    Write-Host "[1/4] Checking latest ExifTool version from https://exiftool.org/ver.txt ..."
    $Version = (Invoke-RestMethod -Uri "https://exiftool.org/ver.txt" -UseBasicParsing).ToString().Trim()
}

if ($Version -notmatch '^\d+\.\d+$') {
    Write-Error "Invalid ExifTool version string: '$Version'"
    exit 1
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
$StageDir = Join-Path $InstallDir (".tmp-" + [Guid]::NewGuid().ToString("N"))
$ZipPath = Join-Path $StageDir "exiftool.zip"
$ExtractDir = Join-Path $StageDir "extracted"

try {
    New-Item -ItemType Directory -Path $StageDir -Force | Out-Null

    $CandidateUrls = @(
        "https://exiftool.org/exiftool-${Version}_64.zip",
        "https://exiftool.org/exiftool-${Version}.zip"
    )

    $Downloaded = $false
    foreach ($Url in $CandidateUrls) {
        Write-Host "[2/4] Downloading $Url ..."
        try {
            Invoke-WebRequest -Uri $Url -OutFile $ZipPath -UseBasicParsing
            $Downloaded = $true
            break
        } catch {
            Write-Host "Download failed for $Url; trying fallback if available..."
        }
    }

    if (-not $Downloaded -or -not (Test-Path -LiteralPath $ZipPath -PathType Leaf)) {
        Write-Error "Could not download official ExifTool $Version archive from exiftool.org."
        exit 1
    }

    Write-Host "[3/4] Extracting archive into portable repo directory..."
    Expand-Archive -LiteralPath $ZipPath -DestinationPath $ExtractDir -Force

    $Launcher = Get-ChildItem -Path $ExtractDir -Filter "exiftool(-k).exe" -File -Recurse | Select-Object -First 1
    if (-not $Launcher) {
        Write-Error "Downloaded archive did not contain exiftool(-k).exe."
        exit 1
    }

    $SourceDir = $Launcher.DirectoryName
    $SourceFilesDir = Join-Path $SourceDir "exiftool_files"

    if (Test-Path -LiteralPath $TargetExe -PathType Leaf) {
        Remove-Item -LiteralPath $TargetExe -Force
    }
    if (Test-Path -LiteralPath $TargetFilesDir -PathType Container) {
        Remove-Item -LiteralPath $TargetFilesDir -Recurse -Force
    }

    Move-Item -LiteralPath $Launcher.FullName -Destination $TargetExe
    if (Test-Path -LiteralPath $SourceFilesDir -PathType Container) {
        Move-Item -LiteralPath $SourceFilesDir -Destination $TargetFilesDir
    }

    Write-Host "[4/4] Verifying portable ExifTool..."
    $VerifiedVersion = (& $TargetExe -ver | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $VerifiedVersion) {
        Write-Error "Portable ExifTool verification failed."
        exit 1
    }

    Write-Host "Installed portable ExifTool $VerifiedVersion at $TargetExe"
    Write-Host "The backend discovers var\tools\exiftool\exiftool.exe automatically (no PATH or .env changes needed)."
} finally {
    if (Test-Path -LiteralPath $StageDir) {
        Remove-Item -LiteralPath $StageDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
