# runmyrepo

**runmyrepo is an intelligent local runtime that turns any repo into a running app automatically** — clone, infer stack, plan setup, install what’s safe, launch, and remember it in one catalog. It’s also where you **resume** work: recent projects, health, and logs without digging through folders.

```mermaid
flowchart TD
  A[GitHub URL or local folder] --> B[Clone or scan]
  B --> C[Detect stack + structure]
  C --> D[Analyze setup]
  D --> E[Deps · env · prerequisites · blockers]
  E --> F[Install + configure]
  F --> G[Run + detect port]
  G --> H[Track + resume later]
```

**Paste URL → Clone → Detect → Setup → Run → Track** — that’s the spine; everything else supports it.

---

## Three capabilities (one app)

| | |
|--|--|
| **Instant runner** | Paste a URL → clone → setup → run (the viral path). |
| **Dev launcher** | Scan roots, live catalog, resume, insights — retention. |
| **Setup intelligence** | Detection + planning + safe automation — the moat. |

Most teams would ship these as three tools; runmyrepo unifies them. The README stays short; **deep docs** live under [`docs/`](docs/).

**Reliability & diagnostics:** See [`docs/AUTORUN_RELIABILITY.md`](docs/AUTORUN_RELIABILITY.md) for the pipeline, failure taxonomy, and how to read **`auto-test-results.md` / `auto-test-results.json`** (pass rate by category, taxonomy counts, optional baseline compare).

---

## Why it’s not “just a script”

- **We understand repo structure** — Manifests, lockfiles, monorepo tools (Nx, Turborepo), and weak roots; we don’t treat every folder as generic.
- **We detect what’s missing** — Toolchains, installs, `.env` gaps, and **blockers** before you waste a run.
- **We don’t blindly run commands** — README **enriches** intent (e.g. library + tests vs dev server); `package.json` and lockfiles stay authoritative.
- **We adapt by project type** — Pluggable detectors (Node, Python, Go, …) pick commands and ports; not one-size-fits-all.

---

## Failure honesty (read this first)

runmyrepo is upfront about what it **will not** do:

- **We don’t install databases** (Postgres, MySQL, Mongo, Redis, …) or run them as services. If your app needs them on localhost, we surface a **blocker** and links — you install and **re-scan**.
- **We don’t run OS installers** for Node, Python, JDK, Docker Desktop, etc. We **detect**, link, and let you **Re-check**.
- **Docker** is not required for `npm install`. Compose may still be flagged when the project truly expects Docker or services you don’t have.
- **Private repos / bad URLs / synced folders** — Auth, network, and cloning into OneDrive-style paths can fail; the UI explains rather than hanging silently.
- **Exotic or undocumented stacks** — Detection may fall back to `docs_playbook` or need your `.devlauncher.json` / manual fixes.

If something can’t be automated safely, we **block Run** and say why. That’s intentional.

---

## Quick start

From the repo root:

```bash
pnpm install
pnpm dev          # run the desktop app (Electron)
pnpm build        # build for production
pnpm preview      # run the built app
pnpm package      # build + Windows installer (release/runmyrepo Setup x.x.x.exe)
```

Packaging runs the `apps/desktop` workspace via `scripts/run-desktop.js`. From **`apps/desktop`** you can also run `pnpm package` or `pnpm package:dir` (unpacked app under `release/win-unpacked/`, faster for testing). From the repo root without `cd`, unpacked build: `node scripts/run-desktop.js package:dir`.

Requires **Node.js 18+** and **pnpm 9**.

---

## Key features (short)

- **Paste GitHub URL → Run** — Preview, choose folder, clone, setup pipeline, then launch.
- **Scan roots** — Add folders (not bare drives); depth 1–10; live file-watcher sync.
- **Resume** — Recent, pinned, “changed since last opened”, health, logs, Open in editor (VS Code / Cursor).
- **Ports** — Detect from output + probes; resolve conflicts (kill tree on Windows / next port).
- **Cache** — SQLite-backed plans and checks; fast second launch.

**Full UI and catalog behavior** → [docs/architecture.md](docs/architecture.md).

---

## Documentation

| Doc | Contents |
|-----|----------|
| [docs/architecture.md](docs/architecture.md) | System map, three-in-one product, data flow, detailed UI reference |
| [docs/setup-engine.md](docs/setup-engine.md) | Setup tiers, automation vs blockers |
| [docs/process-engine.md](docs/process-engine.md) | Launch, ports, processes, shutdown |
| [docs/detector-overview.md](docs/detector-overview.md) | Short intro to stack detection |
| [docs/DETECTORS.md](docs/DETECTORS.md) | Full detection spec (canonical) |

---

## Product vision

- **Paste URL → Run** — Primary path: preview, checklist, clone → install → configure → run; Advanced: preview-only / clone-only.
- **Resume first** — Hero, recents, “changed since last opened” so you pick up where you left off.
- **State at a glance** — Header/sidebar running state; dashboard sections for active, needs attention, insights.

---

## Performance and scale

- **Persistent cache** — Version checks, setup plans, README summaries, health — cached in SQLite. Clear in Settings → Preferences → Cache.
- **Background setup** — Throttled analysis after scan; many projects defer until open.
- **File watcher** — Starts a few seconds after window create so the UI paints first.

---

## Process and ports (Windows)

- **Stop / Restart** — Stopping kills the **entire process tree** (`taskkill /T /F`) so ports free; short wait before restart.
- **Quit** — Running project processes are stopped on app exit.

---

## Packaging and distribution

- **Windows installer** — From `apps/desktop`: `pnpm package` → `release/runmyrepo Setup x.x.x.exe` (NSIS, x64).
- **Unpacked** — `pnpm package:dir` → `release/win-unpacked/`.
- **Icon** — Optional `resources/icon.ico` in `apps/desktop`.
- **First run** — Empty DB: clone hero + prompt to add a scan root.

---

## Tech stack

- **OS:** Windows 10/11  
- **Shell:** Electron  
- **Runtime:** Node.js  
- **Frontend:** React + TypeScript + Tailwind CSS  
- **Build:** Electron-Vite  
- **Database:** SQLite (better-sqlite3)  
- **File watching:** chokidar  
- **Validation:** Zod  

---

## Repo structure

```
devlauncher/
  apps/desktop/           — Electron main + preload + React renderer; setup, launch, scan, detectors
  packages/shared/        — Models, schemas, shared utils
  packages/detectors/     — Pluggable detectors + Node README cross-check
  docs/                   — architecture, setup-engine, process-engine, detector-overview, DETECTORS.md
  examples/               — Example .devlauncher.json
```

---

## Configuration

- **Scan roots** — Folder paths (e.g. `E:\Projects`), not bare drives. Depth 1–10 (default 3).
- **Launch** — `.devlauncher.json` or detector defaults (e.g. `npm run dev`, Nx/Turbo, `uvicorn`, …).
- **Setup** — Inferred from files and `.env.example`; blockers when external services are required.

---

## Node modules and pnpm workspace

This repo uses a **pnpm workspace**. You will see `node_modules` at **`devlauncher/node_modules`** (hoisted) and **`devlauncher/apps/desktop/node_modules`** (so scripts with `cwd` in `apps/desktop` resolve). Both are normal; do not delete the nested one expecting a single root-only layout.

### Native modules (better-sqlite3) and Electron

`better-sqlite3` is rebuilt for Electron’s ABI via **postinstall** in `apps/desktop`:

```bash
electron-rebuild -f -w better-sqlite3
```

If rebuild fails (**EPERM**, etc.): close runmyrepo/IDE, run `pnpm install` from repo root, or `pnpm run postinstall` from `apps/desktop`.

---

## Troubleshooting

- **Project "missing"** — Folder moved/deleted; fix path or remove scan root.
- **Run disabled — "Resolve blockers"** — Install the required service (e.g. DB), then **Re-scan project**.
- **Slow scan** — Use a folder as root, not `E:\`; narrow depth or exclusions for huge monorepos.
- **Port keeps incrementing after Stop** — Use a build with full process-tree kill; clear stray `node.exe` if needed.
- **Clone stuck on "Resolving deltas"** — Large repos; prefer a **local** destination, not synced cloud folders.
- **Too many projects listed** — Point scan roots at workspaces you care about, or use Settings exclusions.
