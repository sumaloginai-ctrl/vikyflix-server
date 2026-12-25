# Registers the playback canary (ERR-47) as a Windows scheduled task.
#
# Why: MovieBox has broken stream resolution twice by changing the required
# anti-scraper headers (x-fetc-url, then x-fetch-thief on 2026-12-25 — every
# title became a decoy "discontinued" video). The canary resolves two sample
# titles through server/moviebox.js every 15 minutes and opens a P0 incident
# in server/logs/inbox/ when a stream is a decoy or the resolve fails —
# detection before a user reports it.
#
# Usage (from PowerShell, no admin needed):
#   powershell -ExecutionPolicy Bypass -File scripts\install-playback-canary.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\install-playback-canary.ps1 -Uninstall
#
# NOTE: uses the ScheduledTasks cmdlets, not schtasks.exe — schtasks mangles
# the embedded quotes that paths with spaces need (node + this repo both).
param([switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$taskName = 'MovieFlixPlaybackCanary'

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Output "Removed scheduled task '$taskName'."
    exit 0
}

$root = Split-Path -Parent $PSScriptRoot
$canary = Join-Path $root 'scripts\playback-canary.mjs'
if (-not (Test-Path $canary)) { throw "playback-canary.mjs not found at $canary" }
$node = (Get-Command node).Source
$q = [char]34

$action = New-ScheduledTaskAction -Execute $node -Argument ($q + $canary + $q) -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) `
  -RepetitionInterval (New-TimeSpan -Minutes 15) -RepetitionDuration (New-TimeSpan -Days 3650)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Force | Out-Null
Write-Output "Registered '$taskName' every 15 minutes."
Write-Output "On failure the canary writes server\logs\inbox\FAIL-fx_canaryplayback.json (P0, status new) for the failure-monitor role."
