@echo off
setlocal
where codex >nul 2>nul || (echo Codex CLI is required. & goto help)
call codex mcp get cloudbase >nul 2>nul
if not errorlevel 1 (
  echo Existing CloudBase configuration preserved. Check whether it is enabled in Codex.
  goto done
)
where npm >nul 2>nul || (echo npm is required. & goto help)
where cloudbase-mcp >nul 2>nul
if errorlevel 1 (
  call npm install --global @cloudbase/cloudbase-mcp
  if errorlevel 1 goto help
)
where cloudbase-mcp >nul 2>nul || goto help
call codex mcp add cloudbase --env INTEGRATION_IDE=CodeX -- cmd /c cloudbase-mcp
if errorlevel 1 goto help
call codex mcp get cloudbase >nul 2>nul || goto help
echo Configuration saved. Reopen Codex, sign in and check the target environment.
:done
pause
exit /b 0
:help
echo https://docs.cloudbase.net/ai/cloudbase-ai-toolkit/ide-setup/codex
pause
exit /b 1
