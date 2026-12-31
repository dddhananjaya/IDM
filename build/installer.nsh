; Extra uninstall steps. Installing a newer version runs the old uninstaller
; with --updated, and must keep everything.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; Electron keeps these per user, also when the app is installed for everyone.
    SetShellVarContext current
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"

    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also remove your Rivulet download list and settings?$\r$\n$\r$\nChoose No if you may install Rivulet again. Your downloaded files stay either way." /SD IDNO IDNO keepData
      RMDir /r "$APPDATA\${PRODUCT_NAME}"
    keepData:

    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endif}
!macroend
