@echo off
chcp 65001 >nul
title XYZW Background Worker
set "NODE=C:\Users\Dtou\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"

echo ==========================================
echo   XYZW 后台常驻调度
echo   本窗口只负责启动；worker 独立运行，关闭本窗口不会停止它。
echo   状态：%~dp0_runtime\background
echo ==========================================
echo.

"%NODE%" "%~dp0background\lifecycle.mjs" start --port 8137
echo.
echo 后台服务已在独立进程运行。可关闭本窗口。
pause
