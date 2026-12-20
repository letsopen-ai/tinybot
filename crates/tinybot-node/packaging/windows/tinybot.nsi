; Per-user NSIS installer for the unsigned Windows preview of tinybots.
;
; The package script fills in the four @@ placeholders. The installer runs at
; the signed-in user's level (never elevated, never a Windows service), installs
; under %LOCALAPPDATA%\Programs\tinyBot and bundles the pinned cua-driver.
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"

!define PRODUCT_NAME "tinybots"
!define PRODUCT_PUBLISHER "tinybots"
!define PRODUCT_VERSION "@@VERSION@@"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\tinyBot"
!define APP_KEY "Software\tinyBot"
!define RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"

Name "${PRODUCT_NAME}"
OutFile "@@OUTFILE@@"
InstallDir "$LOCALAPPDATA\Programs\tinyBot"
InstallDirRegKey HKCU "${APP_KEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma

VIProductVersion "@@VERSION@@.0"
VIAddVersionKey "ProductName" "${PRODUCT_NAME}"
VIAddVersionKey "CompanyName" "${PRODUCT_PUBLISHER}"
VIAddVersionKey "FileDescription" "tinybots desktop node installer"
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

; Asks a running tinyBot to quit cleanly, then ends it if it did not. The
; bundled cua-driver exits with its parent liveness pipe. Runs before files are
; replaced, including in silent mode (/S).
Function StopTinyBot
  IfFileExists "$INSTDIR\tinyBot.exe" 0 stop_done
  DetailPrint "Asking a running tinybots to quit"
  ExecWait '"$INSTDIR\tinyBot.exe" --request-quit'
  Sleep 1500
  nsExec::Exec 'taskkill /IM tinyBot.exe /F'
  Pop $0
  Sleep 1000
stop_done:
FunctionEnd

; The uninstaller is its own program; it uses the same steps with un.* names.
Function un.StopTinyBot
  IfFileExists "$INSTDIR\tinyBot.exe" 0 un.stop_done
  DetailPrint "Asking a running tinybots to quit"
  ExecWait '"$INSTDIR\tinyBot.exe" --request-quit'
  Sleep 1500
  nsExec::Exec 'taskkill /IM tinyBot.exe /F'
  Pop $0
  Sleep 1000
un.stop_done:
FunctionEnd

Function .onInit
  Call StopTinyBot
  ; Fail plainly instead of half replacing a locked program.
  IfFileExists "$INSTDIR\tinyBot.exe" 0 install_ready
  ClearErrors
  FileOpen $0 "$INSTDIR\tinyBot.exe" a
  IfErrors 0 install_unlocked
  IfSilent install_silent_failure
  MessageBox MB_ICONSTOP|MB_OK "tinybots is still running, so its program files cannot be replaced. Quit tinybots from the tray and run this installer again."
  SetErrorLevel 3
  Abort
install_silent_failure:
  DetailPrint "tinybots is still running, so its program files cannot be replaced. Quit tinybots from the tray and run this installer again."
  SetErrorLevel 3
  Abort
install_unlocked:
  FileClose $0
install_ready:
FunctionEnd

Function un.onInit
  ReadRegStr $INSTDIR HKCU "${APP_KEY}" "InstallDir"
  Call un.StopTinyBot
FunctionEnd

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

  CreateDirectory "$SMPROGRAMS\tinybots"
  CreateShortcut "$SMPROGRAMS\tinybots\tinybots.lnk" "$INSTDIR\tinyBot.exe"
  CreateShortcut "$SMPROGRAMS\tinybots\Uninstall tinybots.lnk" "$INSTDIR\uninstall.exe"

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
  Delete "$SMPROGRAMS\tinybots\tinybots.lnk"
  Delete "$SMPROGRAMS\tinybots\Uninstall tinybots.lnk"
  RMDir "$SMPROGRAMS\tinybots"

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

  ; Remove the start-at-login Run value the app may have written. Settings,
  ; the audit log and the pairing key are deliberately left in place.
  DeleteRegValue HKCU "${RUN_KEY}" "tinyBot"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  DeleteRegKey HKCU "${APP_KEY}"
SectionEnd
