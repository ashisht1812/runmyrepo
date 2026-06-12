<div align="center">

<code>{ run: "myrepo" }</code>

# Paste a GitHub URL.  
# Skip the README.

**runmyrepo clones, detects the stack, installs, configures, and launches repositories locally — running in minutes, not afternoons.**

Works with GitHub repos and existing local projects. The setup, launch, logs, and catalog all run on your machine.

<p>
  <a href="https://github.com/ashisht1812/runmyrepo/releases/latest"><img src="https://img.shields.io/badge/Download_for_Windows-Free-22c55e?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" /></a>
  <a href="https://runmyrepo.com"><img src="https://img.shields.io/badge/Website-runmyrepo.com-111827?style=for-the-badge" alt="runmyrepo website" /></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/license-MIT-22c55e?style=for-the-badge" alt="MIT license" /></a>
</p>

<p>
  <img src="https://img.shields.io/badge/platform-Windows_10%2F11-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows 10/11" />
  <img src="https://img.shields.io/badge/Runs-locally-22c55e?style=flat-square" alt="Runs locally" />
  <img src="https://img.shields.io/badge/Local_desktop_app-111827?style=flat-square" alt="Local desktop app" />
  <img src="https://img.shields.io/badge/Setup_blockers_explained-111827?style=flat-square" alt="Setup blockers explained" />
</p>

[Get it](#get-it) · [How it works](#from-url-to-running-app-in-three-steps) · [Features](#built-for-how-developers-actually-work) · [Badge](#add-a-runmyrepo-badge-to-your-repo) · [Development](#development)

</div>

---

```text
$ Paste: github.com/cruip/open-react-template
  Cloning repository...
  Detected: Next.js + TypeScript + Prisma
  ✓ Checking prerequisites (Node 18 ✓)
  Installing dependencies (pnpm)...
  Configuring .env...
✅ Running at http://localhost:3000 → Open in browser
```

## Get it

| Option | Details |
| :--- | :--- |
| **Installer** | Download `runmyrepo-Setup-<version>.exe` from [Releases](https://github.com/ashisht1812/runmyrepo/releases/latest). Windows 10/11, 64-bit. |
| **From source** | Requires Node.js 18+ and pnpm 9. Clone this repo, install dependencies, and run the desktop app. |

```bash
git clone https://github.com/ashisht1812/runmyrepo.git
cd runmyrepo/devlauncher
pnpm install
pnpm dev
```

> **First install?** Windows may show a SmartScreen warning for new apps. Click **More info** → **Run anyway**. runmyrepo is open source and MIT licensed.

---

## From URL to running app in three steps

| Step | What runmyrepo does |
| :--- | :--- |
| **01 · Paste any GitHub URL** | Preview the repo before cloning. See detected stack, likely setup steps, and what the run will do. |
| **02 · Automatic detection and setup** | Detects framework, package manager, monorepos, environment files, prerequisites, and external service needs. Installs safe dependencies and prepares `.env` where possible. |
| **03 · One-click launch** | Starts the selected launch profile, tracks the process tree, detects ports, opens the browser when a URL is available, and keeps logs attached to the project. |

No `devcontainer.json`. No `.gitpod.yml`. No nix flakes. Just paste and run.

---

## What happens when you click Run

```mermaid
flowchart LR
  A[Clone repo] --> B[Detect stack]
  B --> C[Install deps]
  C --> D[Configure env]
  D --> E[Start server]
  E --> F[Open browser]
  F --> G[Catalog for next time]
```

Some steps are automatic. Some are intentionally blocked when they need your input, such as missing API keys, unavailable database services, or OS-level toolchains.

---

## Already have projects? We handle those too.

Point runmyrepo at your workspace and it scans existing projects. It groups them by folder, detects frameworks, tracks health, and shows what is ready to run.

| Project catalog | Why it matters |
| :--- | :--- |
| **Auto-scan folders** | Finds projects with `package.json`, `requirements.txt`, `Dockerfile`, and other stack signals — no manual registration. |
| **Grouped and searchable** | Filter by framework, status, folder, or project name. |
| **Health at a glance** | See ready projects, setup blockers, missing dependencies, and last run state. |
| **Resume later** | Re-open a project with its launch profile, logs, ports, and previous setup context intact. |

---

## Know what works. Fix what doesn't.

Every project gets a setup and launch health check. runmyrepo automates safe steps and clearly explains what needs your input.

```text
Ready to run              7   dependencies installed, environment configured
Needs setup               2   missing API keys or configuration
Missing dependencies      1   package install required

Example diagnostics:
⚠ Missing API key: STRIPE_SECRET_KEY
  → Paste your key to continue

⚠ PostgreSQL not running on :5432
  → Start the service or switch to SQLite

✓ Dependencies installed
✓ .env configured (8 set, 2 need input)
✓ Ready to launch
```

---

## Works with local code and authenticated repos

runmyrepo scans local projects directly. GitHub repos clone through your local Git setup, so authenticated repos can work when your machine already has access; auth failures are surfaced instead of hidden.

| Privacy promise | Meaning |
| :--- | :--- |
| **Local runner** | Projects are cloned, installed, launched, logged, and cataloged on your machine. |
| **Git auth stays normal** | Private repo access depends on your existing Git/GitHub credentials. |
| **Explicit blockers** | If a step needs a service, API key, or toolchain, you see the reason before running. |

---

## Built for how developers actually work

| Feature | What you get |
| :--- | :--- |
| **Understands repos automatically** | Detects stack, framework, package manager, prerequisites, run commands, ports, and monorepo structure. |
| **Sets up environment files** | Copies `.env.example`, generates safe local secrets, fills common defaults, and flags real keys that need you. |
| **Avoids port chaos** | Detects running ports, tracks launched processes, and helps recover from conflicts. |
| **Clean start and stop** | Stops the full process tree so ports are released and background processes do not linger. |
| **Catalogs every project** | Searchable inventory organized by folder, framework, health, and last run. |
| **Explains blockers** | Databases, Docker, API keys, missing runtimes, and failed installs show named next steps. |

---

## How it compares

| Feature | **runmyrepo** | Gitpod | Codespaces | `npx` / package scripts | Manual setup |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Runs locally | ✅ | ❌ | ❌ | ✅ | ✅ |
| Auto-detects stack | Most common stacks | ❌ | ❌ | ❌ | ❌ |
| Auto-configures `.env` | Common cases | ❌ | ❌ | ❌ | ❌ |
| No repo-side config | ✅ | ❌ | ❌ | ❌ | ❌ |
| Works with local folders | ✅ | ❌ | ❌ | Partial | ✅ |
| Explains setup blockers | ✅ | ❌ | ❌ | ❌ | ❌ |
| Keeps project catalog | ✅ | ❌ | ❌ | ❌ | ❌ |

Results vary by repository structure and dependencies. The goal is not magic; it is a clear local path from repo to running app.

---

## Add a runmyrepo badge to your repo

Let contributors open your project directly in runmyrepo:

[![Run in RunMyRepo](https://runmyrepo.com/badge.svg)](https://runmyrepo.com/run?repo=OWNER/REPO&utm_source=badge&utm_campaign=readme&utm_medium=github)

```md
[![Run in RunMyRepo](https://runmyrepo.com/badge.svg)](https://runmyrepo.com/run?repo=OWNER/REPO&utm_source=badge&utm_campaign=readme&utm_medium=github)
```

Replace `OWNER/REPO` with your GitHub repo path. When contributors click the badge, runmyrepo opens with your repo pre-loaded.

---

## Honest limits

runmyrepo is explicit about what it will not automate:

- **No database servers installed for you** — Postgres, MySQL, MongoDB, Redis, and similar services show as blockers with next steps.
- **No silent OS-level installers** — Node, Python, JDK, Docker Desktop, and other toolchains are detected; you install them, then re-check.
- **No guessing when it is unsafe** — Ambiguous or risky steps stay blocked with a reason.
- **No cloud execution** — Local-first is the point; runmyrepo does not become a hosted runner.
- **Exotic stacks may need manual help** — Launch commands are editable per project.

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

---

## Development

The app lives under `devlauncher/` because this project started with a legacy folder name. Workspace packages are `@devlauncher/*`.

```bash
cd devlauncher    # from the repository root
pnpm install
pnpm dev          # run the desktop app
pnpm build        # production build
pnpm package      # Windows installer
```

```text
devlauncher/
  apps/desktop/        # Electron main, preload, React renderer
  packages/shared/     # Models, schemas, shared logic
  packages/detectors/  # Stack detectors and README cross-checks
  docs/                # Architecture, setup engine, process engine, detectors
```

### Requirements

| Tool | Version |
| :--- | :--- |
| Node.js | 18+ |
| pnpm | 9+ |
| Windows | 10/11 for packaged desktop builds |

### Useful commands

| Command | Purpose |
| :--- | :--- |
| `pnpm dev` | Run the Electron desktop app |
| `pnpm build` | Build the desktop app |
| `pnpm package` | Build a Windows installer |
| `pnpm lint` | Run ESLint over source files |

### Native modules

This repo is a pnpm workspace. You may see `node_modules` at the repo root and under `apps/desktop`; both are expected.

`better-sqlite3` is rebuilt for Electron via `postinstall` in `apps/desktop` using `electron-rebuild -f -w better-sqlite3`. If rebuild fails with a file lock, close the app or IDE and run `pnpm install` again from the repo root.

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
