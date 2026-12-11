@echo off
chcp 65001 >nul
title XYZW Background Worker Stop
set "NODE=C:\Users\Dtou\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"

"%NODE%" "%~dp0background\lifecycle.mjs" stop
pause
