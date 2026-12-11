# Live verification: IP capture active on :5000 and through the Cloudflare tunnel
$ErrorActionPreference = 'Continue'
Set-Location 'E:\projects\My Streaming Services\server'

$bodyPath = Join-Path $env:TEMP 'act-body.json'
@'
{"events":[{"type":"app_open","platform":"web","device":"Test / Probe","appVersion":"selftest","installId":"vf-selftest-0001"}]}
'@ | Out-File -FilePath $bodyPath -Encoding ascii

Write-Output '--- direct to :5000 (expect ip 127.0.0.1) ---'
$c1 = curl.exe -s -o NUL -w '%{http_code}' --max-time 10 -X POST -H 'Content-Type: application/json' --data-binary "@$bodyPath" http://localhost:5000/api/activity/events
Write-Output "http=$c1"

Write-Output '--- through vikyflix.uk / Cloudflare (expect real public IP) ---'
$c2 = curl.exe -s -o NUL -w '%{http_code}' --max-time 30 -X POST -H 'Content-Type: application/json' --data-binary "@$bodyPath" https://vikyflix.uk/api/activity/events
Write-Output "http=$c2"

Start-Sleep -Seconds 3
Write-Output '--- stored rows (live log) ---'
Get-Content 'logs\activity-2026-12-10.jsonl' -Tail 4 -Encoding UTF8 | Where-Object { $_ -match 'selftest' }
