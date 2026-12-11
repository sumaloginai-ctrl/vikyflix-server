@echo off
title VickyFlix Streaming Server (24/7)
cd /d "%~dp0server"
echo ========================================================
echo    VickyFlix Personal Streaming Server (24/7)
echo ========================================================
echo Server running at: http://localhost:5000 and https://www.vikyflix.uk
echo [Keep this window open to keep your website live!]
echo.
rem ERR-2: never start a second node while one already listens on :5000.
netstat -ano | findstr /R /C:":5000 " | findstr /C:"LISTENING" >NUL
if not errorlevel 1 (
  echo [Server] Port 5000 is already serving - not starting a second instance.
  pause >nul
  exit /b 0
)
:: Check and start Cloudflare Tunnel if not running
tasklist /FI "IMAGENAME eq cloudflared.exe" 2>NUL | find /I "cloudflared.exe" >NUL
if errorlevel 1 (
    echo [Tunnel] Starting Cloudflare Tunnel (vikyflix.uk)...
    start /b "" "%~dp0server\cloudflared.exe" tunnel run
) else (
    echo [Tunnel] Cloudflare Tunnel is already running.
)

npm start
rem npm returns when node exits (crash, or the single-instance guard skipped a
rem duplicate). Say clearly whether the port was actually served.
netstat -ano | findstr /R /C:":5000 " | findstr /C:"LISTENING" >NUL
if errorlevel 1 (
  echo [Server] NOT listening on 5000 - see server\server.log for the reason.
) else (
  echo [Server] Server stopped; another instance is still listening on 5000.
)
pause
