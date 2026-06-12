#requires -Version 5.1
# Resume a full-matrix run after a crash/stop: set VALIDATION_START_INDEX to the 0-based
# row to start from (e.g. 2 = 3rd repo). Uses full 102-row results table with earlier rows "pending".

param(
    [Parameter(Mandatory = $true)]
    [int] $StartIndex
)

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$ts = Get-Date -Format "yyyyMMdd-HHmmss"
$log = Join-Path $Root "logs\e2e-resume-$ts.log"
$marker = Join-Path $Root "logs\e2e-resume-$ts.marker.txt"
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null

Remove-Item Env:\VALIDATION_REPO_SLUG -ErrorAction SilentlyContinue
Remove-Item Env:\VALIDATION_REPO_LIMIT -ErrorAction SilentlyContinue
if (-not $env:VALIDATION_CONCURRENCY) { $env:VALIDATION_CONCURRENCY = "2" }

$runId = "e2e-resume-$ts"
$env:VALIDATION_START_INDEX = "$StartIndex"
$env:VALIDATION_RUN_ID = $runId
$env:VALIDATION_LOG_FILE = $log

Push-Location $Root
$matrixCount = node -e "console.log(require('./repos-matrix.json').length)"
Pop-Location

@"
E2E validation RESUME
Started: $(Get-Date -Format o)
VALIDATION_START_INDEX: $StartIndex (matrix row $($StartIndex + 1))
VALIDATION_LOG_FILE: $log
VALIDATION_RUN_ID: $runId
Matrix rows: $matrixCount
Concurrency: $($env:VALIDATION_CONCURRENCY)
"@ | Out-File -FilePath $marker -Encoding utf8

$inner = "cd /d `"$Root`" && set `"VALIDATION_LOG_FILE=$log`" && set `"VALIDATION_RUN_ID=$runId`" && set `"VALIDATION_START_INDEX=$StartIndex`" && set `"VALIDATION_CONCURRENCY=$env:VALIDATION_CONCURRENCY`" && node tsx.js runner.ts && echo done $(Get-Date -Format o) >> `"$marker`""
Start-Process -FilePath cmd.exe -ArgumentList "/c", $inner -WindowStyle Hidden

Write-Host "Started detached RESUME from row $($StartIndex + 1)/$matrixCount"
Write-Host "Log: $log"
Write-Host "Marker: $marker"
