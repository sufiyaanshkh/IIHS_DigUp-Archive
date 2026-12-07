@echo off
setlocal
cd /d "%~dp0"

echo ============================================
echo   IIHS Media Archive - Safe Update
echo ============================================

echo [1/5] Backing up databases...
call Backup-Now.bat

echo [2/5] Stopping running services...
call Stop-DigUp.bat

echo [3/5] Pulling latest code from git...
git pull --ff-only
if errorlevel 1 (
    echo ERROR: git pull failed. Services were not restarted.
    exit /b 1
)

echo [4/5] Updating dependencies and rebuilding frontend...
set "USE_GPU_ORT=0"
backend\.venv\Scripts\pip.exe show onnxruntime-gpu >nul 2>&1
if not errorlevel 1 set "USE_GPU_ORT=1"
where nvidia-smi >nul 2>&1
if not errorlevel 1 (
    nvidia-smi >nul 2>&1
    if not errorlevel 1 set "USE_GPU_ORT=1"
)
backend\.venv\Scripts\pip.exe install -q -r backend\requirements.txt
if errorlevel 1 (
    echo ERROR: Backend pip install failed. Restore from backups\ if needed.
    exit /b 1
)
if "%USE_GPU_ORT%"=="1" (
    echo NVIDIA GPU / onnxruntime-gpu detected - preserving onnxruntime-gpu...
    backend\.venv\Scripts\pip.exe uninstall -y -q onnxruntime onnxruntime-gpu >nul 2>&1
    backend\.venv\Scripts\pip.exe install -q onnxruntime-gpu
    if errorlevel 1 (
        echo ERROR: Failed to reinstall onnxruntime-gpu. Restore from backups\ if needed.
        exit /b 1
    )
)
cd frontend
call npm ci
if errorlevel 1 (
    echo ERROR: Frontend npm ci failed. Restore from backups\ if needed.
    cd /d "%~dp0"
    exit /b 1
)
call npx next build --webpack
if errorlevel 1 (
    echo ERROR: Frontend build failed. Restore from backups\ if needed.
    cd /d "%~dp0"
    exit /b 1
)
cd /d "%~dp0"

echo [5/5] Restarting services...
call Start-DigUp.bat
echo Update complete!
