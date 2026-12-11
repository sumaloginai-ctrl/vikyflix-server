# Builds the "who runs which app/web version" report from app_open events.
#
# Console: one row per install - device, platform, app version, version code,
# opens, first/last seen in IST, and a STALE flag when the install is behind
# the live OTA manifest. Web entries have no versionCode: they show
# 'web bundle' (the site bundle is always current, so they never go stale).
# HTML: server\logs\version-report.html  (self-contained, no internet needed).
#
# Data:  server\logs\activity-*.jsonl  (app_open events)
# Live:  http://localhost:5000/api/app/version  (?platform=tv = TV track)
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\build-version-report.ps1
#   ... -Open        # build and open the report in the browser
#
# Pure ASCII on purpose (and saved with a UTF-8 BOM): PowerShell 5.1 parses
# BOM-less files as ANSI, and this project already hit the "UTF-8 without BOM
# mangles non-ASCII" parse bug. Keep this file ASCII-only.
param([switch]$Open)

$ErrorActionPreference = 'SilentlyContinue'
$PSDefaultParameterValues['Get-Content:Encoding'] = 'UTF8'
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root 'server\logs'
$outFile = Join-Path $logDir 'version-report.html'

if (-not (Test-Path $logDir)) {
    Write-Output "No logs yet at $logDir. Start the server first."
    return
}

# ---------- helpers ----------
function Html([string]$text) {
    if (-not $text) { return '' }
    return [System.Net.WebUtility]::HtmlEncode($text)
}
function SupportCode([string]$installId) {
    if (-not $installId) { return 'unknown device' }
    $clean = ($installId -replace '[^A-Za-z0-9]', '')
    return 'VF-' + $clean.Substring([Math]::Max(0, $clean.Length - 6)).ToUpper()
}
function ParseTs([string]$ts) {
    # ts is UTC ISO ("2026-12-10T18:31:47.369Z"); return UTC DateTime or MinValue.
    if (-not $ts) { return [datetime]::MinValue }
    try {
        return [datetime]::Parse($ts, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal)
    } catch {
        return [datetime]::MinValue
    }
}
function FormatIst([datetime]$utc) {
    # IST is UTC + 5:30; computed from UTC so it holds on any machine.
    if ($utc.Year -lt 2000) { return '-' }
    return $utc.AddMinutes(330).ToString('yyyy-MM-dd HH:mm', [Globalization.CultureInfo]::InvariantCulture)
}
function DaysLabel([datetime]$utc) {
    if ($utc.Year -lt 2000) { return '-' }
    $days = [int](((Get-Date).ToUniversalTime() - $utc).TotalDays)
    if ($days -lt 1) { return 'today' }
    if ($days -eq 1) { return '1 day ago' }
    return "{0} days ago" -f $days
}
function SafeInt($value) {
    $n = 0
    try { $n = [int]$value } catch { $n = 0 }
    return $n
}

# ---------- live OTA manifest ----------
$manifestBase = 'http://localhost:5000/api/app/version'
function Get-Manifest([string]$query) {
    try {
        $m = Invoke-RestMethod -Uri ($manifestBase + $query) -UseBasicParsing -TimeoutSec 8 -ErrorAction Stop
        if ($m -and $m.versionCode) { return $m }
    } catch { }
    return $null
}
function ManifestText($m) {
    if (-not $m) { return 'unreachable' }
    return "{0} ({1}, shipped {2} IST)" -f (SafeInt $m.versionCode), ([string]$m.versionName), (FormatIst (ParseTs ([string]$m.releaseDate)))
}
$phoneManifest = Get-Manifest ''
$tvManifest = Get-Manifest '?platform=tv'
$manifestOk = [bool]($phoneManifest -or $tvManifest)

# ---------- gather app_open events (old events may miss device/versionCode) ----------
$openList = New-Object System.Collections.ArrayList
Get-ChildItem (Join-Path $logDir 'activity-*.jsonl') | Sort-Object Name | ForEach-Object {
    Get-Content $_.FullName | ForEach-Object {
        try { [void]$openList.Add(($_ | ConvertFrom-Json)) } catch { }
    }
}
# one row per install; self-test installs (vf-selftest) are skipped
$appOpens = @($openList | Where-Object {
    $_.type -eq 'app_open' -and $_.installId -and (([string]$_.installId) -notlike '*vf-selftest*')
})

$installs = foreach ($g in ($appOpens | Group-Object { [string]$_.installId })) {
    $events = @($g.Group | Sort-Object { (ParseTs ([string]$_.ts)) })
    if ($events.Count -eq 0) { continue }
    $firstEvent = $events[0]
    $lastEvent = $events[$events.Count - 1]

    # current version = versionCode on the most recent app_open that has one
    # (a device that updated during the month shows its newest code)
    $coded = @($events | Where-Object { $_.versionCode })
    $lastCoded = $null
    if ($coded.Count -gt 0) { $lastCoded = $coded[$coded.Count - 1] }
    $withDevice = @($events | Where-Object { $_.device })
    $device = ''
    if ($withDevice.Count -gt 0) { $device = [string]$withDevice[$withDevice.Count - 1].device }

    $platform = [string]$lastEvent.platform
    if (-not $platform) { $platform = [string]$firstEvent.platform }
    if (-not $platform) { $platform = 'unknown' }

    $code = 0
    $hasCode = $false
    $appVer = ''
    if ($lastCoded) {
        $hasCode = $true
        $code = SafeInt $lastCoded.versionCode
        if ($lastCoded.appVersion) { $appVer = [string]$lastCoded.appVersion }
    }

    # status: latest / stale / web (bundle, no code) / unknown
    $status = 'unknown'
    $behindBy = 0
    if (-not $hasCode) {
        if ($platform -eq 'web' -or $platform -eq 'webos') { $status = 'web' }
    } else {
        $target = $phoneManifest
        if ($platform -eq 'tv') { $target = $tvManifest }
        if ($target) {
            $targetCode = SafeInt $target.versionCode
            if ($code -lt $targetCode) {
                $status = 'stale'
                $behindBy = $targetCode - $code
            } else {
                $status = 'latest'
            }
        }
    }

    [pscustomobject]@{
        Install   = SupportCode ([string]$g.Name)
        Device    = $device
        Platform  = $platform
        AppVer    = $appVer
        Code      = $code
        HasCode   = $hasCode
        Opens     = $events.Count
        FirstSeen = (ParseTs ([string]$firstEvent.ts))
        LastSeen  = (ParseTs ([string]$lastEvent.ts))
        Status    = $status
        Behind    = $behindBy
    }
}
$installs = @($installs)

# ---------- counts ----------
$totalInstalls = $installs.Count
$onLatest = @($installs | Where-Object { $_.Status -eq 'latest' }).Count
$staleSorted = @($installs | Where-Object { $_.Status -eq 'stale' } | Sort-Object Behind, LastSeen -Descending)
$behindCount = $staleSorted.Count
$webOnly = @($installs | Where-Object { $_.Status -eq 'web' }).Count
$unknownCount = @($installs | Where-Object { $_.Status -eq 'unknown' }).Count
$withCodeCount = @($installs | Where-Object { $_.HasCode }).Count

$latestLabel = '?'
if ($phoneManifest -and $tvManifest) {
    $pc = SafeInt $phoneManifest.versionCode
    $tc = SafeInt $tvManifest.versionCode
    if ($pc -eq $tc) { $latestLabel = "{0}" -f $pc }
    else { $latestLabel = "phone {0} / TV {1}" -f $pc, $tc }
} elseif ($phoneManifest) { $latestLabel = "{0}" -f (SafeInt $phoneManifest.versionCode) }
elseif ($tvManifest) { $latestLabel = "{0}" -f (SafeInt $tvManifest.versionCode) }

# trailing version list for the VERSIONS line, worst first, cut at 4
$behindList = ''
if ($behindCount -gt 0) {
    $names = @($staleSorted | ForEach-Object {
        if ($_.AppVer) { [string]$_.AppVer } else { "code {0}" -f $_.Code }
    })
    if ($names.Count -gt 4) {
        $behindList = (($names | Select-Object -First 4) -join '/') + '...'
    } else {
        $behindList = $names -join '/'
    }
}

# ---------- console table ----------
$generated = FormatIst ([datetime]::UtcNow)
Write-Output "MovieFlix version report - generated $generated IST"
if ($manifestOk) {
    Write-Output ("OTA now: phone {0} | TV {1}" -f (ManifestText $phoneManifest), (ManifestText $tvManifest))
} else {
    Write-Output "OTA now: UNREACHABLE at $manifestBase - start the server to compare versions"
}
Write-Output ''

$fmtLine = "{0,-9} {1,-30} {2,-8} {3,-9} {4,-10} {5,5} {6,-16} {7,-16} {8}"
Write-Output ($fmtLine -f 'Install', 'Device', 'Platform', 'AppVer', 'Code', 'Opens', 'FirstSeenIST', 'LastSeenIST', 'Status')
Write-Output ('-' * 117)
foreach ($i in ($installs | Sort-Object LastSeen -Descending)) {
    $deviceText = if ($i.Device) { [string]$i.Device } else { '-' }
    if ($deviceText.Length -gt 30) { $deviceText = $deviceText.Substring(0, 30) }
    $appVerText = if ($i.AppVer) { [string]$i.AppVer } else { '-' }
    $codeText = '-'
    if ($i.HasCode) { $codeText = "{0}" -f $i.Code }
    elseif ($i.Status -eq 'web') { $codeText = 'web bundle' }
    $statusText = '?'
    if ($i.Status -eq 'stale') { $statusText = "STALE ({0} behind)" -f $i.Behind }
    elseif ($i.Status -eq 'latest') { $statusText = 'ok' }
    elseif ($i.Status -eq 'web') { $statusText = '-' }
    Write-Output ($fmtLine -f $i.Install, $deviceText, $i.Platform, $appVerText, $codeText, $i.Opens, (FormatIst $i.FirstSeen), (FormatIst $i.LastSeen), $statusText)
}
Write-Output ''
Write-Output "Code 'web bundle' = browser install (site bundle is always current). '?' = no versionCode reported or manifest unreachable."

# ---------- html report ----------
$statOta = 'unreachable'
if ($phoneManifest) { $statOta = "{0} / {1}" -f (SafeInt $phoneManifest.versionCode), ([string]$phoneManifest.versionName) }

$bannerHtml = ''
if (-not $manifestOk) {
    $bannerHtml = '<div class="banner warn">The live OTA manifest could not be reached, so installs that report a versionCode could not be compared. Start the server and rebuild this report.</div>'
} elseif ($behindCount -gt 0) {
    $worst = $staleSorted[0]
    $worstDevice = if ($worst.Device) { $worst.Device } else { 'unknown model' }
    $worstVer = if ($worst.AppVer) { $worst.AppVer } else { 'unknown' }
    $bannerHtml = "<div class='banner alert'>{0} install(s) are behind the current OTA release ({1}). The furthest behind: {2} - {3} on {4} (code {5}), last seen {6} IST ({7}). Those devices should be nudged to update.</div>" -f `
        $behindCount, (Html($statOta)), (Html($worst.Install)), (Html($worstDevice)), (Html($worstVer)), $worst.Code, (FormatIst $worst.LastSeen), (DaysLabel $worst.LastSeen)
} else {
    $bannerHtml = "<div class='banner ok'>Nothing to nudge - every install that reports a version is on the current OTA release ({0}). Web devices always load the latest site bundle.</div>" -f (Html($statOta))
}

$nudgeRows = foreach ($s in $staleSorted) {
    $deviceText = if ($s.Device) { $s.Device } else { 'unknown model' }
    $verText = if ($s.AppVer) { $s.AppVer } else { 'unknown' }
    @"
    <tr>
      <td class="mono">$(Html($s.Install))</td>
      <td>$(Html($deviceText))</td>
      <td>$(Html($s.Platform))</td>
      <td class="mono">$(Html($verText))</td>
      <td class="num">$($s.Code)</td>
      <td class="num">$($s.Behind)</td>
      <td class="num">$($s.Opens)</td>
      <td class="dim">$(FormatIst $s.LastSeen) IST ($(DaysLabel $s.LastSeen))</td>
    </tr>
"@
}

$allRows = foreach ($i in ($installs | Sort-Object LastSeen -Descending)) {
    $deviceText = if ($i.Device) { $i.Device } else { '-' }
    $appVerText = if ($i.AppVer) { $i.AppVer } else { '-' }
    $codeText = '-'
    if ($i.HasCode) { $codeText = "{0}" -f $i.Code }
    elseif ($i.Status -eq 'web') { $codeText = 'web bundle' }
    $statusText = 'unknown'
    if ($i.Status -eq 'stale') { $statusText = "STALE - {0} behind" -f $i.Behind }
    elseif ($i.Status -eq 'latest') { $statusText = 'on latest' }
    elseif ($i.Status -eq 'web') { $statusText = 'web bundle (always current)' }
    if (-not $manifestOk -and $i.HasCode) { $statusText = 'not compared - manifest unreachable' }
    @"
    <tr>
      <td class="mono">$(Html($i.Install))</td>
      <td>$(Html($deviceText))</td>
      <td>$(Html($i.Platform))</td>
      <td class="mono">$(Html($appVerText))</td>
      <td class="num">$(Html($codeText))</td>
      <td class="num">$($i.Opens)</td>
      <td class="dim">$(FormatIst $i.FirstSeen)</td>
      <td class="dim">$(FormatIst $i.LastSeen)</td>
      <td>$(Html($statusText))</td>
    </tr>
"@
}

$manifestLine = 'The live OTA manifest was unreachable when this report was built.'
if ($manifestOk) {
    $manifestLine = "Current OTA: phone {0} &middot; TV {1}" -f (Html(ManifestText $phoneManifest)), (Html(ManifestText $tvManifest))
}

$html = @"
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>MovieFlix - version report $generated</title>
<style>
  body { margin:0; padding:32px; background:#0b0e14; color:#e7ebf3; font-family:'Segoe UI',system-ui,sans-serif; }
  h1 { font-size:22px; margin:0 0 4px; }
  .sub { color:#94a3b8; font-size:13px; margin-bottom:20px; }
  .stats { display:flex; gap:12px; flex-wrap:wrap; margin-bottom:20px; }
  .stat { background:#151a24; border:1px solid #232a38; border-radius:12px; padding:12px 16px; min-width:120px; }
  .stat b { display:block; font-size:22px; }
  .stat span { color:#94a3b8; font-size:12px; }
  .banner { padding:10px 14px; border-radius:10px; margin-bottom:18px; font-size:14px; }
  .banner.ok { background:#0f2a1d; border:1px solid #1d5c3c; color:#86efac; }
  .banner.alert { background:#2b1216; border:1px solid #7f1d1d; color:#fca5a5; }
  .banner.warn { background:#2a2410; border:1px solid #6b5a12; color:#fde68a; }
  h2 { font-size:15px; text-transform:uppercase; letter-spacing:.08em; color:#94a3b8; margin:26px 0 10px; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th { text-align:left; color:#94a3b8; font-weight:600; font-size:12px; padding:8px 10px; border-bottom:1px solid #232a38; }
  td { padding:8px 10px; border-bottom:1px solid #1b2230; }
  td.num { text-align:right; width:100px; }
  td.dim { color:#94a3b8; }
  td.mono, .mono { font-family:Consolas,monospace; font-size:12px; }
  .footer { color:#475569; font-size:12px; margin-top:26px; line-height:1.7; }
  code { background:#101521; padding:1px 5px; border-radius:4px; font-size:11px; }
  .empty { color:#94a3b8; font-size:13px; padding:16px; background:#151a24; border:1px solid #232a38; border-radius:12px; }
</style>
</head>
<body>
  <h1>MovieFlix - who runs which version</h1>
  <div class="sub">Generated $generated IST &middot; times shown in IST (UTC+5:30) &middot; one row per install, from app_open events</div>
  $bannerHtml
  <div class="stats">
    <div class="stat"><b>$totalInstalls</b><span>installs seen</span></div>
    <div class="stat"><b>$onLatest</b><span>on latest OTA</span></div>
    <div class="stat"><b>$behindCount</b><span>behind (nudge list)</span></div>
    <div class="stat"><b>$webOnly</b><span>web bundle only</span></div>
    <div class="stat"><b>$(Html($statOta))</b><span>current OTA</span></div>
  </div>

  <h2>Who is behind the current OTA (nudge list)</h2>
  $(if ($nudgeRows) { "<table><tr><th>Support code</th><th>Device</th><th>Platform</th><th>App version</th><th class='num'>Code</th><th class='num'>Codes behind</th><th class='num'>Opens</th><th>Last seen</th></tr>" + ($nudgeRows -join "`n") + "</table>" } else { '<div class="empty">Nothing to nudge - no install is behind the current OTA release.</div>' })

  <h2>All installs (newest first)</h2>
  $(if ($allRows) { "<table><tr><th>Support code</th><th>Device</th><th>Platform</th><th>App version</th><th class='num'>Code</th><th class='num'>Opens</th><th>First seen</th><th>Last seen</th><th>Status</th></tr>" + ($allRows -join "`n") + "</table>" } else { '<div class="empty">No app_open events recorded yet.</div>' })

  <div class="footer">
    $manifestLine<br>
    Raw files: <code>server\logs\activity-*.jsonl</code> (app_open events) &middot;
    rebuild: <code>scripts\build-version-report.ps1</code> &middot;
    live manifest: <code>http://localhost:5000/api/app/version</code><br>
    The version shown is the code from the install's most recent app_open; a device seen on several
    versions during the month is listed with its newest one. Web installs have no versionCode and
    always load the current site bundle, so they never count as behind. Self-test installs
    (vf-selftest) are skipped.
  </div>
</body>
</html>
"@

$html | Out-File -FilePath $outFile -Encoding UTF8

# ---------- console summary ----------
Write-Output ''
Write-Output "Report written: $outFile"
if ($manifestOk) {
    $behindText = if ($behindCount -gt 0) { "{0} behind ({1})" -f $behindCount, $behindList } else { '0 behind' }
    $versionsLine = "VERSIONS: {0} installs - {1} on {2}, {3}, {4} web-only" -f $totalInstalls, $onLatest, $latestLabel, $behindText, $webOnly
    if ($unknownCount -gt 0) { $versionsLine = $versionsLine + (", {0} unknown" -f $unknownCount) }
} else {
    $versionsLine = "VERSIONS: {0} installs - {1} with a versionCode (compare skipped: manifest unreachable), {2} web-only" -f $totalInstalls, $withCodeCount, $webOnly
}
Write-Output $versionsLine
if ($behindCount -gt 0) {
    $entries = @($staleSorted | ForEach-Object {
        $verText = if ($_.AppVer) { [string]$_.AppVer } else { "code {0}" -f $_.Code }
        "{0} {1} {2}/{3} ({4} behind, last seen {5})" -f $_.Install, $_.Platform, $verText, $_.Code, $_.Behind, (FormatIst $_.LastSeen)
    })
    Write-Output ("NUDGE: {0}" -f ($entries -join '; '))
}
if ($Open) { Start-Process $outFile }
