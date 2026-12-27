@echo off
cd /d "%~dp0"
call npm.cmd run build
if errorlevel 1 goto fail
echo Built. Load the dist folder in Microsoft Edge.
pause
exit /b 0
:fail
echo Build failed. Run install.cmd first and check the output.
pause
exit /b 1
