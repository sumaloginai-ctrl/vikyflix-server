@echo off
rem MovieFlix server watchdog - revives the hidden server if it is not listening.
rem Runs via Task Scheduler every 5 minutes and at logon.
rem
rem ERR-2 (P0, recurred 10x on 2026-12-11): this launcher used to spawn a
rem second server while another instance was already listening. The duplicate
rem failed with EADDRINUSE and survived as an orphan node process with no
rem listening socket (the "zombie"). The fix has two sides:
rem   - server/index.js exits 0 with a clear [SingleInstance] line when the
rem     port is already served, so a raced spawn can never become a zombie;
rem   - this script checks the port before spawning, tracks the spawned PID,
rem     and kills that PID (with its tree) if it does not listen in time.
rem ASCII only: a non-ASCII byte in a .bat can break cmd parsing.
setlocal EnableExtensions
set "SERVER_DIR=E:\projects\My Streaming Services\server"
set "PORT=5000"
set "LOG=%SERVER_DIR%\watchdog.log"
set "PIDFILE=%TEMP%\mf-watchdog-node.pid"
set "WAIT_SECONDS=60"

rem 1) A listener on the port already means the service is up: skip the spawn.
netstat -ano | findstr /R /C:":%PORT% " | findstr /C:"LISTENING" >NUL
if not errorlevel 1 exit /b 0

echo [%date% %time%] Server down - restarting... >> "%LOG%"
cd /d "%SERVER_DIR%"
if errorlevel 1 (
  echo [%date% %time%] Restart FAILED - cannot cd to %SERVER_DIR% >> "%LOG%"
  exit /b 1
)
if exist "%PIDFILE%" del /q "%PIDFILE%" >NUL 2>&1

rem 2) Spawn node hidden and remember its PID. Direct node.exe (not npm start)
rem    keeps the PID meaningful; server/index.js is the single-instance gate.
set "MF_SERVER_DIR=%SERVER_DIR%"
set "MF_PIDFILE=%PIDFILE%"
set "MF_PORT=%PORT%"
set "MF_WAIT=%WAIT_SECONDS%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='SilentlyContinue'; $p = Start-Process -FilePath 'node.exe' -ArgumentList 'index.js' -WorkingDirectory $env:MF_SERVER_DIR -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $env:MF_SERVER_DIR 'server.log') -RedirectStandardError (Join-Path $env:MF_SERVER_DIR 'server_err.log'); if ($p) { Set-Content -Path $env:MF_PIDFILE -Value $p.Id -Encoding ASCII }"
if errorlevel 1 (
  echo [%date% %time%] Restart FAILED - could not spawn node.exe >> "%LOG%"
  exit /b 1
)

rem 3) Wait for a real listener. A spawned process that never binds is killed
rem    by PID instead of being left behind as an orphan. 60s (not the old 20s):
rem    ERR-25 proved a cold boot on a busy disk can take longer than 20s, so a
rem    short window would kill a healthy server that was still loading.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$pattern=':' + $env:MF_PORT + ' '; $deadline=(Get-Date).AddSeconds([int]$env:MF_WAIT); while ((Get-Date) -lt $deadline) { if ((netstat -ano) -match ([regex]::Escape($pattern) + '.*LISTENING')) { exit 0 }; Start-Sleep -Seconds 1 }; exit 1"
if not errorlevel 1 goto :revived

set "SPAWNED_PID="
for /f "usebackq delims=" %%p in ("%PIDFILE%") do set "SPAWNED_PID=%%p"
if defined SPAWNED_PID taskkill /PID %SPAWNED_PID% /T /F >NUL 2>&1
echo [%date% %time%] Restart FAILED - port %PORT% not listening after %WAIT_SECONDS%s; killed spawned PID %SPAWNED_PID% >> "%LOG%"
exit /b 1

:revived
echo [%date% %time%] Server revived OK >> "%LOG%"
exit /b 0
