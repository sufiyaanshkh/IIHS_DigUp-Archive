# Import a migration bundle created on macOS (scripts/export-migration.sh) into this Windows repo.
param(
    [Parameter(Mandatory = $true)]
    [string]$BundlePath,
    [switch]$LocalOnly
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot

if (-not (Test-Path $BundlePath)) {
    Write-Error "Migration bundle not found: $BundlePath"
    exit 1
}

Write-Host "[1/3] Extracting auth.sqlite, faces.sqlite, key, and models into var\ ..."
tar -xzf $BundlePath -C $Root

$KeyFile = Join-Path $Root "var\.local_faces_key"
$EnvFile = Join-Path $Root ".env"

if (-not (Test-Path $EnvFile)) {
    & (Join-Path $PSScriptRoot "init-env.ps1")
}

if (Test-Path $KeyFile) {
    Write-Host "[2/3] Wiring migrated IIHS_FACES_KEY into .env (without printing secret)..."
    $KeyValue = (Get-Content -Raw $KeyFile).Trim()
    $Lines = Get-Content $EnvFile
    $Updated = $false
    $Out = foreach ($Line in $Lines) {
        if ($Line -match "^IIHS_FACES_KEY=") {
            $Updated = $true
            "IIHS_FACES_KEY=$KeyValue"
        } else {
            $Line
        }
    }
    if (-not $Updated) {
        $Out += "IIHS_FACES_KEY=$KeyValue"
    }
    if ($LocalOnly) {
        $Out = $Out | ForEach-Object {
            if ($_ -match "^IIHS_ENV=") { "IIHS_ENV=development" }
            elseif ($_ -match "^IIHS_PUBLIC_ORIGIN=") { "IIHS_PUBLIC_ORIGIN=http://localhost:3000" }
            elseif ($_ -match "^IIHS_ALLOWED_ORIGINS=") { "IIHS_ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000" }
            elseif ($_ -match "^IIHS_FACES_ENABLED=") { "IIHS_FACES_ENABLED=true" }
            else { $_ }
        }
        if (-not ($Out -match "^IIHS_NATIVE_FOLDER_PICKER=")) {
            $Out += "IIHS_NATIVE_FOLDER_PICKER=1"
        }
    }
    Set-Content -Path $EnvFile -Value $Out -Encoding UTF8
}

Write-Host "[3/3] Migration import complete!"
Write-Host "Next steps:"
Write-Host "  1. Set IIHS_PUBLIC_ORIGIN and IIHS_ALLOWED_ORIGINS in .env to your Tailscale Funnel HTTPS URL."
Write-Host "  2. Run Start-DigUp.bat, sign in with your migrated Super Admin account, and add your Windows media folders in Settings -> Folders."
