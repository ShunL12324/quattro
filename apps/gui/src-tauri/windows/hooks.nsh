; Installer hooks (Tauri NSIS template).
;
; The daemon runs from its own copy under ~/.quattro/bin/<version>/ (see src/lib.rs), so installing
; over a running Quattro never touches it: the members' work goes on, and the new app hands over to
; its own daemon once the running turns finish. What has to go are processes started from the
; install folder itself: the app window, and daemons of versions up to 0.1.2, which ran from there.
; The window goes first, so it cannot start a daemon again in between.
!macro QUATTRO_STOP_FROM_INSTDIR
  nsExec::Exec `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$dir = '$INSTDIR\'; $$mine = { param($$names) Get-Process $$names -ErrorAction SilentlyContinue | Where-Object { $$_.Path -and $$_.Path.StartsWith($$dir, 'OrdinalIgnoreCase') } }; foreach ($$names in @('quattro-app'), @('quattro')) { & $$mine $$names | Stop-Process -Force -ErrorAction SilentlyContinue }; for ($$i = 0; $$i -lt 50 -and (& $$mine @('quattro-app', 'quattro')); $$i++) { Start-Sleep -Milliseconds 100 }"`
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro QUATTRO_STOP_FROM_INSTDIR
!macroend

; Uninstalling (also the "uninstall before installing" step of a manual upgrade): the running
; daemon is asked to hand over — it finishes its turns and exits; a newer app starts its own.
!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro QUATTRO_STOP_FROM_INSTDIR
  nsExec::Exec `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "try { Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:47821/api/handover' -TimeoutSec 2 | Out-Null } catch {}"`
!macroend
