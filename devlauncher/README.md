# runmyrepo — development workspace

This folder is the pnpm workspace for the **runmyrepo** desktop app.
For what the product does and how to get it, see the [main README](../README.md).

---

## Quick start

```bash
cd devlauncher    # from the repository root
pnpm install      # also rebuilds better-sqlite3 for Electron
pnpm dev          # run the desktop app
```

### Requirements

| Tool | Version |
| :--- | :--- |
| Node.js | 18+ |
| pnpm | 9+ |
| Windows | 10/11 for packaged desktop builds |
| macOS | Source build/test CI only today; signed installer and Finder-launched app validation are planned for v0.2 |

### Useful commands

| Command | Purpose |
| :--- | :--- |
| `pnpm dev` | Run the Electron desktop app |
| `pnpm build` | Production build |
| `pnpm preview` | Run the built app |
| `pnpm package` | Build the Windows installer (see [docs/RELEASING.md](../docs/RELEASING.md)) |
| `pnpm --filter @devlauncher/desktop package:mac` | Build macOS dmg/zip target on macOS (signing, notarization, and Finder-launched PATH validation still required for release) |
| `pnpm lint` | ESLint over source files (`scripts/lint.mjs` prunes fixtures and generated output) |

---

## Workspace layout

```text
devlauncher/
  apps/desktop/        # Electron main · preload · React renderer
  packages/shared/     # Models, schemas, shared logic
  packages/detectors/  # Stack detectors and README cross-checks
  docs/                # Architecture, setup engine, process engine, detectors
  tests/               # Validation harness, e2e fixtures
```

## What's inside the app

| Area | What you get |
| :--- | :--- |
| **Clone flow** | GitHub preview, destination picker, full setup or clone-only |
| **Dashboard** | Running instances, needs attention, insights |
| **Project** | Launch profiles, setup panel, logs, port conflict handling, open in editor / folder / terminal |
| **Settings** | Scan roots, cache, tooling paths where relevant |
| **Persistence** | SQLite-backed plans and checks; fast return visits |

---

## Documentation

| Doc | Contents |
| :--- | :--- |
| [docs/architecture.md](docs/architecture.md) | System map, catalog, UI behavior |
| [docs/setup-engine.md](docs/setup-engine.md) | Setup tiers, automation vs blockers |
| [docs/process-engine.md](docs/process-engine.md) | Launch, ports, processes |
| [docs/detector-overview.md](docs/detector-overview.md) | Detection overview |
| [docs/DETECTORS.md](docs/DETECTORS.md) | Full detector spec |
| [docs/AUTORUN_RELIABILITY.md](docs/AUTORUN_RELIABILITY.md) | Pipeline, diagnostics, failure taxonomy |
| [docs/MAC_SUPPORT.md](docs/MAC_SUPPORT.md) | macOS support scope, platform adapters, signing plan |

---

## Native modules

This repo is a pnpm workspace. You may see `node_modules` at the workspace root and under `apps/desktop`; both are expected.

`better-sqlite3` is rebuilt for Electron via `postinstall` in `apps/desktop` using `electron-rebuild -f -w better-sqlite3`. If rebuild fails with a file lock, close the app or IDE and run `pnpm install` again from the workspace root.

---

## Configuration (high level)

| Topic | Notes |
| :--- | :--- |
| **Scan roots** | Concrete folders (e.g. `E:\Projects`), not bare system drives; depth 1–10 (default 3). |
| **Launch** | Detector defaults (`npm run dev`, Nx/Turbo, `uvicorn`, …); commands editable per project in the app. |
| **Setup** | Inferred from files and `.env.example`; blockers when external services are mandatory. |
| **macOS status** | Shared source build/test CI is enabled; release support still requires signed/notarized packaging and Finder-launched PATH validation. See [docs/MAC_SUPPORT.md](docs/MAC_SUPPORT.md). |

---

## Troubleshooting

| Symptom | What to try |
| :--- | :--- |
| Project missing | Folder moved or deleted — fix the path or adjust scan roots. |
| Run disabled | Resolve the listed blocker, then re-scan. |
| Slow scan | Use a project folder as the scan root, not an entire drive. |
| Port keeps changing after Stop | Make sure the full process tree stopped; clear stray `node.exe` processes if needed. |
| Clone stuck on resolving deltas | Large repo — clone to a local disk path and avoid heavy cloud-sync folders. |

---

<div align="center">

**runmyrepo** — from repo to running app, with clarity.

Created by [Ashish Thorat](https://github.com/ashisht1812) · [LinkedIn](https://www.linkedin.com/in/ashishthorat) · [MIT](../LICENSE)

</div>
