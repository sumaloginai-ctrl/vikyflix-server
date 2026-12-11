# feature-drift.ps1 - MovieFlix feature-registry drift check.
#
# Reads docs/feature-registry.md, takes every F-row's route paths (r:),
# server symbols (s:), storage keys (k:), UI markers (u:) and key-file
# paths, then greps the live code and the disk for each one. Any registered
# item whose anchor no longer exists is DRIFT: a feature was possibly
# dropped, renamed or moved without a registry update and an owner call.
#
# Scope: route anchors in server/index.js; symbol anchors in server/*.js;
# key and marker anchors in web/src (*.js, *.jsx, *.css); key files
# anywhere in the repo (existence only).
#
# Pure ASCII on purpose: Windows PowerShell 5.1 mangles UTF-8 files without
# a BOM (this project hit that bug), so this script contains no character
# outside plain ASCII.
#
# Exit codes: 0 = clean, 1 = drift found, 2 = registry unreadable.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\feature-drift.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\feature-drift.ps1 -RegistryPath docs\feature-registry.md

param(
    [string]$RegistryPath = ""
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
if (-not $RegistryPath) { $RegistryPath = Join-Path $root 'docs\feature-registry.md' }
if (-not [System.IO.Path]::IsPathRooted($RegistryPath)) {
    $RegistryPath = Join-Path (Get-Location) $RegistryPath
}
$RegistryPath = [System.IO.Path]::GetFullPath($RegistryPath)

if (-not (Test-Path -LiteralPath $RegistryPath)) {
    Write-Output "Registry not found: $RegistryPath"
    Write-Output "Nothing to check against - exiting 2."
    exit 2
}

function Test-ContainsText {
    param([string]$Haystack, [string]$Needle)
    if ($null -eq $Haystack -or $null -eq $Needle) { return $false }
    if ($Needle.Length -eq 0) { return $false }
    return $Haystack.IndexOf($Needle, [System.StringComparison]::Ordinal) -ge 0
}

# --- load the search corpora once ---------------------------------------

$serverIndexFile = Join-Path $root 'server\index.js'
$serverIndexText = ''
if (Test-Path -LiteralPath $serverIndexFile) {
    $serverIndexText = [System.IO.File]::ReadAllText($serverIndexFile)
}

$serverTexts = @()
$serverDir = Join-Path $root 'server'
if (Test-Path -LiteralPath $serverDir) {
    $serverTexts = @(Get-ChildItem -LiteralPath $serverDir -File -Filter '*.js' | ForEach-Object {
        @{ Name = $_.Name; Text = [System.IO.File]::ReadAllText($_.FullName) }
    })
}

$webTexts = @()
$webSrcDir = Join-Path $root 'web\src'
if (Test-Path -LiteralPath $webSrcDir) {
    $webTexts = @(Get-ChildItem -LiteralPath $webSrcDir -Recurse -File | Where-Object {
        ($_.Extension -eq '.js') -or ($_.Extension -eq '.jsx') -or ($_.Extension -eq '.css')
    } | ForEach-Object {
        @{ Name = $_.Name; Text = [System.IO.File]::ReadAllText($_.FullName) }
    })
}

# --- parse the registry table -------------------------------------------

$lines = [System.IO.File]::ReadAllLines($RegistryPath)

$rows = New-Object System.Collections.Generic.List[object]
foreach ($line in $lines) {
    if ($line -notmatch '^\|\s*F-[0-9]+\s*\|') { continue }
    $cells = $line -split '\|'
    if ($cells.Count -lt 8) { continue }
    $rows.Add([pscustomobject]@{
        Id       = $cells[1].Trim()
        Feature  = $cells[2].Trim()
        FilesCell  = $cells[5]
        AnchorCell = $cells[6]
    })
}

if ($rows.Count -eq 0) {
    Write-Output "No F-rows parsed from $RegistryPath"
    Write-Output "The registry is unreadable or empty - exiting 2."
    exit 2
}

# --- run the checks ------------------------------------------------------

$drift  = New-Object System.Collections.Generic.List[string]
$counts = @{ rows = 0; files = 0; r = 0; s = 0; k = 0; u = 0 }
$anchorRegex = New-Object System.Text.RegularExpressions.Regex('`([rkus]):([^`]+)`')

foreach ($row in $rows) {
    $counts['rows'] += 1
    $rowDrift = $false

    # 1. Key files: every listed path must exist on disk.
    foreach ($chunk in ($row.FilesCell -split ',')) {
        $tok = $chunk.Trim().Trim([char]0x60)
        if ($tok.Length -eq 0) { continue }
        $p = $tok
        $ci = $p.IndexOf(':')
        if ($ci -ge 0) { $p = $p.Substring(0, $ci) }
        $p = $p.Trim()
        if ($p.Length -eq 0) { continue }
        if ($p -notmatch '\.[A-Za-z0-9]{1,5}$') { continue }
        $counts['files'] += 1
        $full = Join-Path $root $p
        if (-not (Test-Path -LiteralPath $full)) {
            $drift.Add(("  [{0}] {1}" -f $row.Id, $row.Feature))
            $drift.Add(("    file   {0}  no longer exists on disk" -f $p))
            $rowDrift = $true
        }
    }

    # 2. Anchors: r: routes in server/index.js, s: symbols in server/*.js,
    #    k: keys and u: UI markers in web/src.
    foreach ($m in $anchorRegex.Matches($row.AnchorCell)) {
        $kind = $m.Groups[1].Value
        $token = $m.Groups[2].Value.Trim()
        if ($token.Length -eq 0) { continue }
        $counts[$kind] += 1
        $found = $false
        if ($kind -eq 'r') {
            $found = Test-ContainsText -Haystack $serverIndexText -Needle $token
            if (-not $found) {
                $drift.Add(("  [{0}] {1}" -f $row.Id, $row.Feature))
                $drift.Add(("    route  {0}  missing from server/index.js" -f $token))
                $rowDrift = $true
            }
        } elseif ($kind -eq 's') {
            foreach ($f in $serverTexts) {
                if (Test-ContainsText -Haystack $f['Text'] -Needle $token) { $found = $true; break }
            }
            if (-not $found) {
                $drift.Add(("  [{0}] {1}" -f $row.Id, $row.Feature))
                $drift.Add(("    symbol {0}  missing from server/*.js" -f $token))
                $rowDrift = $true
            }
        } else {
            foreach ($f in $webTexts) {
                if (Test-ContainsText -Haystack $f['Text'] -Needle $token) { $found = $true; break }
            }
            if (-not $found) {
                $kindWord = 'key   '
                if ($kind -eq 'u') { $kindWord = 'marker' }
                $drift.Add(("  [{0}] {1}" -f $row.Id, $row.Feature))
                $drift.Add(("    {0} {1}  missing from web/src" -f $kindWord, $token))
                $rowDrift = $true
            }
        }
    }
}

# --- report -------------------------------------------------------------

$totalAnchors = $counts['r'] + $counts['s'] + $counts['k'] + $counts['u']
Write-Output '=== MovieFlix feature drift check ==='
Write-Output ("Registry: {0}" -f $RegistryPath)
$summaryLine = "Rows: {0}  |  file paths: {1}  |  anchors: {2} (routes {3}, symbols {4}, keys {5}, markers {6})" -f $counts['rows'], $counts['files'], $totalAnchors, $counts['r'], $counts['s'], $counts['k'], $counts['u']
Write-Output $summaryLine
Write-Output ''

if ($drift.Count -eq 0) {
    $cleanLine = "NO DRIFT - all {0} anchors and {1} file paths still exist in the live code." -f $totalAnchors, $counts['files']
    Write-Output $cleanLine
    Write-Output 'Every registered feature anchor is present. Exit 0.'
    exit 0
}

Write-Output ("DRIFT FOUND - {0} problem line(s):" -f $drift.Count)
foreach ($d in $drift) { Write-Output $d }
Write-Output ''
Write-Output 'Each item above is a registered feature whose anchor no longer exists.'
Write-Output 'Check whether the feature was dropped, renamed or moved; update the'
Write-Output 'registry or restore the code, and record the owner decision in'
Write-Output 'docs/change-register.md. Exit 1.'
exit 1
