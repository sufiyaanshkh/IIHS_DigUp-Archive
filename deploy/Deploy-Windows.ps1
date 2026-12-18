param(
    [string]$RepoDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path,
    [string]$Branch = "feat/eod-hostable-build",
    [switch]$SkipNpmCi
)

$ErrorActionPreference = "Stop"

function Write-Step {
    param([string]$Message)
    Write-Host ""
    Write-Host "==> $Message"
}

function Invoke-Checked {
    param(
        [string]$FilePath,
        [string[]]$Arguments,
        [string]$WorkingDirectory = $RepoDir
    )
    Push-Location $WorkingDirectory
    try {
        & $FilePath @Arguments
        if ($LASTEXITCODE -ne 0) {
            throw "Command failed with exit code ${LASTEXITCODE}: $FilePath $($Arguments -join ' ')"
        }
    } finally {
        Pop-Location
    }
}

function Wait-Healthz {
    param(
        [string]$Url,
        [int]$TimeoutSeconds = 30
    )
    for ($i = 0; $i -lt $TimeoutSeconds; $i++) {
        try {
            $resp = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 3
            if ($resp.StatusCode -eq 200) {
                return $true
            }
        } catch {
            # Retry until timeout
        }
        Start-Sleep -Seconds 1
    }
    return $false
}

function Get-PublicOrigin {
    param([string]$EnvPath)
    if (-not (Test-Path $EnvPath)) {
        return $null
    }
    foreach ($line in (Get-Content -Path $EnvPath)) {
        if ($line -match '^\s*IIHS_PUBLIC_ORIGIN\s*=\s*(.+?)\s*$') {
            $val = $Matches[1].Trim().Trim('"').Trim("'")
            if ($val) {
                return $val.TrimEnd('/')
            }
        }
    }
    return $null
}

if (-not (Test-Path $RepoDir)) {
    throw "Repository directory not found: $RepoDir"
}

$RepoDir = (Resolve-Path $RepoDir).Path
$BackendDir = Join-Path $RepoDir "backend"
$FrontendDir = Join-Path $RepoDir "frontend"
$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"
$VenvPip = Join-Path $BackendDir ".venv\Scripts\pip.exe"
$LogsDir = Join-Path $RepoDir "var\logs"

Push-Location $RepoDir
try {
    # ------------------------------------------------------------------
    # Step 1: Fetch & fast-forward pull
    # ------------------------------------------------------------------
    Write-Step "Step 1/7: Syncing git repository ($Branch)"
    Invoke-Checked -FilePath "git" -Arguments @("fetch", "origin", $Branch)
    $dirty = (& git -C $RepoDir status --porcelain --untracked-files=no)
    if ($dirty) {
        $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
        Write-Host "Local tracked changes detected; saving to git stash (auto-deploy-$stamp)..."
        Invoke-Checked -FilePath "git" -Arguments @("-C", $RepoDir, "stash", "push", "-m", "auto-deploy-$stamp")
    }
    Invoke-Checked -FilePath "git" -Arguments @("pull", "--ff-only", "origin", $Branch)

    $commitSha = (& git rev-parse --short HEAD).Trim()
    $commitSubject = (& git log -1 --pretty=%s).Trim()
    Write-Host "Deployed commit: $commitSha - $commitSubject"

    # ------------------------------------------------------------------
    # Step 2: Safe SQLite backup before touching anything
    # ------------------------------------------------------------------
    Write-Step "Step 2/7: Running pre-deploy backup"
    $backupBat = Join-Path $RepoDir "Backup-Now.bat"
    if (Test-Path $backupBat) {
        Invoke-Checked -FilePath "cmd.exe" -Arguments @("/c", $backupBat)
    } else {
        Write-Host "Backup-Now.bat not found; skipping backup."
    }

    # ------------------------------------------------------------------
    # Step 3: Stop existing backend & frontend processes FIRST
    # (releases all Windows .dll and .node file handles before pip / npm)
    # ------------------------------------------------------------------
    Write-Step "Step 3/7: Stopping existing backend and frontend services"
    $stopBat = Join-Path $RepoDir "Stop-DigUp.bat"
    if (Test-Path $stopBat) {
        & cmd.exe /c $stopBat
    }

    $ports = @(8000, 3000)
    foreach ($port in $ports) {
        $listeners = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
        if ($listeners) {
            $pids = $listeners | Select-Object -ExpandProperty OwningProcess -Unique
            foreach ($procId in $pids) {
                if ($procId -gt 0) {
                    Write-Host "Stopping listener on port $port (PID $procId)..."
                    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
                }
            }
        }
    }
    Start-Sleep -Seconds 2

    # ------------------------------------------------------------------
    # Step 4: Backend dependencies & RTX CUDA onnxruntime-gpu preservation
    # ------------------------------------------------------------------
    Write-Step "Step 4/7: Updating backend dependencies"
    if (-not (Test-Path $VenvPip)) {
        throw "Backend virtualenv pip not found at $VenvPip"
    }

    $reqFile = Join-Path $BackendDir "requirements.txt"
    $hasNvidia = $false
    $nvidiaSmi = Get-Command "nvidia-smi" -ErrorAction SilentlyContinue
    if ($nvidiaSmi) {
        & nvidia-smi > $null 2>&1
        if ($LASTEXITCODE -eq 0) {
            $hasNvidia = $true
        }
    }

    $hasCuda = $false
    if ($hasNvidia) {
        Write-Host "NVIDIA GPU detected. Checking ONNX Runtime CUDAExecutionProvider..."
        try {
            $cudaOut = (& $VenvPython -c "import onnxruntime as ort; print('CUDAExecutionProvider' in ort.get_available_providers())" 2>$null)
            if ($cudaOut -and (($cudaOut | Select-Object -Last 1).ToString().Trim() -eq "True")) {
                $hasCuda = $true
            }
        } catch {
            $hasCuda = $false
        }
    }

    if ($hasNvidia -and $hasCuda) {
        $tmpReq = Join-Path $env:TEMP "digup-req-gpu.txt"
        try {
            Get-Content -Path $reqFile | Where-Object { $_ -notmatch '^\s*onnxruntime\b' } | Set-Content -Path $tmpReq -Encoding ASCII
            Invoke-Checked -FilePath $VenvPip -Arguments @("install", "-r", $tmpReq)
        } finally {
            Remove-Item -Path $tmpReq -Force -ErrorAction SilentlyContinue
        }
        Write-Host "NVIDIA GPU + onnxruntime-gpu active; skipped CPU onnxruntime to preserve CUDA."
    } else {
        Invoke-Checked -FilePath $VenvPip -Arguments @("install", "-r", $reqFile)
        if ($hasNvidia -and -not $hasCuda) {
            Write-Host "NVIDIA GPU detected without CUDAExecutionProvider; switching onnxruntime -> onnxruntime-gpu..."
            & $VenvPip uninstall -y onnxruntime
            Invoke-Checked -FilePath $VenvPip -Arguments @("install", "onnxruntime-gpu")
        }
    }

    # ------------------------------------------------------------------
    # Step 5: Frontend dependencies (lockfile-hash cached) & build
    # ------------------------------------------------------------------
    Write-Step "Step 5/7: Building frontend"
    New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null
    $lockFile = Join-Path $FrontendDir "package-lock.json"
    $lockHashFile = Join-Path $LogsDir "frontend-lock.sha256"
    $nodeModulesDir = Join-Path $FrontendDir "node_modules"

    if ($SkipNpmCi) {
        Write-Host "Skipping npm ci (-SkipNpmCi set)."
    } else {
        $currentLockHash = (Get-FileHash -Path $lockFile -Algorithm SHA256).Hash
        $savedLockHash = if (Test-Path $lockHashFile) { (Get-Content -Path $lockHashFile -Raw).Trim() } else { "" }
        $needNpmCi = (-not (Test-Path $nodeModulesDir)) -or ($currentLockHash -ne $savedLockHash)
        if ($needNpmCi) {
            Write-Host "Running npm ci (node_modules missing or package-lock.json changed)..."
            Invoke-Checked -FilePath "npm.cmd" -Arguments @("ci") -WorkingDirectory $FrontendDir
            Set-Content -Path $lockHashFile -Value $currentLockHash -Encoding ASCII
        } else {
            Write-Host "package-lock.json unchanged ($currentLockHash); skipping npm ci."
        }
    }
    Invoke-Checked -FilePath "npx.cmd" -Arguments @("next", "build", "--webpack") -WorkingDirectory $FrontendDir

    # ------------------------------------------------------------------
    # Step 6: Start detached backend, frontend, and Tailscale Funnel
    # ------------------------------------------------------------------
    Write-Step "Step 6/7: Starting detached backend and frontend services"
    New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null

    # Prevent GitHub Actions runner from killing detached child processes on job exit
    $env:RUNNER_TRACKING_ID = ""

    # Silently load .env into the current process environment so child services inherit it
    $envFile = Join-Path $RepoDir ".env"
    if (Test-Path $envFile) {
        foreach ($rawLine in (Get-Content -Path $envFile)) {
            $line = $rawLine.Trim()
            if (-not $line -or $line.StartsWith("#")) { continue }
            $eqIdx = $line.IndexOf("=")
            if ($eqIdx -lt 1) { continue }
            $k = $line.Substring(0, $eqIdx).Trim()
            $v = $line.Substring($eqIdx + 1).Trim()
            if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
                if ($v.Length -ge 2) { $v = $v.Substring(1, $v.Length - 2) }
            }
            [Environment]::SetEnvironmentVariable($k, $v, "Process")
        }
    }

    $backendLog = Join-Path $LogsDir "backend.log"
    $backendErrLog = Join-Path $LogsDir "backend.err.log"
    $frontendLog = Join-Path $LogsDir "frontend.log"
    $frontendErrLog = Join-Path $LogsDir "frontend.err.log"

    Start-Process `
        -FilePath $VenvPython `
        -ArgumentList @("-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000") `
        -WorkingDirectory $BackendDir `
        -RedirectStandardOutput $backendLog `
        -RedirectStandardError $backendErrLog `
        -WindowStyle Hidden

    $nodeCmd = Get-Command "node.exe" -ErrorAction SilentlyContinue
    $nextBin = Join-Path $FrontendDir "node_modules\next\dist\bin\next"
    if ($nodeCmd -and (Test-Path $nextBin)) {
        Start-Process `
            -FilePath $nodeCmd.Source `
            -ArgumentList @($nextBin, "start", "-H", "127.0.0.1", "-p", "3000") `
            -WorkingDirectory $FrontendDir `
            -RedirectStandardOutput $frontendLog `
            -RedirectStandardError $frontendErrLog `
            -WindowStyle Hidden
    } else {
        Start-Process `
            -FilePath "npm.cmd" `
            -ArgumentList @("run", "start", "--", "-H", "127.0.0.1", "-p", "3000") `
            -WorkingDirectory $FrontendDir `
            -RedirectStandardOutput $frontendLog `
            -RedirectStandardError $frontendErrLog `
            -WindowStyle Hidden
    }

    $tailscaleCmd = Get-Command "tailscale" -ErrorAction SilentlyContinue
    if ($tailscaleCmd) {
        Write-Host "Ensuring Tailscale Funnel is active on port 3000..."
        & tailscale funnel --bg 3000
    } else {
        Write-Host "Tailscale CLI not found on PATH; skipping Funnel check."
    }

    # ------------------------------------------------------------------
    # Step 7: Health verification
    # ------------------------------------------------------------------
    Write-Step "Step 7/7: Verifying service health (up to 30s)"
    $backendOk = Wait-Healthz -Url "http://127.0.0.1:8000/healthz" -TimeoutSeconds 30
    $frontendOk = Wait-Healthz -Url "http://localhost:3000/healthz" -TimeoutSeconds 30

    Write-Host "Backend  (http://127.0.0.1:8000/healthz): $(if ($backendOk) { 'OK' } else { 'FAILED' })"
    Write-Host "Frontend (http://localhost:3000/healthz): $(if ($frontendOk) { 'OK' } else { 'FAILED' })"

    $publicOrigin = Get-PublicOrigin -EnvPath (Join-Path $RepoDir ".env")
    if ($publicOrigin) {
        $publicOk = Wait-Healthz -Url "$publicOrigin/healthz" -TimeoutSeconds 30
        Write-Host "Public   ($publicOrigin/healthz): $(if ($publicOk) { 'OK' } else { 'WARN (unreachable)' })"
    }

    if (-not $backendOk -or -not $frontendOk) {
        if ((Test-Path $backendErrLog) -and ((Get-Item $backendErrLog).Length -gt 0)) {
            Write-Host "--- Last 25 lines of var\logs\backend.err.log ---"
            Get-Content -Path $backendErrLog -Tail 25 | ForEach-Object { Write-Host $_ }
        }
        if ((Test-Path $frontendErrLog) -and ((Get-Item $frontendErrLog).Length -gt 0)) {
            Write-Host "--- Last 25 lines of var\logs\frontend.err.log ---"
            Get-Content -Path $frontendErrLog -Tail 25 | ForEach-Object { Write-Host $_ }
        }
        Write-Error "Local health check failed. Inspect var\logs\backend.log and var\logs\frontend.log."
        exit 1
    }

    Write-Host ""
    Write-Host "Deploy succeeded at commit $commitSha ($commitSubject)."
} finally {
    Pop-Location
}
