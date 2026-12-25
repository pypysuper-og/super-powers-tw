@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "ps=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if exist "%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe" set "ps=%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
rem Keep policy checks on the script file. Show Windows errors that occur before the setup UI can open.
"%ps%" -NoProfile -NoLogo -STA -WindowStyle Hidden -Command "$ErrorActionPreference='Stop'; try { & '.\tools\first_setup.ps1' -Mode Desktop; exit $LASTEXITCODE } catch { $reason=$_.Exception.Message; [void](New-Object -ComObject WScript.Shell).Popup($reason,0,'Super Powers',16); exit 1 }"
exit /b %errorlevel%
