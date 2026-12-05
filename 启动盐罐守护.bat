@echo off
chcp 65001 >nul
title XYZW Auto Renew (salt + hangup)
set "NODE=C:\Users\Dtou\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"

echo ============================================================
echo   Salt pot robot keepalive
echo   - checks every 30 min, renews when under 30 min left
echo   - NEVER claims pots (obtainCnt stays untouched)
echo   - log: logs\salt-daemon.log
echo   Close this window to stop.
echo ============================================================
echo.

"%NODE%" "%~dp0salt-daemon.mjs" --interval 30 --threshold 30
pause
