@echo off
setlocal
cd /d "%~dp0"

echo ==========================================
echo   PharmaChain (27ITPS045)
echo   Supply Chain Tracking - Run Script
echo ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js was not found on this system.
    echo Please install Node.js 18 or newer from https://nodejs.org/
    echo Then run this file again.
    echo.
    pause
    exit /b 1
)

for /f "tokens=*" %%i in ('node -v') do set NODE_VER=%%i
echo Node.js version: %NODE_VER%

if not exist "node_modules\" (
    echo.
    echo Dependencies not found. Running npm install...
    call npm install
    if errorlevel 1 (
        echo.
        echo [ERROR] npm install failed. Check the messages above.
        pause
        exit /b 1
    )
)

if "%PORT%"=="" set PORT=3000

echo.
echo Starting the PharmaChain server...
echo The browser will open automatically at: http://localhost:%PORT%
echo Press Ctrl+C to stop the server.
echo.

start "" /b cmd /c "timeout /t 5 /nobreak >nul & start "" http://localhost:%PORT%"
call npm start

echo.
echo Server stopped.
pause
