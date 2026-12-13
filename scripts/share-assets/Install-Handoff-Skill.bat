@echo off
chcp 65001 >nul
title Gemini-VibeStudio 3.0 - Install Handoff Skill
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-handoff-skill.ps1"
echo.
pause
