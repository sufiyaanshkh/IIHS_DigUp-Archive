@echo off
echo Stopping IIHS Media Archive services...
taskkill /FI "WINDOWTITLE eq IIHS-Backend*" /T /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq IIHS-Frontend*" /T /F >nul 2>&1
where tailscale >nul 2>&1
if %errorlevel%==0 (
    tailscale funnel --bg=false 3000 off >nul 2>&1
)
echo Stopped.
