runmyrepo v0.1.0 — Windows

From repo to running app, with clarity. runmyrepo scans your machine for projects, understands how each one is built, and launches it locally — handling setup, ports, and processes so you don't have to.

## Install

Download `runmyrepo-Setup-0.1.0.exe` below and run it. Windows 10/11, x64.

> The installer is not yet code-signed, so Windows SmartScreen may show a "Windows protected your PC" warning. Click **More info → Run anyway**. Verify the download with the checksum below.

## What's inside

- **Clone flow** — GitHub preview, destination picker, full setup or clone-only.
- **Dashboard** — running instances, resume work, needs-attention, changed-since-last-opened.
- **Project** — launch profiles, setup panel, live logs, port-conflict handling; open in editor / folder / terminal.
- **Launch intelligence** — detector defaults for Node, Python (uv/uvicorn), .NET, Bun, monorepos (Nx/Turbo); README-derived run commands; honest launch banner that detects client-rendered placeholder pages instead of overclaiming "app is running".
- **Persistence** — SQLite-backed plans and checks for fast return visits; chokidar file-watcher keeps the catalog in sync.

## Verify the download

```
SHA256  608ECFD778C6DEC502671755780DE4FF243A53C2341139C1A19D7F53343D68C4
```

PowerShell:

```powershell
Get-FileHash .\runmyrepo-Setup-0.1.0.exe -Algorithm SHA256
```

---

MIT licensed. Created by [Ashish Thorat](https://github.com/ashisht1812) · [LinkedIn](https://www.linkedin.com/in/ashishthorat).
