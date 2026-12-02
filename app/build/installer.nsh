; Custom assisted-installer page: checkboxes that seed the tray app's
; OpenCode settings on first launch (consumeInstallOptions in
; main.js reads and deletes the seed). Fresh setups only — when
; ~\.haven-proxy\config.json already exists the page is skipped and nothing
; is written, so updates/reinstalls never clobber a choice made in-app.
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
!endif

!macro customPageAfterChangeDir
  Page custom registerOpencodePageCreate registerOpencodePageLeave

  Function registerOpencodePageCreate
    IfFileExists "$PROFILE\.haven-proxy\config.json" 0 +2
      Abort ; existing setup — the choice lives in the tray menu now
    !insertmacro MUI_HEADER_TEXT "OpenCode integration" "Make Haven models available in OpenCode."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateCheckbox} 0 0u 100% 12u "&Add Haven as a provider in OpenCode (recommended)"
    Pop $RegisterOpencodeCheckbox
    ${NSD_Check} $RegisterOpencodeCheckbox
    ${NSD_CreateLabel} 0 14u 100% 24u "Haven models then show up in OpenCode automatically. You can change this anytime from the tray menu."
    Pop $0
    ${NSD_CreateCheckbox} 0 44u 100% 12u "&Use Haven as the default model in OpenCode (recommended)"
    Pop $DefaultModelCheckbox
    ${NSD_Check} $DefaultModelCheckbox
    ${NSD_CreateLabel} 0 58u 100% 24u "Changes OpenCode's default model so your first prompt is fast. You can change this anytime from the tray menu."
    Pop $0
    ${NSD_CreateCheckbox} 0 88u 100% 12u "Ask &before OpenCode reads or changes files outside the session folder (recommended)"
    Pop $ExternalDirCheckbox
    ${NSD_Check} $ExternalDirCheckbox
    ${NSD_CreateLabel} 0 102u 100% 24u "Applies to all OpenCode providers, not only Haven. You can change this anytime from the tray menu."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function registerOpencodePageLeave
    ${NSD_GetState} $RegisterOpencodeCheckbox $RegisterOpencodeState
    ${NSD_GetState} $DefaultModelCheckbox $DefaultModelState
    ${NSD_GetState} $ExternalDirCheckbox $ExternalDirState
  FunctionEnd
!macroend

!macro customInstall
  ${IfNot} ${FileExists} "$PROFILE\.haven-proxy\config.json"
    ; Empty state (page skipped, e.g. silent install) defaults to enabling all.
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
    CreateDirectory "$PROFILE\.haven-proxy"
    ClearErrors
    FileOpen $1 "$PROFILE\.haven-proxy\install-options.json" w
    ${IfNot} ${Errors}
      FileWrite $1 '{"registerOpencode": $0, "opencodeDefaultModel": $2, "opencodeExternalDirPrompt": $3}$\n'
      FileClose $1
    ${EndIf}
  ${EndIf}
!macroend
