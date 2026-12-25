@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "mode=Browser"
if /i "%~1"=="--no-browser" set "mode=Service"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NoLogo -STA -File "%~dp0tools\first_setup.ps1" -Mode %mode%
exit /b %errorlevel%
