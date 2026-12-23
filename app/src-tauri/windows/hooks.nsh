; Extra steps for the Windows installer (see bundle.windows.nsis.installerHooks).

; Installing over an older version only overwrites files, so anything the new version no longer has
; would stay behind: removed Python packages, or two versions of the same package's metadata.
; Take the old bundled Python out first. Only if it is really ours: people can choose any folder.
!macro NSIS_HOOK_PREINSTALL
  ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
  ${AndIf} ${FileExists} "$INSTDIR\python\Lib\site-packages\cadkit\*.*"
    ; The installer does this too, but only after this hook. Cancelling it leaves everything in place.
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    DetailPrint "Removing the previous version's files..."
    RMDir /r "$INSTDIR\python"
  ${EndIf}
!macroend
