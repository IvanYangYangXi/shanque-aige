@echo off
setlocal
cd /d "%~dp0"
set "NODE=node"
if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" set "NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
if defined SHANQUE_NODE set "NODE=%SHANQUE_NODE%"
"%NODE%" "%~dp0tools\start-hub.mjs" %*
if errorlevel 1 (
  echo Hub failed. Check Node.js 24+, pnpm install and pnpm build.
  pause
  exit /b 1
)
