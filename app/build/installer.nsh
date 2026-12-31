; Custom assisted-installer page: checkboxes that seed the tray app's options
; on first launch (consumeInstallOptions in main.js reads and deletes the
; seed). Fresh setups only — when ~\.haven-proxy\config.json already exists the
; page is skipped and nothing is written, so updates/reinstalls never clobber a
; choice made in-app.
;
; The labels and defaults are a copy of OPTIONS in ../options.js (NSIS cannot
; import it): change both together. macOS and Linux have no installer page, so
; there the app's first-run screen asks the same questions.
!include LogicLib.nsh
!include nsDialogs.nsh

; The uninstaller pass never inserts our macros, so an unconditional Var would
; trip NSIS's unused-variable warning (treated as an error by electron-builder).
!ifndef BUILD_UNINSTALLER
  Var RegisterOpencodeCheckbox
  Var RegisterOpencodeState
  Var DefaultModelCheckbox
  Var DefaultModelState
  Var ExternalDirCheckbox
  Var ExternalDirState
  Var LaunchAtLoginCheckbox
  Var LaunchAtLoginState
!endif

!macro customPageAfterChangeDir
  Page custom installOptionsPageCreate installOptionsPageLeave

  Function installOptionsPageCreate
    IfFileExists "$PROFILE\.haven-proxy\config.json" 0 +2
      Abort ; existing setup — the choices live in the app's Settings now
    !insertmacro MUI_HEADER_TEXT "Options" "You can change these options later in Settings."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ; One option per 31u: a 12u checkbox and a help label of up to two lines.
    ${NSD_CreateCheckbox} 0 0u 100% 12u "&Add Haven to OpenCode"
    Pop $RegisterOpencodeCheckbox
    ${NSD_Check} $RegisterOpencodeCheckbox
    ${NSD_CreateLabel} 12u 13u -12u 16u "Haven models show in OpenCode's model list."
    Pop $0
    ${NSD_CreateCheckbox} 0 31u 100% 12u "&Use Haven as OpenCode's default model"
    Pop $DefaultModelCheckbox
    ${NSD_Check} $DefaultModelCheckbox
    ${NSD_CreateLabel} 12u 44u -12u 16u "New OpenCode sessions start with a Haven model. The proxy must be running."
    Pop $0
    ${NSD_CreateCheckbox} 0 62u 100% 12u "Ask &before OpenCode leaves the session folder"
    Pop $ExternalDirCheckbox
    ${NSD_Check} $ExternalDirCheckbox
    ${NSD_CreateLabel} 12u 75u -12u 16u "OpenCode asks before it touches files outside the session folder. This applies to all providers."
    Pop $0
    ; Off by default: starting with Windows is the user's call.
    ${NSD_CreateCheckbox} 0 93u 100% 12u "&Start Haven Proxy at sign-in"
    Pop $LaunchAtLoginCheckbox
    ${NSD_CreateLabel} 12u 106u -12u 16u "The proxy is ready after each restart of the computer."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function installOptionsPageLeave
    ${NSD_GetState} $RegisterOpencodeCheckbox $RegisterOpencodeState
    ${NSD_GetState} $DefaultModelCheckbox $DefaultModelState
    ${NSD_GetState} $ExternalDirCheckbox $ExternalDirState
    ${NSD_GetState} $LaunchAtLoginCheckbox $LaunchAtLoginState
  FunctionEnd
!macroend

!macro customInstall
  ${IfNot} ${FileExists} "$PROFILE\.haven-proxy\config.json"
    ; Empty state (page skipped, e.g. silent install) means the defaults: the
    ; OpenCode options on, start at sign-in off.
    StrCpy $0 "true"
    ${If} $RegisterOpencodeState == ${BST_UNCHECKED}
      StrCpy $0 "false"
    ${EndIf}
    StrCpy $2 "true"
    ${If} $DefaultModelState == ${BST_UNCHECKED}
      StrCpy $2 "false"
    ${EndIf}
    StrCpy $3 "true"
    ${If} $ExternalDirState == ${BST_UNCHECKED}
      StrCpy $3 "false"
    ${EndIf}
    StrCpy $4 "false"
    ${If} $LaunchAtLoginState == ${BST_CHECKED}
      StrCpy $4 "true"
    ${EndIf}
    CreateDirectory "$PROFILE\.haven-proxy"
    ClearErrors
    FileOpen $1 "$PROFILE\.haven-proxy\install-options.json" w
    ${IfNot} ${Errors}
      FileWrite $1 '{"registerOpencode": $0, "opencodeDefaultModel": $2, "opencodeExternalDirPrompt": $3, "launchAtLogin": $4}$\n'
      FileClose $1
    ${EndIf}
  ${EndIf}
!macroend
