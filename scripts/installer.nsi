Unicode True
!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "Insiderview Desktop"
OutFile "..\release\Insiderview-Desktop-Setup-0.1.0.exe"
InstallDir "$LOCALAPPDATA\Programs\Insiderview Desktop"
RequestExecutionLevel user
SetCompressor /SOLID lzma

VIProductVersion "0.1.0.0"
VIAddVersionKey "ProductName" "Insiderview Desktop"
VIAddVersionKey "CompanyName" "Insiderview Technologies"
VIAddVersionKey "LegalCopyright" "Copyright (C) 2026 Insiderview Technologies"
VIAddVersionKey "FileDescription" "Insiderview Desktop Setup"
VIAddVersionKey "FileVersion" "0.1.0.0"
VIAddVersionKey "ProductVersion" "0.1.0.0"

!define MUI_ABORTWARNING
; Use NSIS defaults unless a portable build-specific icon is supplied.
!ifdef MUI_ICON_PATH
  !define MUI_ICON "${MUI_ICON_PATH}"
!endif
!ifdef MUI_UNICON_PATH
  !define MUI_UNICON "${MUI_UNICON_PATH}"
!endif

; Pages
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\Insiderview Desktop.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch Insiderview Desktop"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Section "Install"
  SetOutPath "$INSTDIR"
  File /r "..\release\win-unpacked\*.*"

  ; Create shortcuts
  CreateDirectory "$SMPROGRAMS\Insiderview Desktop"
  CreateShortcut "$SMPROGRAMS\Insiderview Desktop\Insiderview Desktop.lnk" "$INSTDIR\Insiderview Desktop.exe"
  CreateShortcut "$SMPROGRAMS\Insiderview Desktop\Uninstall.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\Insiderview Desktop.lnk" "$INSTDIR\Insiderview Desktop.exe"

  ; Create uninstaller
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; Add to Windows Add/Remove Programs
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\InsiderviewDesktop" "DisplayName" "Insiderview Desktop"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\InsiderviewDesktop" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\InsiderviewDesktop" "DisplayIcon" '"$INSTDIR\Insiderview Desktop.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\InsiderviewDesktop" "Publisher" "Insiderview Technologies"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\InsiderviewDesktop" "DisplayVersion" "0.1.0"
SectionEnd

Section "Uninstall"
  RMDir /r "$INSTDIR"
  RMDir /r "$SMPROGRAMS\Insiderview Desktop"
  Delete "$DESKTOP\Insiderview Desktop.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\InsiderviewDesktop"
SectionEnd
