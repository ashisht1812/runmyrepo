# Mac Support Scope

Mac support is a v0.2 platform expansion, not a v0.1 Windows launch blocker. The app architecture is mostly portable, but macOS needs deliberate work around GUI-app environment loading, process cleanup, packaging, and signing.

## Summary

RunMyRepo can keep Windows support and add Mac support by introducing platform adapters beside the existing Windows behavior. The target shape is:

```text
shared app logic
  -> platform adapter
      -> windows implementation
      -> mac implementation
```

Most of the React UI, project inventory, README parsing, setup plan model, launch profile model, GitHub clone flow, health checks, logs, and Electron shell can remain shared.

The critical Mac risk is PATH resolution. A macOS app launched from Finder, Dock, Spotlight, or Login Items does not inherit the same PATH as Terminal. Homebrew, nvm, fnm, asdf, Volta, Bun, Cargo, and Python shims may be invisible unless RunMyRepo explicitly reconstructs the user's login-shell environment.

## Strategic Recommendation

Ship v0.1.0 as Windows-only. Treat Mac as v0.2.

Reasons:

- Windows launch path is already close to green.
- Mac doubles the support surface right before first release.
- Code signing and notarization require Apple-specific setup.
- Real testing requires a Mac or macOS CI runner.
- PATH bugs on Mac produce confusing failures: tools work in Terminal but not in the app.

## Current Portable Foundation

Already mostly portable:

- Electron and React UI.
- SQLite storage through Electron rebuild.
- Node `path` use in many services.
- `shell.openExternal` and `shell.openPath` in several flows.
- Some command discovery already branches by platform, for example `apps/desktop/src/main/services/node-bin.ts`.
- Some process cleanup code already has a Unix process group concept, though it needs validation.

## Work Areas

### A. PATH and Toolchain Discovery

This is the make-or-break layer.

Mac implementation should:

- Load the user's login shell PATH once at startup, likely with `$SHELL -ilc 'printf %s "$PATH"'`.
- Merge known Mac tool paths:
  - `/opt/homebrew/bin`
  - `/usr/local/bin`
  - `/usr/bin`
  - `/bin`
  - `~/.bun/bin`
  - `~/.cargo/bin`
  - common Volta, nvm, fnm, and asdf shim locations
- Cache the resolved PATH and use it for setup analysis, dependency install, and launch.
- Avoid shell interpolation for user-controlled paths and commands.

Windows-coupled code to isolate:

- `apps/desktop/src/main/services/setup-analysis-service.ts`
  - `augmentPathWithWinLoginPath`
  - PowerShell PATH reads
  - `where.exe cargo`
  - package-manager location debug checks
- `apps/desktop/src/main/services/setup-run-service.ts`
  - PATH augmentation
  - cargo/Python/package-manager setup assumptions
- `apps/desktop/src/main/services/process-service.ts`
  - Bun PATH augmentation
  - Python lookup through `where.exe`
- `apps/desktop/src/main/infra/resolve-uv-win32.ts`
  - Windows-only uv/Python rewrite helpers

Recommended adapter:

```text
apps/desktop/src/main/platform/
  index.ts
  windows.ts
  mac.ts
  types.ts
```

Initial methods:

- `getLoginShellPath(): string | null`
- `augmentToolPath(envPath: string, cwd?: string): string`
- `findExecutable(name: string, cwd?: string): string | null`
- `resolvePackageManagerCommand(name: string, cwd?: string): string`

### B. Process and Port Management

Functional Mac blockers:

- Port to PID lookup.
- Killing a process by PID.
- Killing a process tree.
- Ensuring Stop frees the port after npm/pnpm/yarn spawns child processes.

Windows-coupled code:

- `apps/desktop/src/main/services/process-service.ts`
  - `getPidUsingPort`
  - `getPidUsingPortSync`
  - `killProcess`
  - `taskkill /T /F`
  - `Win32_Process` process creation time helpers

Mac equivalents:

- Port to PID:
  - `lsof -nP -iTCP:<port> -sTCP:LISTEN -t`
- Kill process:
  - `kill -TERM <pid>`, then `kill -KILL <pid>` if needed
- Kill process group:
  - Spawn long-running child processes with `detached: true` on Unix.
  - Kill with `process.kill(-pid, "SIGTERM")`, then `SIGKILL` fallback.

Important detail: process-group kill only works if the launched process is created as a process group leader. That likely means setting `detached: process.platform !== "win32"` for app launch children, then verifying that Stop kills the full npm -> node -> vite tree.

### C. Open Folder, Terminal, and Editor

Windows-coupled code:

- `apps/desktop/src/main/ipc/launch.ipc.ts`
  - Windows Terminal `wt`
  - `cmd /K cd /d`
  - `code.cmd` and `cursor.cmd`

Mac implementation:

- Open folder:
  - `shell.openPath(folderPath)` is likely enough.
- Open terminal:
  - Minimum: `open -a Terminal <folderPath>`
  - Better: AppleScript to open Terminal and `cd` to the path.
- Open editor:
  - Try CLI: `code`, `cursor`
  - Fallback app bundle names:
    - `open -a "Visual Studio Code" <folderPath>`
    - `open -a "Cursor" <folderPath>`

### D. Packaging, Signing, and Notarization

Current desktop package config is Windows-only in `apps/desktop/package.json`.

Mac additions:

- Add `mac` electron-builder target:
  - `dmg`
  - `zip`
- Add `.icns` icon.
- Set bundle identifier.
- Configure hardened runtime.
- Add entitlements.
- Add Apple Developer ID signing.
- Add notarization.

Hard requirement:

- A physical Mac, macOS build runner, or hosted macOS CI runner is required to build, sign, notarize, and test honestly.
- Apple Developer Program membership is required for a release-quality signed and notarized app.

Without signing/notarization, Gatekeeper friction will be worse than Windows SmartScreen friction.

### E. UX and Path Assumptions

Audit for Windows-specific text and path assumptions:

- Drive-letter examples like `E:\Projects`.
- Backslash-only examples.
- System drive guards.
- "Rust toolchain (Windows)" copy.
- Scan-root warnings that assume `C:\`.
- Terminal/help text that mentions PowerShell or Windows commands.

Mac variants:

- Example scan root: `/Users/<name>/Projects`.
- Warn on scanning the whole `$HOME`, `/`, `/Applications`, or system folders.
- Prefer shell-neutral copy where possible.

### F. CI and Validation

Add a macOS CI runner after platform adapters exist.

Current concern:

- Some validation harnesses are PowerShell-oriented, for example `run-e2e-full-matrix.ps1`.

Mac CI should cover:

- Install dependencies.
- Build Electron app.
- Run lint.
- Run setup-analysis unit tests.
- Run a small launch smoke test for a Node/Vite app.
- Verify Stop frees the port.

## Suggested Milestones

### Milestone 1: Platform Adapter Skeleton

- Add `platform/` adapter interfaces.
- Move port lookup, process kill, terminal open, editor open, and login PATH behind the adapter.
- Preserve Windows behavior exactly.

### Milestone 2: Mac Dev Build

- Add Mac implementation for:
  - login-shell PATH
  - executable lookup
  - `lsof` port PID lookup
  - Unix process group kill
  - terminal/editor opening
- Add `mac` package target without signing first.
- Verify on Apple Silicon from a local dev checkout.

### Milestone 3: Common Repo Parity

Smoke test:

- Vite/React app.
- Next.js app.
- pnpm workspace app.
- Bun app.
- Python web app.
- Docker Compose app.

Pass criteria:

- Clone works.
- Setup detects/install dependencies.
- Run starts the app.
- Open browser works.
- Stop frees the port.
- Logs remain readable.

### Milestone 4: Signing and Notarization

- Add Developer ID signing.
- Add hardened runtime and entitlements.
- Add notarization and stapling.
- Validate on a clean Mac user account.

### Milestone 5: Public Mac Beta

- Mark Mac as beta if parity is incomplete.
- Collect issue templates with:
  - macOS version
  - Apple Silicon vs Intel
  - install method for Node/Bun/Python
  - output of `echo $PATH` in Terminal
  - runmyrepo diagnostics

## Rough Effort

Approximate scope for launch-quality Mac support:

- PATH/toolchain layer: 1-2 weeks.
- Process, port, terminal, editor adapters: 3-5 days.
- Packaging, signing, notarization: 3-5 days, assuming Apple account and Mac are ready.
- UX/path copy audit: 2-3 days.
- CI/test harness: 2-3 days.
- Real-world repo shakedown: 1 week.

Total: 3-5 focused weeks for solid parity.

## Non-Goals for v0.2

- Perfect desktop-app verification for native Mac GUI apps.
- Full Intel parity on day one if Apple Silicon is the primary target.
- Supporting every shell manager edge case before beta.
- Replacing Windows behavior.

## Decision Record

Mac support should extend the existing app, not fork it. Keep Windows as the stable v0.1 target, then add Mac through platform adapters with real hardware validation and signed release packaging.
