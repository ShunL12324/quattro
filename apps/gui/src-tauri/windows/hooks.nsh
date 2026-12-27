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

!include LogicLib.nsh

; Looks (this file is included before Tauri's template sets up its pages):
; - Microsoft YaHei UI instead of the language files' SimSun, in both languages;
; - the header art on the right of the white strip, the title on the left;
; - the art (installer/, from installer/art.html) is drawn at the exact size of its slot at 100%
;   with this font (sidebar 191 × 410, header 175 × 74), so it is shown 1:1 there and scales
;   evenly at other display scales, never stretched out of shape.
; The branding line under the pages shows bundle.copyright (tauri.conf.json), not "Nullsoft".
SetFont "Microsoft YaHei UI" 9
!define MUI_HEADERIMAGE_RIGHT

!macro QUATTRO_STOP_FROM_INSTDIR
  nsExec::Exec `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$dir = '$INSTDIR\'; $$mine = { param($$names) Get-CimInstance Win32_Process | Where-Object { $$names -contains $$_.Name -and $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$dir, 'OrdinalIgnoreCase') } }; foreach ($$names in @('quattro-app.exe'), @('quattro.exe')) { & $$mine $$names | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue } }; for ($$i = 0; $$i -lt 50 -and (& $$mine @('quattro-app.exe', 'quattro.exe')); $$i++) { Start-Sleep -Milliseconds 100 }"`
!macroend

; A file still in use after that (PowerShell missing or blocked, a process that would not stop) is
; renamed into a Quattro-owned staging folder, which Windows allows for a running program, so the
; new one can be written and the install never stops on it. Only files in that folder are deleted
; on the next install or uninstall, once nothing runs them, so another program's *.old files in a
; shared install folder are never touched.
!macro QUATTRO_MOVE_ASIDE_IF_LOCKED NAME
  Push $0
  Push $1
  ${If} ${FileExists} "$INSTDIR\${NAME}"
    ClearErrors
    FileOpen $0 "$INSTDIR\${NAME}" a
    ${If} ${Errors}
      CreateDirectory "$INSTDIR\.quattro-old"
      GetTempFileName $1 "$INSTDIR\.quattro-old"
      Delete $1
      Rename "$INSTDIR\${NAME}" "$1.old"
    ${Else}
      FileClose $0
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro QUATTRO_CLEAR_OLD
  ${If} ${FileExists} "$INSTDIR\.quattro-old\*.*"
    Delete "$INSTDIR\.quattro-old\*.old"
    RMDir "$INSTDIR\.quattro-old"
  ${EndIf}
!macroend

; Started by hand over an older Quattro, the setup updates it without questions: it gives itself the
; switches the update button starts it with (/P /R /UPDATE), before the first page. Nothing installed,
; the same version or a newer one: the pages stay.
; The function is put in by the hook in front of the finish page, because the template declares its
; variables after it includes this file.
!define MUI_CUSTOMFUNCTION_GUIINIT QuattroUpdateWithoutQuestions
!macro NSIS_HOOK_PREFINISHPAGE
  Function QuattroUpdateWithoutQuestions
    ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
    ${If} $PassiveMode <> 1
    ${AndIf} $ExistingVersion != ""
    ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
      Pop $VersionCompareResult
      ${If} $VersionCompareResult = 1
        StrCpy $PassiveMode 1
        StrCpy $UpdateMode 1
        StrCpy $CMDLINE "$CMDLINE /R" ; the template looks for this one when it is done
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro QUATTRO_STOP_FROM_INSTDIR
  !insertmacro QUATTRO_CLEAR_OLD
  !insertmacro QUATTRO_MOVE_ASIDE_IF_LOCKED "quattro.exe"
  !insertmacro QUATTRO_MOVE_ASIDE_IF_LOCKED "quattro-app.exe"
!macroend

; Asks this user's running daemon (which runs from ~/.quattro/bin/) to hand over gracefully,
; reading its published port and API token and verifying ownership first. Genuine failures on our
; own daemon are surfaced to the installer log and error flag instead of being silently swallowed.
!macro QUATTRO_HANDOVER_DAEMON
  Push $0
  Push $1
  InitPluginsDir
  FileOpen $0 "$PLUGINSDIR\handover.ps1" w
  FileWrite $0 `$$h = if ($$env:QUATTRO_HOME) { $$env:QUATTRO_HOME } else { Join-Path $$env:USERPROFILE '.quattro' }$\r$\n`
  FileWrite $0 `if (-not (Test-Path -LiteralPath $$h)) { exit 0 }$\r$\n`
  FileWrite $0 `$$port = $$null$\r$\n`
  FileWrite $0 `$$dj = Join-Path $$h 'daemon.json'$\r$\n`
  FileWrite $0 `if (Test-Path -LiteralPath $$dj) { try { $$p = [int]((Get-Content -LiteralPath $$dj -Raw | ConvertFrom-Json).port); if ($$p -ge 1 -and $$p -le 65535) { $$port = $$p } } catch {} }$\r$\n`
  FileWrite $0 `if (-not $$port) { if (Test-Path -LiteralPath (Join-Path $$h 'quattro.db')) { $$p = 0; if ($$env:QUATTRO_PORT -and [int]::TryParse($$env:QUATTRO_PORT, [ref]$$p) -and $$p -ge 1 -and $$p -le 65535) { $$port = $$p } else { $$port = 47821 } } else { exit 0 } }$\r$\n`
  FileWrite $0 `try { $$health = Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:$$port/api/health" -TimeoutSec 2 } catch { exit 0 }$\r$\n`
  FileWrite $0 `if (-not $$health -or $$health.ok -ne $$true) { exit 0 }$\r$\n`
  FileWrite $0 `$$norm = { param($$p) $$s = ([string]$$p -replace '^\\\\\?\\UNC\\', '\\' -replace '^\\\\\?\\', '').TrimEnd('\', '/'); try { (New-Object -ComObject Scripting.FileSystemObject).GetFolder($$s).Path.TrimEnd('\') } catch { [System.IO.Path]::GetFullPath($$s).TrimEnd('\') } }$\r$\n`
  FileWrite $0 `$$hasHome = [bool]($$health.PSObject.Properties['home'] -and $$health.home)$\r$\n`
  FileWrite $0 `if ($$hasHome -and ((& $$norm $$health.home) -ine (& $$norm $$h))) { exit 0 }$\r$\n`
  FileWrite $0 `$$headers = @{}$\r$\n`
  FileWrite $0 `$$tf = Join-Path $$h 'token'$\r$\n`
  FileWrite $0 `if (Test-Path -LiteralPath $$tf) { $$t = Get-Content -LiteralPath $$tf -Raw -ErrorAction SilentlyContinue; if ($$t) { $$t = $$t.Trim() }; if ($$t) { $$headers['Authorization'] = "Bearer $$t" } }$\r$\n`
  FileWrite $0 `try { Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$$port/api/handover" -Headers $$headers -TimeoutSec 5 | Out-Null } catch {$\r$\n`
  FileWrite $0 `  $$code = $$null; try { $$code = [int]$$_.Exception.Response.StatusCode } catch {}$\r$\n`
  FileWrite $0 `  if (-not $$hasHome -and $$code -eq 401) { exit 0 }$\r$\n`
  FileWrite $0 `  [Console]::Error.WriteLine($$_.Exception.Message); exit 1 }$\r$\n`
  FileClose $0
  ClearErrors
  nsExec::ExecToStack `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\handover.ps1"`
  Pop $0
  Pop $1
  ${If} $0 != 0
    DetailPrint "quattro: daemon handover failed (exit $0): $1"
    SetErrors
  ${EndIf}
  Pop $1
  Pop $0
!macroend

; Uninstalling (also the "uninstall before installing" step of a manual upgrade): the running
; daemon is asked to hand over — it finishes its turns and exits; a newer app starts its own.
!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro QUATTRO_STOP_FROM_INSTDIR
  !insertmacro QUATTRO_CLEAR_OLD
  ; what a click on a notification starts (src/notify_windows.rs; the app writes it again at its start)
  DeleteRegKey HKCU "Software\Classes\CLSID\{3B0C7F52-6D1E-4F0A-9A57-C2E84D91B6A3}"
  !insertmacro QUATTRO_HANDOVER_DAEMON
!macroend
