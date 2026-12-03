@echo off
setlocal DisableDelayedExpansion
if not exist "%~dp0run-windows-kit.ps1" (
  echo Extract the entire ZIP to a folder before running this file.
  pause
  exit /b 1
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0run-windows-kit.ps1"
set "rc=%ERRORLEVEL%"
echo.
pause
exit /b %rc%
