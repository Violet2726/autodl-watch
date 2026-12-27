@echo off
cd /d "%~dp0"
call npm.cmd run verify
if errorlevel 1 goto fail
echo All checks passed.
pause
exit /b 0
:fail
echo Tests failed. See output above.
pause
exit /b 1
