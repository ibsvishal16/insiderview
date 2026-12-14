; Insiderview Desktop NSIS Custom Install Hooks
; Ensures Desktop & Start Menu shortcuts immediately display the updated Insiderview icon
; even when upgrading in-place over an older installation where Windows IconCache had cached
; an older icon under "Insiderview Desktop.exe,0".

!macro customInstall
  SetOutPath "$INSTDIR"
  ${if} ${FileExists} "$INSTDIR\resources\insiderview-icon.ico"
    ${if} ${FileExists} "$newDesktopLink"
      Delete "$newDesktopLink"
      CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\resources\insiderview-icon.ico" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    ${endIf}
    ${if} ${FileExists} "$newStartMenuLink"
      Delete "$newStartMenuLink"
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\insiderview-icon.ico" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${endIf}
    WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "DisplayIcon" "$INSTDIR\resources\insiderview-icon.ico"
  ${endIf}

  ; Flush Windows Shell Icon Cache immediately so Desktop, Start Menu & Taskbar update without reboot
  System::Call 'Shell32::SHChangeNotify(i 0x08000000, i 0x1000, i 0, i 0)'
  nsExec::ExecToLog '"$SYSDIR\ie4uinit.exe" -show'
!macroend
