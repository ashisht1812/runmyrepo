<div align="center">

<a href="https://runmyrepo.com"><img src="docs/images/hero.svg" alt="runmyrepo — Paste a GitHub URL. Skip the README. Clones, detects the stack, installs, configures, and launches — running in minutes, not afternoons. Runs locally · No cloud · No data leaves your machine." width="880" /></a>

<i>Built because I was tired of losing afternoons to other people's setup instructions.</i>

<p>
  <a href="https://runmyrepo.com/run?repo=ashisht1812/runmyrepo&utm_source=badge&utm_campaign=readme&utm_medium=github"><img src="https://img.shields.io/badge/Run_in-runmyrepo-22c55e?style=for-the-badge" alt="Run in runmyrepo" /></a>
  <a href="https://github.com/ashisht1812/runmyrepo/releases/latest"><img src="https://img.shields.io/badge/Download_for_Windows-Free-22c55e?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" /></a>
  <a href="https://runmyrepo.com"><img src="https://img.shields.io/badge/Website-runmyrepo.com-111827?style=for-the-badge" alt="runmyrepo website" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22c55e?style=for-the-badge" alt="MIT license" /></a>
</p>

<p>
  <img src="https://img.shields.io/badge/platform-Windows_10%2F11-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows 10/11" />
  <img src="https://img.shields.io/badge/macOS-source%20build%20CI-lightgrey?style=flat-square&logo=apple" alt="macOS source build CI" />
  <a href="https://github.com/ashisht1812/runmyrepo/actions/workflows/ci.yml"><img src="https://github.com/ashisht1812/runmyrepo/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <img src="https://img.shields.io/badge/Runs-locally-22c55e?style=flat-square" alt="Runs locally" />
  <img src="https://img.shields.io/badge/Setup_blockers_explained-111827?style=flat-square" alt="Setup blockers explained" />
</p>

[Get it](#get-it) · [How it works](#from-url-to-running-app-in-three-steps) · [Features](#built-for-how-developers-actually-work) · [Stacks](#supported-stacks) · [FAQ](#faq) · [Badge](#add-a-runmyrepo-badge-to-your-repo) · [Development](#development)

</div>

<!-- Demo GIF — uncomment once docs/images/demo.gif exists (see docs/images/):
<p align="center">
  <img src="docs/images/demo.gif" alt="Demo: paste a GitHub URL, click Run, open the running app in the browser" width="720" />
</p>
-->

---

<p align="center">
  <img src="docs/images/terminal.svg" alt="Terminal demo: paste a GitHub URL — runmyrepo clones, detects Next.js + TypeScript + Prisma, checks prerequisites, installs dependencies, configures .env, and reports the app running at localhost:3000." width="680" />
</p>

## Get it

| Option | Details |
| :--- | :--- |
| **Installer** | Download `runmyrepo-Setup-<version>.exe` from [Releases](https://github.com/ashisht1812/runmyrepo/releases/latest). Windows 10/11, 64-bit. |
| **From source** | Requires Node.js 18+ and pnpm 9. Clone this repo, install dependencies, and run the desktop app. |
| **macOS** | Source build and shared test coverage are in CI. A signed/notarized Mac installer is planned for v0.2; see [Mac support scope](devlauncher/docs/MAC_SUPPORT.md). |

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

<p align="center">
  <img src="docs/images/flow.svg" alt="Pipeline: 1 Clone repo → 2 Detect stack → 3 Install deps → 4 Configure env (may need input) → 5 Start server → 6 Open browser" width="880" />
</p>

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

<p align="center">
  <img src="docs/images/diagnostics.svg" alt="Project health summary — Ready to run: 7 (dependencies installed, environment configured). Needs setup: 2 (missing API keys). Missing dependencies: 1. Example diagnostics: missing STRIPE_SECRET_KEY with fix hint, PostgreSQL not running on :5432 with fix hint, dependencies installed, .env configured, ready to launch." width="680" />
</p>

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
| **Honest launch status** | Confirms the server is actually responding before declaring success — and warns when the page looks like a placeholder, or the repo is a CLI/framework rather than a web app, instead of a false "it's running." |
| **Catalogs every project** | Searchable inventory organized by folder, framework, health, and last run. |
| **Explains blockers** | Databases, Docker, API keys, missing runtimes, and failed installs show named next steps. |

---

## Supported stacks

Detection is manifest-driven — runmyrepo reads lockfiles, `package.json`, `pyproject.toml`, `*.csproj`, `go.mod`, and more to pick the right install and run commands. **Ten ecosystems today:**

| Stack | Package managers & tooling | Example frameworks |
| :--- | :--- | :--- |
| **Node.js** | npm · pnpm · yarn · bun · Nx · Turborepo | Next.js · Vite · Astro · Remix · Nuxt · SvelteKit · Express · NestJS · Electron |
| **Python** | pip · Poetry · uv · Pipenv | FastAPI · Flask · Django · Streamlit · Gradio |
| **Go** | go modules | Gin · Fiber · Echo · Chi |
| **Rust** | Cargo | Axum · Actix · Rocket · CLIs |
| **Java / Kotlin** | Maven · Gradle | Spring · Quarkus · Micronaut · Ktor |
| **.NET** | dotnet | ASP.NET · WPF · WinForms |
| **Ruby** | Bundler | Rails · Sinatra · Hanami |
| **PHP** | Composer | Laravel · Symfony · Slim |
| **Flutter / Dart** | pub | apps · samples · gallery |
| **Docker** | Compose | multi-service apps |

Stacks are added through [pluggable detectors](devlauncher/docs/DETECTORS.md) — new ones are a contribution, not a core rewrite.

---

## Honest limits

runmyrepo is explicit about what it will not automate:

- **No database servers installed for you** — Postgres, MySQL, MongoDB, Redis, and similar services show as blockers with next steps.
- **No silent OS-level installers** — Node, Python, JDK, Docker Desktop, and other toolchains are detected; you install them, then re-check.
- **No guessing when it is unsafe** — Ambiguous or risky steps stay blocked with a reason.
- **No cloud execution** — Local-first is the point; runmyrepo does not become a hosted runner.
- **Exotic stacks may need manual help** — Launch commands are editable per project.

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

## FAQ

<details>
<summary><b>Windows says "unrecognized app" when I install. Is that normal?</b></summary>
<br/>

Yes — the installer isn't code-signed yet. If you downloaded it from the official [Releases](https://github.com/ashisht1812/runmyrepo/releases) page, click *More info → Run anyway*. Each release lists the installer's SHA256 checksum so you can verify the file.
</details>

<details>
<summary><b>Is it safe to run a random repo from the internet?</b></summary>
<br/>

Running any project's install scripts executes that project's code — that's true in a terminal and it's true here. runmyrepo shows you the setup plan <i>before</i> anything runs, never installs OS-level software, and blocks instead of guessing. Only run repos you'd be comfortable running manually. Details in [SECURITY.md](SECURITY.md).
</details>

<details>
<summary><b>Does my code or data leave my machine?</b></summary>
<br/>

No. Scanning, analysis, and the project catalog are all local (SQLite in your user folder). The only network calls go to GitHub: repo metadata for clone previews and the app-update check.
</details>

<details>
<summary><b>Do private repos work?</b></summary>
<br/>

Yes — if git on your machine is already authenticated (e.g. Git Credential Manager), cloning works the same way it does in your terminal. runmyrepo never stores your credentials.
</details>

<details>
<summary><b>macOS or Linux?</b></summary>
<br/>

Windows is the launch platform. macOS support is being built as v0.2: the repo now has macOS CI for source build/tests and a Mac packaging entry point, but there is no signed/notarized Mac installer yet. Details: [Mac support scope](devlauncher/docs/MAC_SUPPORT.md). Linux is not scheduled yet.
</details>

<details>
<summary><b>A repo didn't run. Now what?</b></summary>
<br/>

Check the blockers panel first — it usually names the missing piece. Still stuck? [Open an issue](https://github.com/ashisht1812/runmyrepo/issues) with the repo URL and what you saw. Failure reports are exactly the data that makes detection better.
</details>

---

## Add a runmyrepo badge to your repo

Let contributors open your project directly in runmyrepo:

[![Run in runmyrepo](https://runmyrepo.com/badge.svg)](https://runmyrepo.com/run?repo=OWNER/REPO&utm_source=badge&utm_campaign=readme&utm_medium=github)

```md
[![Run in runmyrepo](https://runmyrepo.com/badge.svg)](https://runmyrepo.com/run?repo=OWNER/REPO&utm_source=badge&utm_campaign=readme&utm_medium=github)
```

Replace `OWNER/REPO` with your GitHub repo path. When contributors click the badge, runmyrepo opens with your repo pre-loaded.

---

<div align="center">

<img src="docs/images/cta.svg" alt="Stop wasting time on setup. Start running repos in minutes." width="880" />

<p>
  <a href="https://github.com/ashisht1812/runmyrepo/releases/latest"><img src="https://img.shields.io/badge/Download_for_Windows-Free-22c55e?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" /></a>
</p>

</div>

---

## Development

The app lives under [`devlauncher/`](devlauncher/) because this project started with a legacy folder name. Workspace packages are `@devlauncher/*`.

```bash
cd devlauncher    # from the repository root
pnpm install
pnpm dev          # run the desktop app
pnpm build        # production build
pnpm package      # Windows installer
pnpm --filter @devlauncher/desktop package:mac  # macOS package target, requires macOS
```

| More | Where |
| :--- | :--- |
| Workspace guide (layout, commands, native modules, troubleshooting) | [devlauncher/README.md](devlauncher/README.md) |
| Architecture & engine docs | [devlauncher/docs/](devlauncher/docs/) |
| Cutting a release | [docs/RELEASING.md](docs/RELEASING.md) |

---

## Contributing

Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Good starting points: **new stack detectors**, **detection edge cases**, **setup reliability**.

If runmyrepo saved you time, a ⭐ helps more people find it.

---

<div align="center">

**runmyrepo** — from repo to running app, with clarity.

Created by [Ashish Thorat](https://github.com/ashisht1812) · [LinkedIn](https://www.linkedin.com/in/ashishthorat) · [MIT](LICENSE)

Personal project, not affiliated with or endorsed by any employer.

</div>
