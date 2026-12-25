@echo off
setlocal
cd /d "%~dp0" || exit /b 1
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NoLogo -STA -File "%~dp0tools\first_setup.ps1" -Mode Quotes
exit /b %errorlevel%
