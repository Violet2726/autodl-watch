@echo off
cd /d "%~dp0"
call npm.cmd run release
if errorlevel 1 goto fail
echo Both release archives are ready in the release folder.
pause
exit /b 0
:fail
echo Release verification failed. Check the output above.
pause
exit /b 1
