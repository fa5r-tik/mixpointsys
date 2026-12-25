@echo off
chcp 65001 >nul 2>&1
title MIX POINT - Master Console
cd /d "%~dp0"
node launcher.js
if %errorlevel% neq 0 (
    echo.
    echo Node.js exited with an error.
    pause
)
