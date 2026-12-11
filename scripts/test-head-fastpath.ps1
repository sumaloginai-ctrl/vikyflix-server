# Verify the HEAD fast-path fix on a temp instance (port 5059)
$ErrorActionPreference = 'Stop'
Set-Location 'E:\projects\My Streaming Services\server'

$raw = Get-Content 'cache\moviebox_cache.json' -Raw -Encoding UTF8
$liveId = [regex]::Matches($raw, '"id":"(mb_[0-9]+)"') | Select-Object -Skip 200 -First 1 | ForEach-Object { $_.Groups[1].Value }
$deadId = 'mb_8518362317992743664'   # known-dead title (ERR-5 evidence)
Write-Output "liveId=$liveId deadId=$deadId"

$env:PORT = '5059'
$node = 'C:\Program Files\nodejs\node.exe'
$p = Start-Process -FilePath $node -ArgumentList 'index.js' -WorkingDirectory (Get-Location).Path -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $env:TEMP 'srv5059.out') -RedirectStandardError (Join-Path $env:TEMP 'srv5059.err')
Write-Output "started PID=$($p.Id)"
$ok = $false
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Seconds 2
  $c = curl.exe -s -o NUL -w '%{http_code}' --max-time 5 http://127.0.0.1:5059/api/health
  if ($c -eq '200') { $ok = $true; break }
}
Write-Output "healthy=$ok"
if ($ok) {
  Write-Output '--- 1) COLD probe HEAD (unknown cache -> must be FAST 200) ---'
  $r1 = curl.exe -s -o NUL -I --max-time 15 -w 'http=%{http_code} time=%{time_total}s' "http://127.0.0.1:5059/api/moviebox/stream/$liveId"
  Write-Output "cold_head: $r1"

  Write-Output '--- 2) REAL play: GET with Range (pays the resolve ONCE, like the old flow) ---'
  $r2 = curl.exe -s -o NUL --max-time 40 -H 'Range: bytes=0-1023' -w 'http=%{http_code} time=%{time_total}s' "http://127.0.0.1:5059/api/moviebox/stream/$liveId"
  Write-Output "play_get : $r2"

  Write-Output '--- 3) WARM probe HEAD (resolve now cached -> fast 200) ---'
  $r3 = curl.exe -s -o NUL -I --max-time 15 -w 'http=%{http_code} time=%{time_total}s' "http://127.0.0.1:5059/api/moviebox/stream/$liveId"
  Write-Output "warm_head: $r3"

  Write-Output '--- 4) DEAD title: GET first (creates negative cache) then HEAD probe ---'
  $r4 = curl.exe -s -o NUL --max-time 40 -w 'http=%{http_code} time=%{time_total}s' "http://127.0.0.1:5059/api/moviebox/stream/$deadId"
  Write-Output "dead_get : $r4"
  $r5 = curl.exe -s -o NUL -I --max-time 15 -w 'http=%{http_code} time=%{time_total}s' "http://127.0.0.1:5059/api/moviebox/stream/$deadId"
  Write-Output "dead_head: $r5"

  Write-Output '--- 5) normal playback still works end-to-end (GET after probe) ---'
  $r6 = curl.exe -s -o NUL --max-time 40 -H 'Range: bytes=0-65535' -w 'http=%{http_code} time=%{time_total}s size=%{size_download}' "http://127.0.0.1:5059/api/moviebox/stream/$liveId"
  Write-Output "replay_get: $r6"
}
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Write-Output 'stopped test instance'
