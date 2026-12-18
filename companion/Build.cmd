@echo off
setlocal
cd /d "%~dp0.."
echo This builds the checked-out HomeBot source using npm lockfiles. Use a separate trusted checkout.
choice /M "Install project dependencies and build the desktop app"
if errorlevel 2 exit /b 1
call npm ci || goto failed
cd widget
call npm ci || goto failed
call npm run build || goto failed
echo Build complete. Run companion\Connect.cmd.
pause
exit /b 0
:failed
echo Build failed. Review the error above.
pause
exit /b 1
