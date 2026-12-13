@echo off
setlocal
cd /d "%~dp0"
if exist "portable.flag" (
  "%~dp0..\Runtime\node\node.exe" open.mjs %*
) else (
  node open.mjs %*
)
if errorlevel 1 pause
