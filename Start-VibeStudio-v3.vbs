Option Explicit
Dim fso, sh, rootDir, desktopDir, electronExe, ps1Path, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
rootDir = fso.GetParentFolderName(WScript.ScriptFullName)
desktopDir = fso.BuildPath(rootDir, "desktop")
electronExe = fso.BuildPath(desktopDir, "node_modules\electron\dist\electron.exe")
If fso.FileExists(electronExe) Then
  sh.CurrentDirectory = desktopDir
  cmd = Chr(34) & electronExe & Chr(34) & " " & Chr(34) & desktopDir & Chr(34)
  sh.Run cmd, 0, False
Else
  ps1Path = fso.BuildPath(rootDir, "Start-VibeStudio-v3.ps1")
  cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & ps1Path & Chr(34)
  sh.Run cmd, 0, False
End If
