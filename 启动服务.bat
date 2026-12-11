@echo off
chcp 65001 >nul
title XYZW Local Server (127.0.0.1:8123)
set "NODE=C:\Users\Dtou\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"

echo ==========================================
echo   XYZW local server
echo   Main:    http://127.0.0.1:8123/
echo   Batch:   http://127.0.0.1:8123/xyzw-batch.html
echo   Bin:     http://127.0.0.1:8123/bin-login.html
echo   Clean:   http://127.0.0.1:8123/clean-tokens.html
echo   Close this window to stop only the page service.
echo   The background worker keeps running until 停止后台服务.bat is used.
echo ==========================================
echo.

start "" "http://127.0.0.1:8123/"
"%NODE%" "%~dp0serve.mjs" --port 8123
pause
