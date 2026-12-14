; Insiderview Desktop NSIS Custom Install Hooks
; 1. Pre-install upgrade guard: removes legacy @capacitor Android build artifacts
;    from older installations (<= 0.2.0-beta.16) BEFORE electron-builder's
;    uninstallOldVersion invokes the old uninstaller. Without this cleanup,
;    older uninstallers fail inside un.atomicRMDir due to Windows MAX_PATH
;    (260 char) overflow when moving deep @capacitor paths into
;    $PLUGINSDIR\old-install, causing NSIS to show the misleading
;    "Insiderview Desktop cannot be closed" retry dialog.
;    Also ensures any lingering Insiderview Desktop.exe process exits cleanly
;    in assisted per-machine upgrades (where UAC inner instances skip CHECK_APP_RUNNING).
; 2. Post-install shortcut & icon cache refresh: ensures Desktop & Start Menu
;    shortcuts immediately display the updated Insiderview icon even when
;    upgrading in-place over an older installation where Windows IconCache
;    had cached an older icon under "Insiderview Desktop.exe,0".

!ifndef BUILD_UNINSTALLER
  !macro removeLegacyCapacitorDir TARGET_DIR
    ${if} "${TARGET_DIR}" != ""
      ${if} ${FileExists} "${TARGET_DIR}\resources\app.asar.unpacked\node_modules\@capacitor\*.*"
        DetailPrint "Removing legacy mobile build artifacts prior to upgrade..."
        nsExec::ExecToLog '"$SYSDIR\cmd.exe" /C rd /s /q "\\?\${TARGET_DIR}\resources\app.asar.unpacked\node_modules\@capacitor"'
        Pop $R9
        RMDir /r "${TARGET_DIR}\resources\app.asar.unpacked\node_modules\@capacitor"
        ClearErrors
      ${endIf}
    ${endIf}
  !macroend

  !macro customHeader
    Section "-PreInstallCleanup"
      ; In silent per-machine mode, let Section "install" elevate via UAC first;
      ; the elevated inner instance will perform cleanup with admin privileges.
      !ifndef INSTALL_MODE_PER_ALL_USERS
        !ifndef ONE_CLICK
          ${if} $hasPerMachineInstallation == "1"
          ${andIf} ${Silent}
          ${andIfNot} ${UAC_IsAdmin}
            Goto donePreInstallCleanup
          ${endIf}
        !endif
      !endif

      ; Ensure any lingering Insiderview Desktop.exe instance closes cleanly
      ; before old-uninstaller.exe attempts atomic directory replacement.
      ; Never use /T with taskkill so detached installer instances stay intact.
      nsExec::Exec '"$SYSDIR\cmd.exe" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""'
      Pop $R9
      ${if} $R9 == 0
        DetailPrint "Waiting for ${PRODUCT_NAME} to close..."
        nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}"'
        Pop $R9
        Sleep 1500
        nsExec::Exec '"$SYSDIR\cmd.exe" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""'
        Pop $R9
        ${if} $R9 == 0
          nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}"'
          Pop $R9
          Sleep 800
        ${endIf}
      ${endIf}
      ClearErrors

      ; Remove legacy @capacitor unpacked folder from existing install location(s)
      ; before uninstallOldVersion runs old-uninstaller.exe.
      !insertmacro removeLegacyCapacitorDir "$INSTDIR"

      ReadRegStr $R8 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${if} $R8 != ""
      ${andIf} $R8 != "$INSTDIR"
        !insertmacro removeLegacyCapacitorDir "$R8"
      ${endIf}

      ${if} $installMode == "all"
        ReadRegStr $R7 HKEY_CURRENT_USER "${INSTALL_REGISTRY_KEY}" InstallLocation
        ${if} $R7 != ""
        ${andIf} $R7 != "$INSTDIR"
        ${andIf} $R7 != "$R8"
          !insertmacro removeLegacyCapacitorDir "$R7"
        ${endIf}
      ${endIf}

      donePreInstallCleanup:
      ClearErrors
    SectionEnd
  !macroend
!endif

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
