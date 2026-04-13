#requires -Version 5.1
param(
  [string] $LogPath
)

$Root = $PSScriptRoot
if (-not $LogPath) {
  $latest = Get-ChildItem -Path $Root -Filter "full-100-*.log" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if (-not $latest) {
    Write-Error "No full-100-*.log found under $Root. Pass -LogPath explicitly."
    exit 1
  }
  $LogPath = $latest.FullName
}

if (-not (Test-Path -LiteralPath $LogPath)) {
  Write-Error "Log not found: $LogPath"
  exit 1
}

Write-Host "Tailing (Ctrl+C to stop): $LogPath"
Get-Content -LiteralPath $LogPath -Wait -Tail 40
