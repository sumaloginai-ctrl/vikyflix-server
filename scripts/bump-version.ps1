# Bump the MovieFlix OTA version in BOTH places that carry it.
#
# The app version is duplicated by design (server OTA manifest + Android
# build.gradle) and the two copies must never diverge: ERR-8 (client keeps
# offering an update) and ERR-28 (stale bundle shipped as a new version) are
# the documented failure modes. This script:
#   1. refuses to run when the two files already disagree;
#   2. refuses a versionCode that is not greater than the current one;
#   3. updates server/index.js versionCode/versionName AND the mobile + TV
#      releaseNotes strings, and web/android/app/build.gradle versionCode/versionName;
#   4. re-reads both files and validates the result; on any mismatch it puts the
#      original contents back and exits 1;
#   5. prints an old -> new diff summary.
#
# Usage (from the repo root):
#   powershell -ExecutionPolicy Bypass -File scripts\bump-version.ps1 -VersionCode 111 -VersionName 2.12.0
#   ... -ReleaseNotes "Portrait player fixes and catalog refresh"
#   ... -DryRun      # validate + print, write nothing
#
# Pure ASCII on purpose (and saved with a UTF-8 BOM): PowerShell 5.1 parses a
# BOM-less file as ANSI and this project already hit the "UTF-8 without BOM
# mangles non-ASCII" parse bug. Keep this file ASCII-only.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][int]$VersionCode,
    [Parameter(Mandatory = $true)][string]$VersionName,
    [string]$ReleaseNotes = '',
    [string]$RepoRoot = '',
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

function Fail([string]$message) {
    Write-Host "REFUSING: $message" -ForegroundColor Red
    exit 1
}
function Read-Utf8([string]$path) {
    # UTF8 decoder handles both BOM and BOM-less input; the BOM state is kept
    # separately so the write preserves the original file style.
    return [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)
}
function Get-HasBom([string]$path) {
    $bytes = [System.IO.File]::ReadAllBytes($path)
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) { return $true }
    return $false
}
function Write-Utf8([string]$path, [string]$text, [bool]$withBom) {
    $enc = New-Object System.Text.UTF8Encoding($withBom)
    [System.IO.File]::WriteAllText($path, $text, $enc)
}
function Replace-First([string]$text, [string]$pattern, [string]$replacement) {
    # The caller is responsible for escaping '$' in literal content ($ -> $$);
    # group references such as $1 must stay intact here.
    $re = New-Object System.Text.RegularExpressions.Regex($pattern)
    return $re.Replace($text, $replacement, 1)
}

# ---------- locate the two files ----------
if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
$indexPath = Join-Path $RepoRoot 'server\index.js'
$gradlePath = Join-Path $RepoRoot 'web\android\app\build.gradle'
if (-not (Test-Path $indexPath)) { Fail "server/index.js not found under $RepoRoot" }
if (-not (Test-Path $gradlePath)) { Fail "web/android/app/build.gradle not found under $RepoRoot" }

if ($VersionName -notmatch '^\d+\.\d+\.\d+$') {
    Fail "VersionName '$VersionName' is not semver x.y.z (e.g. 2.12.0)"
}

$indexOriginal = Read-Utf8 $indexPath
$gradleOriginal = Read-Utf8 $gradlePath
$indexBom = Get-HasBom $indexPath
$gradleBom = Get-HasBom $gradlePath

# ---------- extract current values ----------
$idxCodeM = [regex]::Match($indexOriginal, 'versionCode:\s*(\d+)')
$idxNameM = [regex]::Match($indexOriginal, "versionName:\s*'([^']+)'")
$graCodeM = [regex]::Match($gradleOriginal, 'versionCode\s+(\d+)')
$graNameM = [regex]::Match($gradleOriginal, 'versionName\s+"([^"]+)"')
if (-not $idxCodeM.Success -or -not $idxNameM.Success) { Fail "cannot read versionCode/versionName from server/index.js" }
if (-not $graCodeM.Success -or -not $graNameM.Success) { Fail "cannot read versionCode/versionName from web/android/app/build.gradle" }

$idxCode = [int]$idxCodeM.Groups[1].Value
$idxName = [string]$idxNameM.Groups[1].Value
$graCode = [int]$graCodeM.Groups[1].Value
$graName = [string]$graNameM.Groups[1].Value

# ---------- divergence guard (the ERR-8/ERR-28 class) ----------
if ($idxCode -ne $graCode) {
    Fail "versionCode already diverges: server/index.js=$idxCode, build.gradle=$graCode. Fix the files before bumping."
}
if ($idxName -ne $graName) {
    Fail "versionName already diverges: server/index.js='$idxName', build.gradle='$graName'. Fix the files before bumping."
}
if ($VersionCode -le $idxCode) {
    Fail "new versionCode $VersionCode must be greater than current $idxCode (reusing a code makes OTA stall)."
}

# ---------- release notes (mobile + TV, server manifest) ----------
$notesM = [regex]::Match($indexOriginal, "(?s)releaseNotes:\s*isTv\s*\?\s*'((?:\\.|[^'\\])*)'\s*:\s*'((?:\\.|[^'\\])*)'")
if (-not $notesM.Success) {
    Fail "cannot find the mobile/TV releaseNotes strings in server/index.js (has the manifest shape changed?)"
}
$tvOld = [string]$notesM.Groups[1].Value
$mobileOld = [string]$notesM.Groups[2].Value

$dash = [char]0x2014
$prefixPattern = '^(MovieFlix TV|MovieFlix)\s+\d+\.\d+\.\d+\s+' + [regex]::Escape([string]$dash) + '\s*'
function Get-NoteTail([string]$note) {
    $m = [regex]::Match($note, $prefixPattern)
    if ($m.Success) { return $note.Substring($m.Length) }
    return $note
}
$notesText = $ReleaseNotes
$notesFromParameter = $false
if ($notesText) {
    $notesFromParameter = $true
    $notesText = ($notesText -replace '\s+', ' ').Trim()
} else {
    # No new text supplied: keep the previous copy, only advance its version prefix.
    $notesText = Get-NoteTail $tvOld
    $mobileTail = Get-NoteTail $mobileOld
    if ($mobileTail -and ($mobileTail -ne $notesText)) { $notesText = $mobileTail }
}
if (-not $notesText) { $notesText = 'Maintenance release.' }
# JS single-quoted string escaping for the replacement text. Preserved notes
# are already escaped on disk; only new -ReleaseNotes text needs escaping.
if ($notesFromParameter) {
    $jsNotes = $notesText.Replace('\', '\\').Replace("'", "\'")
} else {
    $jsNotes = $notesText
}
$tvNew = "MovieFlix TV $VersionName $dash $jsNotes"
$mobileNew = "MovieFlix $VersionName $dash $jsNotes"
# In a .NET regex replacement string a literal '$' must be written '$$'.
$tvRepl = "MovieFlix TV $VersionName $dash " + $jsNotes.Replace('$', '$$')
$mobileRepl = "MovieFlix $VersionName $dash " + $jsNotes.Replace('$', '$$')

# ---------- apply (in memory) ----------
$newIndex = $indexOriginal
$newIndex = Replace-First $newIndex "(?s)(releaseNotes:\s*isTv\s*\?\s*')((?:\\.|[^'\\])*)(')" ('$1' + $tvRepl + '$3')
$newIndex = Replace-First $newIndex "(?s)(releaseNotes:\s*isTv\s*\?\s*'(?:\\.|[^'\\])*'\s*:\s*')((?:\\.|[^'\\])*)(')" ('$1' + $mobileRepl + '$3')
$newIndex = Replace-First $newIndex "versionName:\s*'[^']+'" "versionName: '$VersionName'"
$newIndex = Replace-First $newIndex 'versionCode:\s*\d+' "versionCode: $VersionCode"

$newGradle = $gradleOriginal
$newGradle = Replace-First $newGradle 'versionCode\s+\d+' "versionCode $VersionCode"
$newGradle = Replace-First $newGradle 'versionName\s+"[^"]+"' "versionName `"$VersionName`""

# ---------- validate the in-memory result ----------
$checks = @()
$checks += @{ Name = 'index versionCode';   Ok = ([regex]::Match($newIndex, 'versionCode:\s*(\d+)').Groups[1].Value -eq [string]$VersionCode) }
$checks += @{ Name = 'index versionName';   Ok = ([regex]::Match($newIndex, "versionName:\s*'([^']+)'").Groups[1].Value -eq $VersionName) }
$checks += @{ Name = 'gradle versionCode';  Ok = ([regex]::Match($newGradle, 'versionCode\s+(\d+)').Groups[1].Value -eq [string]$VersionCode) }
$checks += @{ Name = 'gradle versionName';  Ok = ([regex]::Match($newGradle, 'versionName\s+"([^"]+)"').Groups[1].Value -eq $VersionName) }
$checks += @{ Name = 'mobile note version'; Ok = ($newIndex.IndexOf("MovieFlix $VersionName $dash ") -ge 0) }
$checks += @{ Name = 'TV note version';     Ok = ($newIndex.IndexOf("MovieFlix TV $VersionName $dash ") -ge 0) }
$bad = @($checks | Where-Object { -not $_.Ok })
if ($bad.Count -gt 0) {
    Fail ("in-memory validation failed for: " + (($bad | ForEach-Object { $_.Name }) -join ', '))
}

if ($DryRun) {
    Write-Host "DRY RUN - no files written."
} else {
    # Write both files; if anything throws, restore the originals.
    try {
        Write-Utf8 $indexPath $newIndex $indexBom
        Write-Utf8 $gradlePath $newGradle $gradleBom
    } catch {
        Write-Utf8 $indexPath $indexOriginal $indexBom
        Write-Utf8 $gradlePath $gradleOriginal $gradleBom
        Fail "write failed and the originals were restored: $($_.Exception.Message)"
    }

    # Re-read from disk: the files on disk are the only thing the build trusts.
    $indexWritten = Read-Utf8 $indexPath
    $gradleWritten = Read-Utf8 $gradlePath
    $wCode = [int][regex]::Match($indexWritten, 'versionCode:\s*(\d+)').Groups[1].Value
    $wName = [string][regex]::Match($indexWritten, "versionName:\s*'([^']+)'").Groups[1].Value
    $gCode = [int][regex]::Match($gradleWritten, 'versionCode\s+(\d+)').Groups[1].Value
    $gName = [string][regex]::Match($gradleWritten, 'versionName\s+"([^"]+)"').Groups[1].Value
    $notesOk = ($indexWritten.IndexOf("MovieFlix TV $VersionName $dash ") -ge 0) -and ($indexWritten.IndexOf("MovieFlix $VersionName $dash ") -ge 0)
    if ($wCode -ne $VersionCode -or $gCode -ne $VersionCode -or $wName -ne $VersionName -or $gName -ne $VersionName -or -not $notesOk) {
        Write-Utf8 $indexPath $indexOriginal $indexBom
        Write-Utf8 $gradlePath $gradleOriginal $gradleBom
        Fail "post-write validation failed (disk did not match the requested version) - originals restored."
    }
}

# ---------- diff summary ----------
Write-Host ""
Write-Host "MovieFlix OTA version bump"
Write-Host "  server/index.js"
Write-Host ("    versionCode        {0} -> {1}" -f $idxCode, $VersionCode)
Write-Host ("    versionName        '{0}' -> '{1}'" -f $idxName, $VersionName)
Write-Host ("    mobile releaseNotes '{0}' -> '{1}'" -f $mobileOld, $mobileNew)
Write-Host ("    TV releaseNotes     '{0}' -> '{1}'" -f $tvOld, $tvNew)
Write-Host "  web/android/app/build.gradle"
Write-Host ("    versionCode        {0} -> {1}" -f $graCode, $VersionCode)
Write-Host ("    versionName        '{0}' -> '{1}'" -f $graName, $VersionName)
Write-Host ""
Write-Host ("Validation: OK - both files now carry versionCode {0} / versionName {1}; mobile and TV release notes mention {1}." -f $VersionCode, $VersionName)
if ($DryRun) {
    Write-Host "No files were changed (DryRun)."
} else {
    Write-Host "Remember: run 'npx cap sync android' before assembleRelease (ERR-28)."
}
exit 0
