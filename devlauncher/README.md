<div align="center">

# runmyrepo

### Intelligent local runtime for developers

**Clone or scan → detect the stack → plan setup → install safely → launch → remember.**

One desktop app that turns repositories into runnable projects—and keeps them in a catalog you can resume without hunting folders.

<p>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/license-MIT-5c6bc0?style=flat-square" alt="License MIT" /></a>
  <img src="https://img.shields.io/badge/platform-Windows-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows" />
  <img src="https://img.shields.io/badge/Electron-desktop-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node 18+" />
  <img src="https://img.shields.io/badge/React-UI-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React UI" />
</p>

[**Quick start**](#-quick-start) · [**Why this isn’t “just a script”**](#-why-this-isnt-just-a-script) · [**Docs**](#-documentation) · [**Honest limits**](#-honest-limits)

</div>

---

## At a glance

| | |
| :--- | :--- |
| **Paste URL → run** | Preview the repo, pick a folder, clone, walk the setup pipeline, launch with sensible defaults. |
| **Scan & catalog** | Add workspace roots (not bare drives); live watcher; recents, health, and logs in one place. |
| **Setup intelligence** | Lockfiles, monorepos (Nx, Turborepo, …), README hints, prerequisites, and **blockers** before a wasted run. |

Most products split “clone,” “env setup,” and “launcher.” runmyrepo **unifies** them so the happy path stays in one window.

---

## runmyrepo vs. a manual workflow

| | **Manual** | **runmyrepo** |
| :--- | :--- | :--- |
| **Discovery** | Read README, guess package manager, find the right folder | Detect stack + structure from manifests and repo layout |
| **Dependencies** | Remember which install command; fight peer-deps on the wrong PM | Planned install steps; Bun / npm / pnpm / Yarn where detected |
| **Services** | Surprise failures when Postgres/Redis aren’t up | Surfaces **blockers** and guidance instead of silent hangs |
| **Next session** | Re-open terminals, re-find ports | **Resume**: catalog, last run, health, logs |

---

## The flow

```mermaid
flowchart LR
  A[GitHub URL or scan root] --> B[Clone or index]
  B --> C[Detect stack]
  C --> D[Setup plan]
  D --> E[Deps · env · prerequisites]
  E --> F[Install & configure]
  F --> G[Run · port · logs]
  G --> H[Catalog & resume]
```

**Paste URL → Clone → Detect → Setup → Run → Track** — that’s the spine; everything else supports it.

---

## Why this isn’t “just a script”

- **Structured understanding** — Not every folder is “generic Node”: monorepo roots, weak roots, and tool-specific layouts matter.
- **What’s missing, early** — Toolchains, installs, `.env` gaps, and blockers **before** you hit Run.
- **README informs, files decide** — README enriches intent; `package.json` and lockfiles stay authoritative.
- **Pluggable detectors** — Node, Python, Go, Rust, .NET, and more — commands and ports adapt by project type.

Deeper behavior: [**AUTORUN reliability & diagnostics**](docs/AUTORUN_RELIABILITY.md) (pipeline, failure taxonomy, `auto-test-results`).

---

## Honest limits

runmyrepo is explicit about what it **will not** automate:

- **No database servers** — Postgres, MySQL, Mongo, Redis, etc. If localhost services are required, you’ll see a **blocker** and next steps; install services and **re-scan**.
- **No silent OS installers** — Node, Python, JDK, Docker Desktop: **detect**, link, **Re-check** after you install.
- **Docker** — Not required for every `npm install`; Compose may still be flagged when the repo truly expects it.
- **Auth & paths** — Private repos, bad URLs, or cloud-synced clone paths can fail; the UI explains instead of hanging.
- **Exotic stacks** — May classify as playbook/docs or need `.devlauncher.json` / manual steps.

If something can’t be done safely, **Run stays blocked** with a reason. That’s intentional.

---

## Quick start

From the **devlauncher** repo root:

```bash
pnpm install
pnpm dev          # desktop app (Electron)
pnpm build        # production build
pnpm preview      # run the built app
pnpm package      # Windows installer (see below)
```

- **Requires:** Node.js **18+**, **pnpm 9**
- **Packaging:** `pnpm package` builds `apps/desktop` via `scripts/run-desktop.js` → `apps/desktop/release/runmyrepo Setup x.x.x.exe`  
  Unpacked (faster to test): from `apps/desktop`, `pnpm package:dir` → `release/win-unpacked/`, or from repo root: `node scripts/run-desktop.js package:dir`

---

## What’s inside the app

| Area | What you get |
| :--- | :--- |
| **Clone flow** | GitHub preview, destination picker, full setup or clone-only |
| **Dashboard** | Running instances, needs attention, insights |
| **Project** | Launch profiles, setup panel, logs, port conflict handling, open in editor / folder / terminal |
| **Settings** | Scan roots, cache, tooling paths where relevant |
| **Persistence** | SQLite-backed plans and checks; fast return visits |

Full UI and data flow → [**docs/architecture.md**](docs/architecture.md).

---

## Documentation

| Doc | Contents |
| :--- | :--- |
| [docs/architecture.md](docs/architecture.md) | System map, catalog, UI behavior |
| [docs/setup-engine.md](docs/setup-engine.md) | Setup tiers, automation vs blockers |
| [docs/process-engine.md](docs/process-engine.md) | Launch, ports, processes |
| [docs/detector-overview.md](docs/detector-overview.md) | Detection overview |
| [docs/DETECTORS.md](docs/DETECTORS.md) | Full detector spec |

---

## Product vision (short)

- **Primary path:** Paste URL → preview → checklist → clone → install → configure → run; advanced: preview-only / clone-only.
- **Retention:** Recents, “changed since last opened,” health—pick up where you left off.
- **Clarity:** Running state in header/sidebar; dashboard sections for active work and attention items.

---

## Performance & reliability

- **Cache** — Version checks, setup plans, README summaries, health — stored locally. Clear from **Settings → Preferences → Cache**.
- **Background work** — Throttled setup analysis after large scans; many projects analyze when opened.
- **Windows processes** — Stop kills the **process tree** so ports free; app exit stops running project processes.

---

## Tech stack

| Layer | Choice |
| :--- | :--- |
| **OS** | Windows 10/11 |
| **Shell** | Electron |
| **UI** | React · TypeScript · Tailwind CSS |
| **Build** | Electron-Vite |
| **Data** | SQLite (better-sqlite3) |
| **Watch** | chokidar |
| **Validation** | Zod |

---

## Repo layout

```
devlauncher/
  apps/desktop/        # Electron main · preload · React renderer
  packages/shared/     # Models, schemas, shared logic
  packages/detectors/    # Stack detectors + README cross-check
  docs/                  # Architecture, setup, process, detectors
  examples/              # Sample .devlauncher.json
```

---

## Configuration (high level)

| Topic | Notes |
| :--- | :--- |
| **Scan roots** | Concrete folders (e.g. `E:\Projects`), not bare system drives; depth 1–10 (default 3). |
| **Launch** | `.devlauncher.json` or detector defaults (`npm run dev`, Nx/Turbo, `uvicorn`, …). |
| **Setup** | Inferred from files and `.env.example`; blockers when external services are mandatory. |

---

## pnpm workspace & native modules

This repo is a **pnpm workspace**. You may see `node_modules` at `devlauncher/node_modules` and `devlauncher/apps/desktop/node_modules` — both are expected.

`better-sqlite3` is rebuilt for Electron via **postinstall** in `apps/desktop` (`electron-rebuild -f -w better-sqlite3`). If rebuild fails (e.g. **EPERM**), close the app/IDE and run `pnpm install` from the repo root, or `pnpm run postinstall` from `apps/desktop`.

---

## Troubleshooting

| Symptom | What to try |
| :--- | :--- |
| Project “missing” | Folder moved or deleted — fix path or adjust scan roots. |
| Run disabled — resolve blockers | Install the required service (e.g. DB), then **Re-scan**. |
| Slow scan | Use a project folder as root, not an entire drive; reduce depth for huge trees. |
| Port keeps changing after Stop | Ensure full tree kill; clear stray `node.exe` if needed. |
| Clone stuck on “Resolving deltas” | Large repo — use a **local** disk path, avoid heavy cloud-sync folders. |
| Too many projects | Narrow scan roots or use exclusions in Settings. |

---

<div align="center">

**runmyrepo** — *from repo to running app, with clarity.*

Created by [Ashish Thorat](https://github.com/ashisht1812) · [LinkedIn](https://www.linkedin.com/in/ashishthorat) · MIT License

</div>
