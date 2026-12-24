; Installer hooks (Tauri's NSIS template).
;
; `productName` is where the app is installed and how Windows knows it: its folder, its registry keys, the names of
; the shortcuts the template makes. It never changes: "Quattro" is what the app before this one is installed as, and
; an installer of that name would write over it. What the boss reads is the name in name.json, set here afterwards.

!include LogicLib.nsh
!searchparse /file "${__FILEDIR__}\..\name.json" '"name": "' SHOWN_NAME '"'

; Gives the app's shortcut in DIR the shown name. One of that name that belongs to another app (the Quattro before
; this one) is kept, as "NAME 旧版".
!macro QUATTRO_SHOW_NAME DIR
  !if "${SHOWN_NAME}" != "${PRODUCTNAME}"
    !insertmacro IsShortcutTarget "${DIR}\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      ${If} ${FileExists} "${DIR}\${SHOWN_NAME}.lnk"
        !insertmacro IsShortcutTarget "${DIR}\${SHOWN_NAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
        Pop $0
        ${If} $0 = 1
          Delete "${DIR}\${SHOWN_NAME}.lnk"
        ${Else}
          Rename "${DIR}\${SHOWN_NAME}.lnk" "${DIR}\${SHOWN_NAME} 旧版.lnk"
        ${EndIf}
      ${EndIf}
      ; (renamed, not made anew: it keeps what notifications need. If a name is taken, it stays as it was.)
      Rename "${DIR}\${PRODUCTNAME}.lnk" "${DIR}\${SHOWN_NAME}.lnk"
    ${EndIf}
  !endif
!macroend

!macro QUATTRO_FORGET_NAME DIR
  !if "${SHOWN_NAME}" != "${PRODUCTNAME}"
    !insertmacro IsShortcutTarget "${DIR}\${SHOWN_NAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "${DIR}\${SHOWN_NAME}.lnk"
      Delete "${DIR}\${SHOWN_NAME}.lnk"
    ${EndIf}
  !endif
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${SHOWN_NAME}"
  !insertmacro QUATTRO_SHOW_NAME "$SMPROGRAMS"
  !insertmacro QUATTRO_SHOW_NAME "$DESKTOP"
!macroend

; The pages say the shown name too; the last one makes the shortcut on the desktop after the hook above.
!macro NSIS_HOOK_PREFINISHPAGE
  !if "${SHOWN_NAME}" != "${PRODUCTNAME}"
    Name "${SHOWN_NAME}"
    !undef MUI_FINISHPAGE_SHOWREADME_FUNCTION
    !define MUI_FINISHPAGE_SHOWREADME_FUNCTION QuattroDesktopShortcut
    Function QuattroDesktopShortcut
      Call CreateOrUpdateDesktopShortcut
      !insertmacro QUATTRO_SHOW_NAME "$DESKTOP"
    FunctionEnd
  !endif
!macroend

; The core runs from its own copy in the data folder, so it would go on for good without an app to stop it. (An
; update leaves it alone: the new app takes over from it.) What members were doing goes on once a core is back.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    nsExec::Exec `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "try { $$dir = $$env:QUATTRO_FORUM_HOME; if (-not $$dir) { $$dir = Join-Path $$env:USERPROFILE '.quattro-forum' }; $$core = Get-Content -Raw (Join-Path $$dir 'core.json') | ConvertFrom-Json; Invoke-RestMethod -Method Post -Uri ($$core.url + '/stop') -Headers @{ authorization = 'Bearer ' + $$core.token } -TimeoutSec 5 | Out-Null } catch {}"`
    Pop $0
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro QUATTRO_FORGET_NAME "$SMPROGRAMS"
    !insertmacro QUATTRO_FORGET_NAME "$DESKTOP"
  ${EndIf}
!macroend
