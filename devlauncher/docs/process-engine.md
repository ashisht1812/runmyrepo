# Process engine

How runmyrepo **runs** projects after setup: spawn, logs, ports, and clean shutdown.

## Responsibility

`apps/desktop/src/main/services/process-service.ts` owns:

- **Start** — Resolve launch command (respect lockfile hints, e.g. pnpm), spawn child process, attach stdout/stderr to the log service.
- **State** — Track instances (`starting` → `running` / `failed`), notify renderer (`launch:state`).
- **Ports** — Parse common dev-server output, progressive **probing** when needed (`port-detector.ts`, `launch-probe.ts`), avoid collisions with other runmyrepo instances.
- **Conflict handling** — Detect listener PID on Windows (`netstat`), optional kill or “use next port”.
- **Stop / restart** — On Windows, **`taskkill /T /F`** on the process tree so child processes (e.g. `node` under `npm`) exit and ports free; brief delay before restart.
- **Quit** — Stop all project processes when the app exits; optional orphan cleanup via PID file.

Launch profiles come from detectors, README hints, or `.runmyrepo.json` / `.devlauncher.json`; the default profile is used unless the user picks another.

## Honest limits

- If the **launch command** or **working directory** is wrong, spawn fails with a clear message (`ENOENT`, etc.).
- **Blockers** from the setup engine still prevent start when `getLaunchBlockedReason` says so.
- We infer **ports** from output; exotic tooling may need a moment longer or manual “Open URL”.

## Platform notes

Today’s docs and hardening focus on **Windows** (netstat, taskkill). Behavior on other platforms may differ where noted in code.

## Related docs

- [architecture.md](./architecture.md) — full pipeline  
- [setup-engine.md](./setup-engine.md) — what must be true before launch  
