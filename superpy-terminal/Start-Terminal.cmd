@echo off
setlocal
if /i "%~1"=="--no-browser" "%~dp0Start-Browser.cmd" --no-browser
if /i "%~1"=="--browser" "%~dp0Start-Browser.cmd"
"%~dp0Start-Desktop.cmd"
