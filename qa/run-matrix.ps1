# MovieFlix QA matrix runner - one command, the whole docs/verification.md S18 gate.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File qa\run-matrix.ps1                 # quick (default)
#   powershell -ExecutionPolicy Bypass -File qa\run-matrix.ps1 -Suite full     # everything incl. perf + tv audits
#   powershell -ExecutionPolicy Bypass -File qa\run-matrix.ps1 -Title "Drones" # play-trace title (default: Drones)
#
# Exit code 0 = every suite PASSED; 1 = at least one FAILED (see summary table).
# Each suite's tail is kept in $env:TEMP\qa-matrix\<suite>.log for evidence.
param(
  [ValidateSet('quick', 'full')][string]$Suite = 'quick',
  [string]$Title = 'Drones',
  [string]$BaseUrl = 'http://localhost:5000'
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot          # repo root (qa/ is one level down)
Set-Location $root
$logDir = Join-Path $env:TEMP 'qa-matrix'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

# ---- suite definitions (verification.md S18 rows) ----
$suites = @(
  @{ id = 'health';        cmd = @('curl.exe','-s','-o','NUL','-w','%{http_code}','--max-time','10',"$BaseUrl/api/health"); expect = '200'; kind = 'http' }
  @{ id = 'catalog-meta';  cmd = @('curl.exe','-s','--max-time','20',"$BaseUrl/api/moviebox/catalog/meta"); expect = 'totalAbove60000'; kind = 'json' }
  @{ id = 'flows-desktop';    cmd = @('node','qa/flows.mjs','desktop','1280','900','1','0'); expect = '28/28 PASS'; kind = 'suite' }
  @{ id = 'flows-mobile';     cmd = @('node','qa/flows.mjs','mobile','360','800','3','1');   expect = '28/28 PASS'; kind = 'suite' }
  @{ id = 'ui-audit-mobile-dark';  cmd = @('node','qa/ui-audit.mjs','mobile','360','800','3','1','dark');  expect = '0 spills/truncated/small/broken/console'; kind = 'suite' }
  @{ id = 'ui-audit-mobile-light'; cmd = @('node','qa/ui-audit.mjs','mobile','360','800','3','1','light'); expect = '0 spills/truncated/small/broken/console'; kind = 'suite' }
  @{ id = 'play-trace';    cmd = @('node','qa/play-trace.mjs',$Title); expect = 'video playing'; kind = 'suite' }
  @{ id = 'security-probe';cmd = @('node','qa/security-probe.cjs',$BaseUrl); expect = 'every case ok'; kind = 'suite' }
  @{ id = 'catalog-parity-offline'; cmd = @('node','qa/catalog-parity.mjs','offline'); expect = 'IDENTICAL'; kind = 'suite' }
  @{ id = 'content-filter-parity';  cmd = @('node','qa/content-filter-parity.mjs'); expect = 'IDENTICAL'; kind = 'suite' }
  @{ id = 'lookup-parity';  cmd = @('node','qa/lookup-parity.mjs'); expect = 'IDENTICAL'; kind = 'suite' }
  @{ id = 'compat-scan';   cmd = @('node','qa/tools/compat-scan.mjs','web/dist/assets'); expect = 'PASS'; kind = 'suite' }
  @{ id = 'compat-selftest';cmd = @('node','qa/tools/compat-scan.selftest.mjs'); expect = 'PASS'; kind = 'suite' }
  @{ id = 'fs-sync-scan';   cmd = @('node','qa/tools/fs-sync-scan.mjs','server'); expect = 'FS SYNC SCAN: PASS'; kind = 'suite' }
)
if ($Suite -eq 'full') {
  $suites += @(
    @{ id = 'ui-audit-desktop-dark';  cmd = @('node','qa/ui-audit.mjs','desktop','1280','900','1','0','dark');  expect = '0 issues'; kind = 'suite' }
    @{ id = 'ui-audit-desktop-light'; cmd = @('node','qa/ui-audit.mjs','desktop','1280','900','1','0','light'); expect = '0 issues'; kind = 'suite' }
    @{ id = 'ui-audit-tv-dark';       cmd = @('node','qa/ui-audit.mjs','tv','1920','1080','1','0','dark');      expect = '0 issues'; kind = 'suite' }
    @{ id = 'ui-audit-tv-light';      cmd = @('node','qa/ui-audit.mjs','tv','1920','1080','1','0','light');     expect = '0 issues'; kind = 'suite' }
    @{ id = 'perf-cold';              cmd = @('node','qa/perf.mjs','mobile','dark','cold'); expect = 'budget printed'; kind = 'suite' }
    @{ id = 'perf-warm';              cmd = @('node','qa/perf.mjs','mobile','dark','warm'); expect = 'budget printed'; kind = 'suite' }
    @{ id = 'catalog-parity-live';    cmd = @('node','qa/catalog-parity.mjs','live'); expect = 'IDENTICAL'; kind = 'suite' }
  )
}

# ---- preflight ----
if (-not (Test-Path 'web\dist\index.html')) {
  Write-Output 'PREFLIGHT FAIL: web/dist/index.html missing - run `cd web; npm run build` first.'
  exit 1
}

$results = @()
$totalStart = Get-Date

foreach ($s in $suites) {
  $t0 = Get-Date
  $log = Join-Path $logDir ($s.id + '.log')
  $tail = ''
  $ok = $false
  try {
    if ($s.kind -eq 'http') {
      $code = & $s.cmd[0] @($s.cmd | Select-Object -Skip 1) 2>$null
      $tail = "http=$code"
      $ok = ($code -eq $s.expect)
    }
    elseif ($s.kind -eq 'json') {
      $json = (& $s.cmd[0] @($s.cmd | Select-Object -Skip 1) 2>$null) | Out-String
      try { $m = $json | ConvertFrom-Json; $tail = "total=$($m.total)" } catch { $tail = $json.Substring(0,[Math]::Min(80,$json.Length)) }
      $ok = ($m.total -gt 60000)
    }
    else {
      $out = & $s.cmd[0] @($s.cmd | Select-Object -Skip 1) 2>&1
      $code = $LASTEXITCODE
      $text = ($out | Out-String)
      $tail = ($text -split "`r?`n" | Where-Object { $_ -match '\S' } | Select-Object -Last 4) -join ' | '
      $tail = $tail.Substring(0, [Math]::Min(200, $tail.Length))
      $text | Out-File -FilePath $log -Encoding utf8
      # Belt and braces (2026-12-11): flows.mjs once exited 0 while printing
      # "26 passed, 2 failed" - the exit code alone cannot be trusted.
      $failLine = ($text -split "`r?`n" | Where-Object { $_ -match '^\s*FAIL\s' -or $_ -match 'passed,\s*[1-9]\d*\s+failed' -or $_ -match 'failed,\s*[1-9]\d*\s+passed' } | Select-Object -First 1)
      $ok = ($code -eq 0 -and -not $failLine)
      if ($failLine -and $ok) { $tail = "HARNESS-CAUGHT FAIL: $($failLine.Trim().Substring(0,[Math]::Min(120,$failLine.Trim().Length)))" }
    }
  } catch {
    $tail = "EXCEPTION: $($_.Exception.Message)"
    $ok = $false
  }
  $dur = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1)
  $results += [pscustomobject]@{ Suite=$s.id; Result=if ($ok) {'PASS'} else {'FAIL'}; Secs=$dur; Tail=$tail }
  Write-Output ("[{0}] {1} {2} ({3}s)" -f $results[-1].Result, $s.id, '', $dur)
}

# ---- post-run hygiene (S18 rows 10-11) ----
# mf-shots is the suites' shared screenshot scratch; mf-fps-* are fps-probe
# scratch profiles - remove both, then count any remaining mf-* dir as a leak.
try { Remove-Item (Join-Path $env:TEMP 'mf-shots') -Recurse -Force -ErrorAction SilentlyContinue } catch {}
try { Get-ChildItem $env:TEMP -Directory -Filter 'mf-fps-*' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue } catch {}
$leftover = @()
try { $leftover = Get-ChildItem $env:TEMP -Directory -Filter 'mf-*' -ErrorAction SilentlyContinue } catch {}
$leak = @()
try { $leak = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'mf-(audit|probe|flows|perf)-' } } catch {}
$hygiene = ($leftover.Count -eq 0 -and $leak.Count -eq 0)
$results += [pscustomobject]@{ Suite='hygiene(no leftover profiles/browsers)'; Result=if ($hygiene) {'PASS'} else {'FAIL'}; Secs=0; Tail="profiles=$($leftover.Count) edgeLeak=$($leak.Count)" }

# ---- summary ----
$failed = @($results | Where-Object Result -eq 'FAIL')
$total = [math]::Round(((Get-Date) - $totalStart).TotalSeconds, 0)
""
"================ QA MATRIX ($Suite) - $((Get-Date).ToString('yyyy-MM-dd HH:mm')) ================"
$results | Format-Table -AutoSize -Wrap
"SUMMARY: $($results.Count - $failed.Count)/$($results.Count) passed in ${total}s. Logs: $logDir"
if ($failed.Count) { "FAILED: " + (($failed | ForEach-Object { $_.Suite }) -join ', ') }
exit [int]($failed.Count -gt 0)
