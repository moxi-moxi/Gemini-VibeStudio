@echo off
setlocal
set "ROOT_DIR=%~dp0"
start "" /B wscript.exe //nologo "%ROOT_DIR%Start-VibeStudio-v3.vbs"
exit /b 0
