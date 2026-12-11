@echo off
rem Starts the VickyFlix server + Cloudflare tunnel (vikyflix.uk).
rem Safe to double-click any time: if the server already listens on :5000 the
rem spawn is skipped. ERR-2: the old code started a second node whenever it was
rem double-clicked, and the loser survived as a listening-less zombie. A newly
rem spawned node is now verified to listen within 30 seconds and killed with
rem its tree if it does not. ASCII only.
setlocal EnableExtensions
set "SERVER_DIR=E:\projects\My Streaming Services\server"
set "PORT=5000"
set "PIDFILE=%TEMP%\mf-start-node.pid"
set "WAIT_SECONDS=30"
cd /d "%SERVER_DIR%"
if errorlevel 1 (
  echo [Server] Cannot cd to %SERVER_DIR%
  exit /b 1
)

rem ---- server ----
netstat -ano | findstr /R /C:":%PORT% " | findstr /C:"LISTENING" >NUL
if not errorlevel 1 (
  echo [Server] Port %PORT% is already serving - not starting a second instance.
  goto :tunnel
)

set "MF_SERVER_DIR=%SERVER_DIR%"
set "MF_PIDFILE=%PIDFILE%"
set "MF_PORT=%PORT%"
set "MF_WAIT=%WAIT_SECONDS%"
if exist "%PIDFILE%" del /q "%PIDFILE%" >NUL 2>&1
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='SilentlyContinue'; $p = Start-Process -FilePath 'node.exe' -ArgumentList 'index.js' -WorkingDirectory $env:MF_SERVER_DIR -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $env:MF_SERVER_DIR 'server.log') -RedirectStandardError (Join-Path $env:MF_SERVER_DIR 'server_err.log'); if ($p) { Set-Content -Path $env:MF_PIDFILE -Value $p.Id -Encoding ASCII }"
if errorlevel 1 (
  echo [Server] Could not spawn node.exe - see server_err.log
  goto :tunnel
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$pattern=':' + $env:MF_PORT + ' '; $deadline=(Get-Date).AddSeconds([int]$env:MF_WAIT); while ((Get-Date) -lt $deadline) { if ((netstat -ano) -match ([regex]::Escape($pattern) + '.*LISTENING')) { exit 0 }; Start-Sleep -Seconds 1 }; exit 1"
if errorlevel 1 goto :nodefailed
echo [Server] Started; port %PORT% is listening.
goto :tunnel

:nodefailed
set "SPAWNED_PID="
for /f "usebackq delims=" %%p in ("%PIDFILE%") do set "SPAWNED_PID=%%p"
if defined SPAWNED_PID taskkill /PID %SPAWNED_PID% /T /F >NUL 2>&1
echo [Server] WARNING: node did not listen on %PORT% within %WAIT_SECONDS%s; killed PID %SPAWNED_PID%. See server.log.
exit /b 1

:tunnel
rem ---- tunnel ----
tasklist /FI "IMAGENAME eq cloudflared.exe" 2>NUL | find /I "cloudflared.exe" >NUL
if errorlevel 1 (
  start "VickyFlix Tunnel" /min cmd /c "cloudflared.exe tunnel run vickyflix"
) else (
  echo [Tunnel] Cloudflare Tunnel is already running.
)
echo.
echo VickyFlix is starting... give it ~15 seconds, then open https://vikyflix.uk
echo You can close this window.
timeout /t 6 >nul
exit /b 0
