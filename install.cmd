@echo off
cd /d "%~dp0"
call npm.cmd ci --no-fund --no-audit
if errorlevel 1 goto fail
echo Dependencies installed.
pause
exit /b 0
:fail
echo Install failed. Check Node.js 24 and npm.
pause
exit /b 1
