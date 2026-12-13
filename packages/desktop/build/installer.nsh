; 安装时把 resources\bin（aige.cmd）加入当前用户的 PATH，卸载时移除（docs/10 M4“注册 aige 命令行”）。
; 同时注册 aige:// 链接（HKCU\Software\Classes\aige → AIGE.exe "%1"，docs/08 第 1.3 节），卸载时删除；/NOPROTOCOL 跳过。
; 静默安装测试可以加 /NOPATH 跳过：AIGE-Setup-x.y.z.exe /S /NOPATH /D=<目录>
!include "FileFunc.nsh"

!macro customInstall
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/NOPATH" $R1
  IfErrors 0 aige_skip_path
    nsExec::ExecToLog `powershell -NoProfile -ExecutionPolicy Bypass -Command "$$d='$INSTDIR\resources\bin'; $$p=[Environment]::GetEnvironmentVariable('Path','User'); if(-not $$p){$$p=''}; if(-not (($$p -split ';') -contains $$d)){ [Environment]::SetEnvironmentVariable('Path', (($$p.TrimEnd(';') + ';' + $$d).TrimStart(';')), 'User') }"`
  aige_skip_path:
  ClearErrors
  ${GetOptions} $R0 "/NOPROTOCOL" $R1
  IfErrors 0 aige_skip_protocol
    WriteRegStr HKCU "Software\Classes\aige" "" "URL:山雀 AIGE"
    WriteRegStr HKCU "Software\Classes\aige" "URL Protocol" ""
    WriteRegStr HKCU "Software\Classes\aige\shell\open\command" "" '"$INSTDIR\AIGE.exe" "%1"'
  aige_skip_protocol:
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\aige"
  nsExec::ExecToLog `powershell -NoProfile -ExecutionPolicy Bypass -Command "$$d='$INSTDIR\resources\bin'; $$p=[Environment]::GetEnvironmentVariable('Path','User'); if($$p){ [Environment]::SetEnvironmentVariable('Path', (($$p -split ';' | Where-Object { $$_ -and $$_ -ne $$d }) -join ';'), 'User') }"`
!macroend