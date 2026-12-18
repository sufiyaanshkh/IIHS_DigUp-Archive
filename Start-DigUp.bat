@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ============================================
echo   IIHS Media Archive - Starting Services
echo ============================================

if not exist ".env" (
    powershell -ExecutionPolicy Bypass -File "deploy\init-env.ps1"
)

for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
    set "line=%%A"
    if not "!line!"=="" if not "!line:~0,1!"=="#" (
        set "%%A=%%B"
    )
)

echo [1/4] Starting FastAPI backend on 127.0.0.1:8000 ...
start "IIHS-Backend" /min cmd /c "cd /d %~dp0backend && .venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000"

echo [2/4] Starting Next.js frontend on 127.0.0.1:3000 ...
start "IIHS-Frontend" /min cmd /c "cd /d %~dp0frontend && npm run start -- -H 127.0.0.1 -p 3000"

echo [3/4] Waiting for backend healthz ...
powershell -Command "for ($i=0; $i -lt 30; $i++) { try { $r = Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8000/healthz -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } } catch {}; Start-Sleep -Seconds 1 }; exit 1"
if errorlevel 1 (
    echo ERROR: Backend did not become healthy on http://127.0.0.1:8000/healthz
    pause
    exit /b 1
)

echo [4/4] Checking Tailscale Funnel ...
where tailscale >nul 2>&1
if %errorlevel%==0 (
    tailscale funnel --bg 3000
    echo Tailscale Funnel active for port 3000. Run "tailscale funnel status" to view your HTTPS URL.
) else (
    echo Tailscale CLI not found. App is available locally at http://localhost:3000
)

start "" "http://localhost:3000"
echo Done!
