# Releasing runmyrepo

This checklist is for a Windows production release from the workspace root.

## Prerequisites

- Node.js 18+ and pnpm 9+
- Windows 10/11
- A clean working tree, except intentional release changes
- Code-signing certificate configured through Electron Builder environment variables for public distribution

## Release Checklist

1. Install dependencies and rebuild native modules:

   ```bash
   pnpm install
   ```

2. Run the production gates:

   ```bash
   pnpm lint
   pnpm typecheck
   pnpm test
   pnpm build
   pnpm smoke
   ```

3. Remove stale local packaging artifacts if this is a public build:

   ```powershell
   Remove-Item -Recurse -Force apps\desktop\release
   ```

4. Build an unpacked package and smoke-check it manually:

   ```bash
   pnpm package:dir
   ```

   Launch `apps/desktop/release/win-unpacked/runmyrepo.exe`, add a small scan root, open Settings, and verify that Quit stops any app-started dev server.

5. Build the installer:

   ```bash
   pnpm package
   ```

6. Verify the installer output under `apps/desktop/release`:

   - `runmyrepo-Setup-<version>.exe`
   - `runmyrepo-Setup-<version>.exe.blockmap`
   - No stale legacy installer artifacts in the folder
   - Signature present if this is a public release

## macOS (not yet shipped)

`pnpm --filter @devlauncher/desktop package:mac` builds dmg/zip targets, but only on a mac (see [MAC_SUPPORT.md](MAC_SUPPORT.md) for the full platform plan). Before the first public mac release:

- Add a 512x512+ `apps/desktop/build/icon.png` (or `icon.icns`) — the current `icon.ico` is Windows-only, so the mac build falls back to the default Electron icon.
- Sign and notarize (`CSC_LINK`/`APPLE_ID` env vars); unnotarized apps are blocked by Gatekeeper unless the user right-click-opens.
- Smoke-test launch/setup flows on macOS — main-process code paths are `win32`-guarded but have not been exercised on a mac.

## Distribution Notes

Unsigned local builds work for testing, but Windows SmartScreen will warn users. Configure signing before broad distribution.

The release folder is generated output and should not be committed.
