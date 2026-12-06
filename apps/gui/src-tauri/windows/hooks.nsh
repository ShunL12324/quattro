; The daemon (quattro.exe) keeps running after the window closes and holds its file open:
; stop the one this install runs before files are replaced or removed.
!macro QUATTRO_STOP_DAEMON
  nsExec::Exec `powershell -NoProfile -NonInteractive -Command "Get-Process quattro -ErrorAction SilentlyContinue | Where-Object { $$_.Path -eq '$INSTDIR\quattro.exe' } | Stop-Process -Force"`
  Sleep 300
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro QUATTRO_STOP_DAEMON
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro QUATTRO_STOP_DAEMON
!macroend
