# IP-capture verification for server/activity.js (runs a temp instance on 5058)
$ErrorActionPreference = 'Stop'
Set-Location 'E:\projects\My Streaming Services\server'

$bodyPath = Join-Path $env:TEMP 'act-body.json'
@'
{"events":[{"type":"app_open","platform":"web","device":"Test / Probe","appVersion":"selftest","installId":"vf-selftest-0001","ip":"1.2.3.4 FAKE"}]}
'@ | Out-File -FilePath $bodyPath -Encoding ascii

$env:PORT = '5058'
$node = 'C:\Program Files\nodejs\node.exe'
$p = Start-Process -FilePath $node -ArgumentList 'index.js' -WorkingDirectory (Get-Location).Path -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $env:TEMP 'srv5058d.out') -RedirectStandardError (Join-Path $env:TEMP 'srv5058d.err')
Write-Output "started PID=$($p.Id)"

$ok = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 2
  $c = curl.exe -s -o NUL -w '%{http_code}' --max-time 5 http://127.0.0.1:5058/api/health
  if ($c -eq '200') { $ok = $true; break }
}
Write-Output "healthy=$ok"

if ($ok) {
  $c1 = curl.exe -s -o NUL -w '%{http_code}' --max-time 10 -X POST -H 'Content-Type: application/json' -H 'CF-Connecting-IP: 203.0.113.77' --data-binary "@$bodyPath" http://127.0.0.1:5058/api/activity/events
  Write-Output "case1 CF-Connecting-IP -> $c1"
  $c2 = curl.exe -s -o NUL -w '%{http_code}' --max-time 10 -X POST -H 'Content-Type: application/json' -H 'X-Forwarded-For: 198.51.100.42' --data-binary "@$bodyPath" http://127.0.0.1:5058/api/activity/events
  Write-Output "case2 X-Forwarded-For -> $c2"
  $c3 = curl.exe -s -o NUL -w '%{http_code}' --max-time 10 -X POST -H 'Content-Type: application/json' --data-binary "@$bodyPath" http://127.0.0.1:5058/api/activity/events
  Write-Output "case3 direct socket -> $c3"

  Start-Sleep -Seconds 2
  Write-Output '--- stored rows ---'
  Get-Content 'logs\activity-2026-12-10.jsonl' -Tail 5 -Encoding UTF8 | Where-Object { $_ -match 'selftest' }
}

Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Write-Output 'stopped test instance'
