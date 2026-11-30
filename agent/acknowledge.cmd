@echo off
rem Quittiert den aktuellen Alarm (falls einer läuft).
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0acknowledge.ps1" %*
pause
