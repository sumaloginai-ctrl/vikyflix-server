' VickyFlix keeper (Task Scheduler "VikyFlix-Keeper" + Startup shortcut).
' Starts the Cloudflare tunnel once, then the node server only when :5000 is
' not already listening.
' ERR-2: the old version could leave a spawned node running with no listening
' socket. The spawned PID is now verified against the port and killed if it
' does not listen in time. ASCII only.
Option Explicit

Dim sh, fso, Q, tmpT, tmpN, tmpP, strT, strNet, line
Dim bListening, psCmd, pidText, waited

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
Q = Chr(34)
tmpT = sh.ExpandEnvironmentStrings("%TEMP%") & "\vikyflix_tasklist.txt"
tmpN = sh.ExpandEnvironmentStrings("%TEMP%") & "\vikyflix_netstat.txt"
tmpP = sh.ExpandEnvironmentStrings("%TEMP%") & "\vikyflix_node_pid.txt"

' ---- Cloudflare tunnel: start only if none is already running ----
sh.Run "%COMSPEC% /c tasklist /FI " & Q & "IMAGENAME eq cloudflared.exe" & Q & " /FO CSV /NH > " & Q & tmpT & Q, 0, True
strT = ""
If fso.FileExists(tmpT) Then
  strT = fso.OpenTextFile(tmpT, 1).ReadAll
  fso.DeleteFile tmpT
End If
If InStr(1, strT, "cloudflared.exe", 1) = 0 Then
  sh.CurrentDirectory = "E:\projects\My Streaming Services\server"
  sh.Run "%COMSPEC% /c start /b cloudflared.exe tunnel run", 0, False
End If

' ---- Port already served? Then do not spawn a second node ----
If PortListening() Then WScript.Quit 0

' ---- Spawn node hidden, remember its PID ----
If fso.FileExists(tmpP) Then fso.DeleteFile tmpP
psCmd = "$ErrorActionPreference='SilentlyContinue'; $p = Start-Process -FilePath 'node.exe' -ArgumentList 'index.js' " & _
        "-WorkingDirectory 'E:\projects\My Streaming Services\server' -WindowStyle Hidden -PassThru " & _
        "-RedirectStandardOutput 'E:\projects\My Streaming Services\server\server.log' " & _
        "-RedirectStandardError 'E:\projects\My Streaming Services\server\server_err.log'; " & _
        "if ($p) { Set-Content -Path '" & tmpP & "' -Value $p.Id -Encoding ASCII }"
sh.Run "%COMSPEC% /c powershell -NoProfile -ExecutionPolicy Bypass -Command " & Q & psCmd & Q, 0, False

' ---- Wait up to 45s for a listener; kill the spawned PID if it never binds ----
waited = 0
Do While waited < 45 And Not PortListening()
  WScript.Sleep 1000
  waited = waited + 1
Loop
If Not PortListening() Then
  pidText = ""
  If fso.FileExists(tmpP) Then
    pidText = Trim(fso.OpenTextFile(tmpP, 1).ReadAll)
    fso.DeleteFile tmpP
  End If
  If pidText <> "" Then
    sh.Run "%COMSPEC% /c taskkill /PID " & pidText & " /T /F >NUL 2>&1", 0, True
  End If
End If

' True when a process is LISTENING on port 5000.
Function PortListening()
  Dim strN, nLine, bFound
  bFound = False
  sh.Run "%COMSPEC% /c netstat -ano > " & Q & tmpN & Q, 0, True
  strN = ""
  If fso.FileExists(tmpN) Then
    strN = fso.OpenTextFile(tmpN, 1).ReadAll
    fso.DeleteFile tmpN
  End If
  For Each nLine In Split(strN, vbCrLf)
    If InStr(nLine, ":5000 ") > 0 And InStr(nLine, "LISTENING") > 0 Then
      bFound = True
      Exit For
    End If
  Next
  PortListening = bFound
End Function
