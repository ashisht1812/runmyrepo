# runmyrepo

**Turn any GitHub repo into a running app in minutes** — especially repos that usually don’t “just run” from the README alone.

Independent personal project: I built this to spend less time fighting installs and more time in the code.

<p align="center">
  <img src="docs/images/demo.gif" alt="Demo: paste a GitHub URL, click Run, open the running app in the browser" width="720" />
</p>

*Add a short screen recording as [`docs/images/demo.gif`](docs/images/README.md). Until that file exists, GitHub may show a broken image — that’s expected.*

---

## Quick start

1. **Run the app** — from source: clone this repo, then `cd devlauncher` → `pnpm install` → `pnpm dev` (see **Quick start (development)** below). The desktop app lives under **`devlauncher/`** — a legacy directory name in this repo; it may be renamed in a future release. Installers: check [Releases](https://github.com/ashisht1812/runmyrepo/releases) when available.
2. **Paste a GitHub URL**
3. **Click Run** — watch logs, fix anything it flags, open in the browser when it’s ready

Done.

### Try it with

* https://github.com/vercel/next.js
* https://github.com/shadcn-ui/taxonomy

Large monorepos can take a while; use a smaller sample first if you want a quick win.

There is **no global `runmyrepo` CLI** yet — everything happens in the **desktop app**.

---

## 🧭 How to use

### Option 1 — Run any GitHub repo

1. Open runmyrepo
2. Paste a GitHub URL
3. Click **Run this project**

That’s it.

runmyrepo will:

* Clone the repo
* Set it up
* Start the app

---

### Option 2 — Use your local projects

1. Open runmyrepo
2. Add a folder (e.g. `C:\Projects`)
3. Select a project from the list
4. Click **Run**

runmyrepo will detect how to run it automatically.

---

### Option 3 — Preview before running

1. Paste a GitHub URL
2. Review setup requirements
3. See what’s missing (Node, env, etc.)
4. Then click **Run**

---

### What you’ll see

* **Live logs** while the app starts
* **Detected port** (e.g. http://localhost:3000)
* **Open in browser** button
* **Clear errors** if something is missing

---

### When something doesn’t run

runmyrepo will tell you exactly why:

* Missing Node / Python → shows install link
* Missing env variables → highlights required values
* Database required → marks as blocker

Fix it → click **Re-scan** → run again

---

### First-time setup (one-time)

Make sure you have:

* Git installed
* Node.js (for most projects)
* Python (for Python projects)

runmyrepo will guide you if anything is missing.

## 😩 The problem

You clone a repo and:

* README is outdated
* Dependencies fail
* Environment variables are unclear
* Nothing runs

You spend hours figuring it out.

---

## 🚀 The solution

runmyrepo understands the project and gets it running.

It handles setup automatically and tells you exactly what’s missing when it can’t.

---

## 🧠 What makes it different

* **Aims at “hard” repos**
  The goal isn’t only happy-path demos — it’s to shrink the gap between `git clone` and something actually running.

* **Understands your repo**
  Detects stack, structure, and how to run it

* **Sets up what’s safe**
  Installs dependencies and config automatically

* **Tells you what’s missing**
  No guessing: clear blockers, env hints, and links where it helps

---

## 👨‍💻 Who this is for

* Developers trying new GitHub projects
* Engineers working with unfamiliar codebases
* Teams onboarding into large repos

---

## ⚙️ How it works

**Flow:** GitHub URL or local folder → clone or scan → detect stack and structure → analyze setup (dependencies, env, prerequisites, blockers) → install and configure → run and detect port → track for resume later.

Pipeline:

1. Clone repo
2. Detect stack (Node, Python, etc.)
3. Analyze setup requirements
4. Install dependencies
5. Configure environment
6. Run app

---

## ⚠️ What we don’t do (yet)

* Install databases (Postgres, Mongo, Redis, etc.)
* Run OS-level installers (Node, Python, Docker)
* Automatically handle private repos without auth

If something is missing, we tell you clearly.

---

## 🚀 Quick start (development)

From the repository root, enter the app directory (still named **`devlauncher/`** here — legacy name; internal workspace packages remain `@devlauncher/*` until a planned rename):

```bash
cd devlauncher
pnpm install
pnpm dev          # run the desktop app (Electron)
pnpm build        # build for production
pnpm preview      # run the built app
pnpm package      # build Windows installer
```

Requires:

* Node.js 18+
* pnpm 9

Run these from **`devlauncher/`** (not only `apps/desktop/`) so the workspace **postinstall** (Electron rebuild for `better-sqlite3`) runs correctly.

### Releases & website

| What | URL |
|------|-----|
| Desktop app (this repo) | [github.com/ashisht1812/runmyrepo](https://github.com/ashisht1812/runmyrepo) |
| Marketing / landing site source | [github.com/ashisht1812/run-it-now](https://github.com/ashisht1812/run-it-now) |

**Publish a Windows build:** after `pnpm package`, the NSIS installer is under `devlauncher/apps/desktop/release/`. The artifact name is `runmyrepo-Setup-<version>.exe` (version comes from `devlauncher/apps/desktop/package.json`).

**Create the GitHub release** on [ashisht1812/runmyrepo → Releases](https://github.com/ashisht1812/runmyrepo/releases), attach that `.exe`, then tag (e.g. `v0.1.0`).

**Website download button** (e.g. on the Lovable site whose source is `run-it-now`): point to the latest-release asset by exact filename — for example, when the latest release ships `runmyrepo-Setup-0.1.0.exe`:

`https://github.com/ashisht1812/runmyrepo/releases/latest/download/runmyrepo-Setup-0.1.0.exe`

Update the version segment in that URL whenever you bump `apps/desktop/package.json` and upload a new installer. (Older instructions sometimes used the wrong org, e.g. `AshishT1122` — the correct owner is **`ashisht1812`**.)

### Optional: GitHub Token

To avoid GitHub API rate limits (60 requests/hour without a token):

1. Create a [personal access token](https://github.com/settings/tokens) (no scopes needed for public repos)
2. Create a `.env` file in the project root:

```
GITHUB_TOKEN=your_token_here
```

See `.env.example` for reference.

---

## 🧩 Key features

* Paste GitHub URL → Run
* Setup preview before cloning
* Automatic dependency installation
* Environment detection
* Resume projects with logs and health
* Port detection and conflict resolution
* SQLite-backed caching

---

## 🏗 Repo structure

The **runmyrepo** desktop app and its workspace are under **`devlauncher/`** (legacy folder name; may be renamed later). Repository root also holds top-level docs.

```
devlauncher/
  apps/desktop/           — Electron app (main + UI)
  packages/shared/        — Models and shared logic
  packages/detectors/     — Stack detection system
  docs/                   — Architecture and system docs
  examples/               — Example configs
docs/
  images/                 — Demo GIF (see README inside)
  seed-issues.md          — Suggested GitHub issues to create
  social-post-template.md — Safe wording for first share
```

---

## 📚 Documentation

* Architecture → `devlauncher/docs/architecture.md`
* Setup engine → `devlauncher/docs/setup-engine.md`
* Process engine → `devlauncher/docs/process-engine.md`
* Detectors → `devlauncher/docs/DETECTORS.md`

---

## ⚡ Performance

* Cached setup plans (SQLite)
* Fast relaunch for known projects
* Background analysis for large repos
* File watcher keeps projects in sync

---

## 🛠 Tech stack

* Electron
* Node.js
* React + TypeScript
* Tailwind CSS
* SQLite (better-sqlite3)
* chokidar
* Zod

---

## 🤝 Contributing

We welcome contributions. See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

Want to seed the issue list? Copy from [docs/seed-issues.md](docs/seed-issues.md).

Good starting points:

* Add support for new stacks
* Improve detection logic
* Fix edge cases (the real differentiator)
* Improve setup reliability

---

## ⭐ Support

If this saved you time, give it a star ⭐

---

Stop spending hours setting up repos.
Start running them instantly.

---

## Author

Created by **Ashish Thorat** — [GitHub](https://github.com/ashisht1812) · [LinkedIn](https://www.linkedin.com/in/ashishthorat)

---

## Disclaimer

This is a personal project and is not affiliated with or endorsed by any employer.

Sharing publicly? A careful framing template lives in [docs/social-post-template.md](docs/social-post-template.md).
