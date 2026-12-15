# Some NSIS distributions only provide the x86 installer stub. The programs
# themselves are x64 and the installer always checks the operating system.
!if /FileExists "${NSISDIR}\Stubs\lzma_solid-amd64-unicode"
  Target amd64-unicode
!else
  Unicode true
!endif
!include "MUI2.nsh"
!include "x64.nsh"
Name "Safecloud"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Safecloud"
RequestExecutionLevel user
ShowInstDetails show
SetCompressor /SOLID lzma
!define MUI_ICON "Safecloud.ico"
!define MUI_UNICON "Safecloud.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\Safecloud.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch Safecloud in my browser"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!ifdef SIGN_UNINSTALLER
  !uninstfinalize 'powershell.exe -NoProfile -File "${SIGN_UNINSTALLER}" -FileToSign "%1"' = 0
!endif
Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK "Safecloud requires 64-bit Windows."
    Abort
  ${EndIf}
FunctionEnd

Section "Safecloud"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /oname=Safecloud.exe "${LAUNCHER}"
  File /oname=safecloud-client.exe "${CLIENT}"
  File /oname=safecloud-jet.exe "${JET}"
  File "Safecloud.ico"
  File "START-HERE.txt"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\Safecloud"
  CreateShortcut "$SMPROGRAMS\Safecloud\Safecloud.lnk" "$INSTDIR\Safecloud.exe" "" "$INSTDIR\Safecloud.ico"
  CreateShortcut "$SMPROGRAMS\Safecloud\Uninstall.lnk" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Safecloud" "DisplayName" "Safecloud"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Safecloud" "DisplayIcon" "$INSTDIR\Safecloud.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Safecloud" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\Safecloud\Safecloud.lnk"
  Delete "$SMPROGRAMS\Safecloud\Uninstall.lnk"
  RMDir "$SMPROGRAMS\Safecloud"
  Delete "$INSTDIR\Safecloud.exe"
  Delete "$INSTDIR\safecloud-client.exe"
  Delete "$INSTDIR\safecloud-jet.exe"
  Delete "$INSTDIR\Safecloud.ico"
  Delete "$INSTDIR\START-HERE.txt"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Safecloud"
  # User backups and settings live in a separate folder.
SectionEnd
