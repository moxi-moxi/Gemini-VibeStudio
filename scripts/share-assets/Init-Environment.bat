@echo off
chcp 65001 >nul
title Gemini-VibeStudio 3.0 - Environment Init
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\doctor.ps1"
echo.
pause
