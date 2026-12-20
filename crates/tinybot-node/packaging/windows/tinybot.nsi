; Per-user NSIS installer for the unsigned Windows preview of tinyBot.
;
; The package script fills in the four @@ placeholders. The installer runs at
; the signed-in user's level (never elevated, never a Windows service), installs
; under %LOCALAPPDATA%\Programs\tinyBot and bundles the pinned cua-driver.
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"

!define PRODUCT_NAME "tinyBot"
!define PRODUCT_PUBLISHER "tinyBot"
!define PRODUCT_VERSION "@@VERSION@@"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\tinyBot"
!define APP_KEY "Software\tinyBot"

Name "${PRODUCT_NAME}"
OutFile "@@OUTFILE@@"
InstallDir "$LOCALAPPDATA\Programs\tinyBot"
InstallDirRegKey HKCU "${APP_KEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetShellVarContext current

VIProductVersion "@@VERSION@@.0"
VIAddVersionKey "ProductName" "${PRODUCT_NAME}"
VIAddVersionKey "CompanyName" "${PRODUCT_PUBLISHER}"
VIAddVersionKey "FileDescription" "tinyBot desktop node installer"
VIAddVersionKey "FileVersion" "@@VERSION@@"
VIAddVersionKey "ProductVersion" "@@VERSION@@"

!define MUI_ABORTWARNING
!define MUI_ICON "@@ICON@@"
!define MUI_UNICON "@@ICON@@"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Install"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File "@@STAGE@@\tinyBot.exe"
  File "@@STAGE@@\cua-driver.exe"
  File "@@STAGE@@\cua_driver_sdk.dll"
  File "@@STAGE@@\cua-cursor-theme.exe"
  File "@@STAGE@@\THIRD_PARTY_NOTICES.md"
  File "@@STAGE@@\cua-driver-LICENSE"
  File "@@STAGE@@\cua-driver-THIRD_PARTY_NOTICES.md"
  File "@@STAGE@@\FONT-LICENSE.txt"

  WriteUninstaller "$INSTDIR\uninstall.exe"

  CreateDirectory "$SMPROGRAMS\tinyBot"
  CreateShortcut "$SMPROGRAMS\tinyBot\tinyBot.lnk" "$INSTDIR\tinyBot.exe"
  CreateShortcut "$SMPROGRAMS\tinyBot\Uninstall tinyBot.lnk" "$INSTDIR\uninstall.exe"

  WriteRegStr HKCU "${APP_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "${PRODUCT_PUBLISHER}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\tinyBot.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "EstimatedSize" "$0"
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\tinyBot\tinyBot.lnk"
  Delete "$SMPROGRAMS\tinyBot\Uninstall tinyBot.lnk"
  RMDir "$SMPROGRAMS\tinyBot"

  Delete "$INSTDIR\tinyBot.exe"
  Delete "$INSTDIR\cua-driver.exe"
  Delete "$INSTDIR\cua_driver_sdk.dll"
  Delete "$INSTDIR\cua-cursor-theme.exe"
  Delete "$INSTDIR\THIRD_PARTY_NOTICES.md"
  Delete "$INSTDIR\cua-driver-LICENSE"
  Delete "$INSTDIR\cua-driver-THIRD_PARTY_NOTICES.md"
  Delete "$INSTDIR\FONT-LICENSE.txt"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"

  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  DeleteRegKey HKCU "${APP_KEY}"
SectionEnd
