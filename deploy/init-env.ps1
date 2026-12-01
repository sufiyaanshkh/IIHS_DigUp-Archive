# First-run environment initializer for Windows (never overwrites an existing .env)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $Root ".env"
$ExampleFile = Join-Path $PSScriptRoot ".env.example"

if (Test-Path $EnvFile) {
    Write-Host ".env already exists; refusing to overwrite."
    exit 0
}

Copy-Item $ExampleFile $EnvFile
Write-Host "Created .env from deploy\.env.example."
Write-Host "Next: set IIHS_PUBLIC_ORIGIN and IIHS_ALLOWED_ORIGINS to your Tailscale Funnel HTTPS URL."
