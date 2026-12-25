@echo off
chcp 65001 >nul 2>&1
title MIX POINT - Stop ALL Services
color 0C
cd /d "%~dp0"

powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0stop-all.ps1"
set STOP_EXIT=%errorlevel%

echo.
if %STOP_EXIT% neq 0 (
    echo [NOTICE] Shutdown finished with status code %STOP_EXIT%.
) else (
    echo [OK] MIX POINT shutdown completed successfully.
)

ping 127.0.0.1 -n 3 >nul
exit /b %STOP_EXIT%
