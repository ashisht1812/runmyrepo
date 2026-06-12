<div align="center">

<img src="devlauncher/apps/desktop/src/renderer/src/assets/runmyrepo-logo.png" alt="runmyrepo logo" width="380" />

# runmyrepo

### Paste a GitHub URL. Skip the README.

A Windows desktop app that turns repositories into running apps —
clone, detect the stack, install, configure, launch. **100% local.**

<i>Built because I was tired of losing afternoons to other people's setup instructions.</i>

<p>
  <a href="https://github.com/ashisht1812/runmyrepo/releases"><img src="https://img.shields.io/badge/⬇%20Download%20for%20Windows-free-2ea44f?style=for-the-badge" alt="Download for Windows" /></a>
</p>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-5c6bc0?style=flat-square" alt="License MIT" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6?style=flat-square&logo=windows11&logoColor=white" alt="Windows 10/11" />
  <a href="https://github.com/ashisht1812/runmyrepo/actions/workflows/ci.yml"><img src="https://github.com/ashisht1812/runmyrepo/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-ff69b4?style=flat-square" alt="PRs welcome" /></a>
</p>

[**Get it**](#-get-it) · [**How it works**](#-how-it-works) · [**FAQ**](#-faq) · [**Development**](#-development) · [**Contributing**](#-contributing)

</div>

<!-- Demo GIF — uncomment once docs/images/demo.gif exists (see docs/images/):
<p align="center">
  <img src="docs/images/demo.gif" alt="Demo: paste a GitHub URL, click Run, open the running app in the browser" width="720" />
</p>
-->

---

## 📦 Get it

| | |
| :-- | :-- |
| **Installer** | Download `runmyrepo-Setup-<version>.exe` from [**Releases**](https://github.com/ashisht1812/runmyrepo/releases) · Windows 10/11, 64-bit |
| **From source** | Node.js 18+ and pnpm 9, then the four commands below |

```bash
git clone https://github.com/ashisht1812/runmyrepo.git
cd runmyrepo/devlauncher
pnpm install
pnpm dev
```

---

## ⚡ How it works

**Run a GitHub repo** — paste a URL → preview the setup plan (stack, dependencies, env, blockers) → click **Run**.

**Run your local projects** — add a folder like `E:\Projects` → runmyrepo scans it, detects how each project runs, and keeps a catalog with health, history, and one-click resume.

```mermaid
flowchart LR
  A([🔗 Paste URL]) --> B[Clone] --> C[Detect stack] --> D[Install deps] --> E[Configure env] --> F[Launch] --> G([🌐 Open in browser])
```

You see **live logs** the whole way. If something is missing — a database, an env var, a toolchain — you get a **named blocker with next steps** instead of a silent hang.

> [!TIP]
> Start with a small app-style repo for a quick win; large monorepos work but take longer. There's no CLI yet — everything happens in the desktop app.

### What it won't do (by design)

> [!IMPORTANT]
> - **No database servers installed** (Postgres, MySQL, Mongo, Redis) — you get a blocker with guidance instead.
> - **No OS-level installers run** (Node, Python, JDK, Docker Desktop) — it detects, links, and re-checks after you install.
> - **No guessing when it isn't safe** — Run stays blocked with a reason. That's intentional.

---

## ❓ FAQ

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

Windows-only today. If you want another platform, say so in the issues — demand decides the order.
</details>

<details>
<summary><b>A repo didn't run. Now what?</b></summary>
<br/>

Check the blockers panel first — it usually names the missing piece. Still stuck? [Open an issue](https://github.com/ashisht1812/runmyrepo/issues) with the repo URL and what you saw. Failure reports are exactly the data that makes detection better.
</details>

---

## 🛠 Development

The app lives under [`devlauncher/`](devlauncher/) (legacy folder name; the workspace packages are `@devlauncher/*`):

```bash
cd devlauncher
pnpm install      # also rebuilds better-sqlite3 for Electron
pnpm dev          # run the desktop app
pnpm build        # production build
pnpm package      # Windows installer
```

```
devlauncher/
  apps/desktop/        # Electron app (main · preload · React renderer)
  packages/shared/     # Models, schemas, shared logic
  packages/detectors/  # Stack detection system
  docs/                # Architecture, setup engine, process engine, detectors
```

| More | Where |
| :-- | :-- |
| Workspace deep-dive | [devlauncher/README.md](devlauncher/README.md) |
| Architecture & engines | [devlauncher/docs/](devlauncher/docs/) |
| Cutting a release | [docs/RELEASING.md](docs/RELEASING.md) |

> [!NOTE]
> Optional: set `GITHUB_TOKEN` in a root `.env` (see [.env.example](.env.example)) to avoid GitHub's 60 req/hour unauthenticated API limit during development.

---

## 🤝 Contributing

Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Good starting points: **new stack detectors**, **detection edge cases**, **setup reliability**.

If runmyrepo saved you time, a ⭐ helps more people find it.

---

<div align="center">

Created by **[Ashish Thorat](https://github.com/ashisht1812)** · [LinkedIn](https://www.linkedin.com/in/ashishthorat)

[MIT](LICENSE) · personal project, not affiliated with or endorsed by any employer

**runmyrepo** — *from repo to running app, with clarity.*

</div>
