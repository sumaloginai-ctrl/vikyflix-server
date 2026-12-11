@echo off
rem 24/7 loop for the VikyFlix node server + Cloudflare tunnel.
rem ERR-2: the old loop launched `node index.js` unconditionally every time the
rem previous process exited, so a second launcher's server lost the port and
rem the failed process could stay alive as a listening-less zombie. The loop
rem now idles while :5000 is already served and only starts node when the port
rem is free; server/index.js also refuses a duplicate bind and exits 0.
rem ASCII only.
setlocal EnableExtensions
title VikyFlix 24/7 Streaming Service
cd /d "E:\projects\My Streaming Services\server"
if errorlevel 1 exit /b 1

rem Ensure the Cloudflare Tunnel is running (one instance, never a second).
tasklist /FI "IMAGENAME eq cloudflared.exe" 2>NUL | find /I "cloudflared.exe" >NUL
if errorlevel 1 start /b "" "%~dp0cloudflared.exe" tunnel run

:loop
netstat -ano | findstr /R /C:":5000 " | findstr /C:"LISTENING" >NUL
if not errorlevel 1 (
  rem Someone is serving :5000 (this loop's child, another launcher or the
  rem watchdog) - idle instead of spawning a duplicate.
  timeout /t 10 /nobreak >nul
  goto loop
)
echo [%date% %time%] Starting VikyFlix Server... >> "E:\projects\My Streaming Services\server\service.log" 2>&1
node index.js >> "E:\projects\My Streaming Services\server\service.log" 2>&1
echo [%date% %time%] Server exited with code %errorlevel%. Restarting in 5s... >> "E:\projects\My Streaming Services\server\service.log" 2>&1
timeout /t 5 /nobreak >nul
goto loop
