; Installer hooks (Tauri NSIS template).
;
; The daemon runs from its own copy under ~/.quattro/bin/<version>/ (see src/lib.rs), so installing
; over a running Quattro never touches it: the members' work goes on, and the new app hands over to
; its own daemon once the running turns finish. What has to go are processes started from the
; install folder itself: the app window, and daemons of versions up to 0.1.2, which ran from there.
; The window goes first, so it cannot start a daemon again in between.
;
; The installer is a 32-bit process, so this PowerShell is 32-bit too: Get-Process can't read a
; 64-bit process's path (it comes back empty), so processes are matched by their CIM
; ExecutablePath, which can.
!macro QUATTRO_STOP_FROM_INSTDIR
  nsExec::Exec `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$dir = '$INSTDIR\'; $$mine = { param($$names) Get-CimInstance Win32_Process | Where-Object { $$names -contains $$_.Name -and $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$dir, 'OrdinalIgnoreCase') } }; foreach ($$names in @('quattro-app.exe'), @('quattro.exe')) { & $$mine $$names | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue } }; for ($$i = 0; $$i -lt 50 -and (& $$mine @('quattro-app.exe', 'quattro.exe')); $$i++) { Start-Sleep -Milliseconds 100 }"`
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
