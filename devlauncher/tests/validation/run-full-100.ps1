#requires -Version 5.1
# Starts the 100-repo matrix in a detached cmd.exe so the run continues after the terminal closes.
# Sets VALIDATION_LOG_FILE so runner.ts sync-appends (live tail works when stdout is redirected/buffered).

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$ts = Get-Date -Format "yyyyMMdd-HHmmss"
$log = Join-Path $Root "full-100-$ts.log"
$marker = Join-Path $Root "full-100-$ts.marker.txt"

@"
Full 100-repo validation
Started: $(Get-Date -Format o)
log: $log
VALIDATION_LOG_FILE: $log
"@ | Out-File -FilePath $marker -Encoding utf8

"=== full-100 start $(Get-Date -Format o) ===" | Out-File -FilePath $log -Encoding utf8

Remove-Item Env:\VALIDATION_REPO_SLUG -ErrorAction SilentlyContinue
Remove-Item Env:\VALIDATION_REPO_LIMIT -ErrorAction SilentlyContinue

# Pass log path into Node; runner appends every chunk synchronously for live Get-Content -Wait.
$doneLine = "done $(Get-Date -Format o)"
$inner = "cd /d `"$Root`" && set `"VALIDATION_LOG_FILE=$log`" && node tsx.js runner.ts && echo $doneLine >> `"$marker`""
Start-Process -FilePath cmd.exe -ArgumentList "/c", $inner -WindowStyle Hidden

Write-Host "Started detached validation."
Write-Host "Log file (live): $log"
Write-Host "Marker:          $marker"
Write-Host ""
Write-Host "Live tail (PowerShell):"
Write-Host "  .\watch-validation-log.ps1 -LogPath `"$log`""
Write-Host ""
