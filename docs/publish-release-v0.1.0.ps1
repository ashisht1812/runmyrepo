# Publish the runmyrepo v0.1.0 GitHub release.
# Requires: gh CLI installed and authenticated (`gh auth login`).
# The tag v0.1.0 already exists on origin and points at the shipped commit.
# Run from anywhere: paths are resolved relative to this script (docs/).

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot          # docs/ -> repo root
$repo     = 'ashisht1812/runmyrepo'
$tag      = 'v0.1.0'
$asset    = Join-Path $repoRoot 'devlauncher\apps\desktop\release\runmyrepo-Setup-0.1.0.exe'
$notes    = Join-Path $PSScriptRoot 'release-notes-v0.1.0.md'

if (-not (Test-Path $asset)) { throw "Installer not found: $asset  (run 'pnpm package' in devlauncher/ first)" }

$expected = '608ECFD778C6DEC502671755780DE4FF243A53C2341139C1A19D7F53343D68C4'
$actual   = (Get-FileHash $asset -Algorithm SHA256).Hash
if ($actual -ne $expected) {
  Write-Warning "Checksum differs from the prepared notes."
  Write-Warning "  expected $expected"
  Write-Warning "  actual   $actual"
  Write-Warning "Update the SHA256 in $notes before publishing, or rebuild."
}

gh release create $tag $asset `
  --repo  $repo `
  --title 'runmyrepo v0.1.0 - Windows' `
  --notes-file $notes `
  --verify-tag

Write-Host "Published: https://github.com/$repo/releases/tag/$tag"
