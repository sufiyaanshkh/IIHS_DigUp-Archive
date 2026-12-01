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
backend\.venv\Scripts\pip.exe install -q -r backend\requirements.txt
cd frontend
call npm ci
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
