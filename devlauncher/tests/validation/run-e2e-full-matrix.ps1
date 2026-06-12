#requires -Version 5.1
# Full stress-matrix end-to-end: clone → detect → classify → setup → install → launch → probe.
# Logs sync-append to VALIDATION_LOG_FILE (live: Get-Content -Path $log -Wait).
# Current matrix: repos-matrix.json row count (see $marker).

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$ts = Get-Date -Format "yyyyMMdd-HHmmss"
$log = Join-Path $Root "logs\e2e-matrix-$ts.log"
$marker = Join-Path $Root "logs\e2e-matrix-$ts.marker.txt"
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null

Push-Location $Root
$matrixCount = node -e "console.log(require('./repos-matrix.json').length)"
Pop-Location

@"
E2E validation matrix run
Started: $(Get-Date -Format o)
VALIDATION_LOG_FILE: $log
VALIDATION_RUN_ID: e2e-matrix-$ts
Matrix rows: $matrixCount (repos-matrix.json)
Concurrency: $(if ($env:VALIDATION_CONCURRENCY) { $env:VALIDATION_CONCURRENCY } else { '2 (default)' })
"@ | Out-File -FilePath $marker -Encoding utf8

Remove-Item Env:\VALIDATION_REPO_SLUG -ErrorAction SilentlyContinue
Remove-Item Env:\VALIDATION_REPO_LIMIT -ErrorAction SilentlyContinue
Remove-Item Env:\VALIDATION_START_INDEX -ErrorAction SilentlyContinue
if (-not $env:VALIDATION_CONCURRENCY) { $env:VALIDATION_CONCURRENCY = "2" }

$runId = "e2e-matrix-$ts"
$inner = "cd /d `"$Root`" && set VALIDATION_START_INDEX=&& set `"VALIDATION_LOG_FILE=$log`" && set `"VALIDATION_RUN_ID=$runId`" && set `"VALIDATION_CONCURRENCY=$env:VALIDATION_CONCURRENCY`" && node tsx.js runner.ts && echo done $(Get-Date -Format o) >> `"$marker`""
Start-Process -FilePath cmd.exe -ArgumentList "/c", $inner -WindowStyle Hidden

Write-Host "Started detached E2E validation."
Write-Host "Log (live):  $log"
Write-Host "Marker:      $marker"
Write-Host "results.md:  $(Join-Path $Root 'results.md')"
Write-Host "Run folder:  $(Join-Path (Join-Path $Root '.runs') $runId)"
Write-Host ""
Write-Host "Tail: .\watch-validation-log.ps1 -LogPath `"$log`""
