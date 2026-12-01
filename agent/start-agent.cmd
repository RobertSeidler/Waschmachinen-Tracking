@echo off
rem Startet den Alarm-Agenten ohne sichtbares Fenster.
start "" /min powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0waschmaschine-agent.ps1"
