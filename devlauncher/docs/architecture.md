# Architecture

How runmyrepo is structured: three capabilities in one app, and how data moves through the system.

## Three products in one

| Capability | What it is | Primary code areas |
|------------|------------|---------------------|
| **Instant runner** | Paste a GitHub URL → clone → setup → run | `ipc/clone.ipc.ts`, `git-clone-service.ts`, setup + launch services |
| **Dev launcher** | Catalog, scan roots, resume, insights, health | `scan-service.ts`, `watch-service.ts`, `inventory-service.ts`, renderer |
| **Setup intelligence** | Detect stack, plan deps/env, automate safe steps, block honestly | `detector-service.ts`, `packages/detectors`, `setup-analysis-service.ts`, `setup-run-service.ts` |

Together they form a single mental model: **URL or folder → inventory row → setup plan → running process with logs.**

## End-to-end data flow

1. **Input** — User pastes a GitHub URL (clone path) or adds **scan roots** (local folders).
2. **Clone** (URL only) — `git clone` with progress; destination `repo` or `repo-2`… if needed.
3. **Detect** — File signature at project root → pluggable detectors (first match wins) → `ProjectType`, framework, **suggested launch profiles** (command, args, expected ports).
4. **Persist** — SQLite: project row, launch profiles, hashes, optional `githubUrl`.
5. **Analyze setup** — Prerequisites (Tier 2), automated install steps (Tier 1), env copy/generate, **blockers** (Tier 3) when something cannot be automated.
6. **Run** — Spawn default profile; **port detection** from output + probes; stream logs; optional browser open.
7. **Track** — Running instances, last opened, config fingerprint (“changed since last opened”), file watcher sync for local trees.

## Main process modules (desktop app)

| Concern | Role |
|---------|------|
| `detector-service.ts` | Build `FileSignature`, `detect()`, Flutter/RN child-folder skip, Node README cross-check enrichment |
| `scan-service.ts` | Recursive scan under roots, `docs_playbook` for weak git-only leaves, debounced catalog rules |
| `watch-service.ts` | chokidar on scan roots → `syncSingleProject` / missing markers |
| `inventory-service.ts` | CRUD projects, profiles, GitHub URL lookup |
| `setup-analysis-service.ts` | `SetupPlan`: deps, env, services/costs, blockers |
| `setup-run-service.ts` | Execute Tier 1 steps; never silent system installers |
| `process-service.ts` | Start/stop/restart, port assignment, logs, Windows process tree kill |
| `github-api-service.ts` / `clone-preview-service.ts` | Repo metadata and lightweight preview before clone |

Shared types and Zod schemas live in `packages/shared`. Pluggable detectors live in `packages/detectors`.

## Local scan vs clone

- **Scan roots** walk the filesystem (depth-limited), skip `node_modules`, SDK paths, etc., and register one project per detected root.
- **Clone** registers the destination folder the same way after `detect()`, with optional `docs_playbook` when there is no runnable manifest.

See [detector-overview.md](./detector-overview.md) and [DETECTORS.md](./DETECTORS.md) for root signals and types. See [setup-engine.md](./setup-engine.md) and [process-engine.md](./process-engine.md) for setup tiers and the runtime layer.

## Product surface (UI) reference

High-level UI structure (desktop):

- **Header** — Greeting, aggregate run state, search, Settings.
- **Sidebar** — Pinned, Active, Recent, All projects; health dots; select opens **Resume** panel.
- **Dashboard** (no selection) — Paste URL hero, resume cards, Active / Needs attention / Recent / Insights.
- **Resume panel** (project selected) — Summary, “what is this”, expected ports, setup panel, health, launch + logs, port conflict resolution.

Implementation lives in `apps/desktop/src/renderer`. Detailed behavior:

### Layout

- **Header** — Logo, time-based greeting, system state (no active projects / N running / single project on port), search placeholder, Settings, Home.
- **Left sidebar** — Pinned, Active, Recent, All Projects (collapsible), with search. Each row shows: status dot, project name (with stack + last opened), favorite star. **Select a project** to open the right panel; Run and Open in editor live only in the right panel.
- **Main** — Dashboard when no project is selected.
- **Right panel (Resume Intelligence)** — Shown when a project is selected: project summary, last activity, actions, health, launch and logs.
- **Bottom** — Optional logs panel for running projects.

### Dashboard (no project selected)

- **Paste URL → Run** — Hero with GitHub URL input and primary button **Run this project**. Copy: "We will: clone the repo · install dependencies · configure environment · start the app." Guarantee line: "We set everything up and fix issues automatically." **Advanced** reveals Preview setup only / Clone only.
- **Resume where you left off** — Hero card for #1 recent + two smaller cards (name, last port, last error, one primary CTA).
- **Active Now** — Running projects with Open / Stop.
- **Needs Attention** — Projects with missing path or last run failed; explanation and Fix action.
- **Recently Used** — Quick access to recent projects.
- **Changed since last opened** — Projects whose key config changed since last open.
- **Insights** — e.g. "X projects inactive 30+ days".

### Right panel — Resume Intelligence (project selected)

- **Top** — Project name (from README title or project name), short description (README first heading + first paragraph, or generated from type/framework), path.
- **What is this?** — Plain-English one-liner for non-devs when heuristics match (e.g. "This is a web app you can run in your browser").
- **When you run this project** — Before Run: expected port(s) (e.g. http://localhost:3000) and whether the browser will open automatically (omitted or adjusted when the default command is tests only, e.g. `npm run test`).
- **README cross-check (Node)** — For some libraries, an informational line explains that the README’s primary command is **tests**, not a dev server, so **Run** matches that intent.
- **Last activity** — Last opened, last commit, last run port; running state when applicable.
- **Actions** — Run, Open in browser (when running), Open in editor (VS Code then Cursor), Resume project, Favorite, Close.
- **Setting things up / Your app is running** — While starting: "Setting things up…" and "Starting app…". When running: "Your app is running" with Open URL and **Open in browser**.
- **Health** — Shown only when there are issues: broken path, missing dependencies, last run failed, port conflict.
- **Port conflict** — Resolve with "Kill process & continue" or "Use next port".
- **Setup panel** — When the project needs setup, runmyrepo shows: system prerequisites (Node, Python, Docker, JDK, etc.), project dependencies (npm install, pip install, etc.), environment (.env from .env.example), and any **blockers** (e.g. database or Docker required but not available). Run is disabled until blockers are resolved; you get install links and a "Re-scan project" action for blockers.
- **Services and costs** — Detected API keys and services (AI, payment, database, etc.) from .env and dependencies, with free/paid tier labels.
- **Launch** — Run button when idle; starting/running state with Open in browser, Restart, Stop; live logs.

### Clone from GitHub

- **Run this project** — Paste a GitHub URL and click **Run this project**. runmyrepo fetches a lightweight preview, then shows: **This project is ready to run**, checklist (e.g. Most setup is automatic, 1 thing needed: OpenAI API key, Ready in ~3 minutes), and guarantee. One click starts clone → install → configure → run. **Advanced** offers Preview setup only (see what’s needed without cloning) and Clone only.
- **Clone destination** — You must **choose a folder** before the setup pipeline or "Start clone" is shown. The flow is: paste URL → see repo info → **Choose folder** (or confirm the last-used path) → then setup preview and clone actions. Prefer a **local folder** (e.g. `E:\Projects`, `C:\Dev`). Cloning into OneDrive, Dropbox, or other synced folders is blocked with a clear error; the app suggests a local path. The destination is shown prominently with a "Change folder" option; if the folder already exists, a note explains the clone will use a suffix (e.g. `repo-2`). For large repos, "Resolving deltas" can take 1–2 minutes — the UI shows "Still working…" during that phase.
- **Setup pipeline** — After clone, the pipeline shows: Analyze → Check prerequisites → Install dependencies → Configure environment → Ready to launch. Install step shows an indeterminate progress bar, elapsed time ("Xs elapsed"), and a **Cancel** link. Pending steps show "Waiting for dependencies…" / "Will start after setup completes". The **Run** button stays disabled with label "Setting up…" until setup completes, then becomes "Run this project". A small timer shows "Setup started Xs ago".

### Catalog and launch

- **Scan roots** — Add **folders** (e.g. `E:\Projects`, `D:\Dev`), not bare drives like `E:\`. Depth per root: 1–10 (default 3).
- **Live catalog sync** — File watcher updates the inventory when you add, move, or delete project folders; ignores `node_modules`, `.venv`, and similar churn.
- **Smart naming** — Name source: saved name → `package.json` / `pyproject.toml` / `.csproj` → folder → path; avoids type-only labels (e.g. "Node"); "parent — folder" for generic names; duplicate names disambiguated.
- **README summary** — First heading + first paragraph (max 2 lines) parsed and cached per project for the right-panel description.
- **One project per folder** — Matched by path and content hash; no duplicate "missing" entries.
- **Launch** — Run default profile; port from process output; open in system browser; start/stop/restart and live logs in the app. **Nx** and **Turborepo** monorepos are detected: launch uses `npx nx serve <project>` or `npx turbo run dev` when present.
- **Library-style Node packages** — Folders that look like publishable npm libraries (name/version, `main`/`exports`, no `start`/`dev`) are still guided toward setup when they have **test/lint/check**-style scripts (e.g. `npm test`). Default launch can be **`npm run test`** (or `lint`) when there is no dev server script — so README-driven workflows like “clone → install → test” work without pretending there is a localhost app.
- **README cross-check (Node)** — If stack heuristics suggest a **web app** but `package.json` has no dev-server scripts and the README documents **`npm test`** (or pnpm/yarn test) and does not describe localhost / `npm run dev` / similar, runmyrepo **lowers detection confidence** and shows a short **README cross-check** note in the project panel. That steers expectations: **Run** may mean **tests**, not a browser dev server. Manifests and lockfiles stay authoritative; README is **enrichment**, not a replacement for `.env` or `package.json` parsing. Details: **[DETECTORS.md](./DETECTORS.md)** (Node section).
- **Open in editor** — Tries VS Code, then Cursor.
- **Changed since last opened** — Fingerprint of key config files; "Changed" badge and dashboard section when config changed.
