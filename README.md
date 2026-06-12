# runmyrepo

**Paste a GitHub URL. Skip the README.**

runmyrepo is a Windows desktop app that turns repositories into running apps: it clones, detects the stack, installs dependencies, configures the environment, and launches — and tells you exactly what's blocking when it can't. Everything runs locally on your machine.

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-5c6bc0?style=flat-square" alt="License MIT" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows" />
  <a href="https://github.com/ashisht1812/runmyrepo/actions/workflows/ci.yml"><img src="https://github.com/ashisht1812/runmyrepo/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
</p>

<!-- Demo GIF — uncomment once docs/images/demo.gif exists (see docs/images/):
<p align="center">
  <img src="docs/images/demo.gif" alt="Demo: paste a GitHub URL, click Run, open the running app in the browser" width="720" />
</p>
-->

---

## Get it

- **Installer** — download `runmyrepo-Setup-<version>.exe` from [Releases](https://github.com/ashisht1812/runmyrepo/releases). Windows 10/11, 64-bit.
- **From source** — requires Node.js 18+ and pnpm 9:

  ```bash
  git clone https://github.com/ashisht1812/runmyrepo.git
  cd runmyrepo/devlauncher
  pnpm install
  pnpm dev
  ```

---

## How it works

**Run a GitHub repo:** paste a URL → preview the setup plan (stack, dependencies, env, blockers) → click **Run**.

**Run your local projects:** add a folder like `E:\Projects` → runmyrepo scans it, detects how each project runs, and keeps a catalog with health, history, and one-click resume.

Behind the button: clone → detect stack → install dependencies → configure environment → launch → detect port → open in browser. You see live logs the whole way, and if something is missing — a database, an env var, a toolchain — you get a named blocker with next steps instead of a silent hang.

Start with a small app-style repo for a quick win; large monorepos work but take longer. There is no CLI yet — everything happens in the desktop app.

---

## What it won't do (by design)

- **Install database servers** (Postgres, MySQL, Mongo, Redis) — you'll see a blocker with guidance instead.
- **Run OS-level installers** (Node, Python, JDK, Docker Desktop) — it detects, links, and re-checks after you install.
- **Guess when it isn't safe** — if setup can't proceed safely, Run stays blocked with a reason. That's intentional.

---

## FAQ

**Windows says "unrecognized app" when I install. Is that normal?**
Yes — the installer isn't code-signed yet. If you downloaded it from the official [Releases](https://github.com/ashisht1812/runmyrepo/releases) page, click *More info → Run anyway*. Each release lists the installer's SHA256 checksum so you can verify the file.

**Is it safe to run a random repo from the internet?**
Running any project's install scripts executes that project's code — that's true in a terminal and it's true here. runmyrepo shows you the setup plan *before* anything runs, never installs OS-level software, and blocks instead of guessing. Only run repos you'd be comfortable running manually. Details in [SECURITY.md](SECURITY.md).

**Does my code or data leave my machine?**
No. Scanning, analysis, and the project catalog are all local (SQLite in your user folder). The only network calls go to GitHub: repo metadata for clone previews and the app-update check.

**Do private repos work?**
Yes — if git on your machine is already authenticated (e.g. Git Credential Manager), cloning works the same way it does in your terminal. runmyrepo never stores your credentials.

**macOS or Linux?**
Windows-only today. If you want another platform, say so in the issues — demand decides the order.

**A repo didn't run. Now what?**
Check the blockers panel first — it usually names the missing piece. Still stuck? [Open an issue](https://github.com/ashisht1812/runmyrepo/issues) with the repo URL and what you saw. Failure reports are exactly the data that makes detection better.

---

## Development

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

Deeper docs: [devlauncher/README.md](devlauncher/README.md) and [devlauncher/docs/](devlauncher/docs/). Cutting a release: [docs/RELEASING.md](docs/RELEASING.md).

Optional: set `GITHUB_TOKEN` in a root `.env` (see [.env.example](.env.example)) to avoid GitHub's 60 req/hour unauthenticated API limit during development.

---

## Contributing

Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Good starting points: new stack detectors, detection edge cases, setup reliability. If this saved you time, a star ⭐ helps more people find it.

---

## Author & license

Created by **Ashish Thorat** — [GitHub](https://github.com/ashisht1812) · [LinkedIn](https://www.linkedin.com/in/ashishthorat)

[MIT](LICENSE). This is a personal project, not affiliated with or endorsed by any employer.
