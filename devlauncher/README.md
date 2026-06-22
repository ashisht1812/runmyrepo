# runmyrepo

**runmyrepo** is a free, open-source desktop app that helps developers find local projects, understand how they run, and launch them without re-learning each repo from scratch.

It scans folders you choose, detects project types and launch commands, keeps a local inventory, and gives you a clearer path from "I cloned this" to "it is running."

## What It Does

| Area | What you get |
| :--- | :--- |
| Project inventory | Scan selected folders and keep a local catalog of repos and apps |
| Launch intelligence | Detect Node, Python, Docker, Go, Rust, Java, .NET, Ruby, PHP, Flutter, and static projects |
| Clone flow | Paste a GitHub URL, preview the repo, clone it, and optionally run setup |
| Setup guidance | Surface missing tools, `.env` needs, service blockers, and practical next steps |
| Dashboard | See running projects, recently used repos, changed config, and items needing attention |
| Local persistence | Store settings and project metadata locally with SQLite |

## Download

Packaged Windows builds are produced as `runmyrepo-Setup-<version>.exe`.

Until public releases are published, build the installer locally:

```bash
pnpm install
pnpm package
```

The installer will be written to `apps/desktop/release`.

## Requirements

| Tool | Version |
| :--- | :--- |
| Node.js | 18+ |
| pnpm | 9+ |
| Windows | 10/11 for packaged desktop builds |

macOS and Linux are not packaged yet. The code is Electron-based, but the current production release target is Windows.

## Quick Start For Contributors

```bash
git clone https://github.com/ashisht1812/runmyrepo.git
cd runmyrepo
pnpm install
pnpm dev
```

## Useful Commands

| Command | Purpose |
| :--- | :--- |
| `pnpm dev` | Run the Electron desktop app |
| `pnpm build` | Production build |
| `pnpm preview` | Run the built app |
| `pnpm lint` | ESLint over source files |
| `pnpm typecheck` | TypeScript checks for shared packages |
| `pnpm test` | Unit tests for shared launch/setup logic |
| `pnpm smoke` | Build and run the Electron smoke test |
| `pnpm package:dir` | Build an unpacked Windows app for smoke testing |
| `pnpm package` | Build the Windows installer |

## Workspace Layout

```text
runmyrepo/
  apps/desktop/        # Electron main, preload, and React renderer
  packages/shared/     # Models, schemas, shared launch/setup logic
  packages/detectors/  # Stack detectors and README cross-checks
  docs/                # Architecture, setup engine, process engine, detectors
  tests/               # Validation harness and fixtures
```

## Documentation

| Doc | Contents |
| :--- | :--- |
| [docs/architecture.md](docs/architecture.md) | System map, catalog, UI behavior |
| [docs/setup-engine.md](docs/setup-engine.md) | Setup tiers, automation vs blockers |
| [docs/process-engine.md](docs/process-engine.md) | Launch, ports, processes |
| [docs/detector-overview.md](docs/detector-overview.md) | Detection overview |
| [docs/DETECTORS.md](docs/DETECTORS.md) | Full detector spec |
| [docs/AUTORUN_RELIABILITY.md](docs/AUTORUN_RELIABILITY.md) | Pipeline, diagnostics, failure taxonomy |
| [docs/PRIVACY.md](docs/PRIVACY.md) | Local data, network, and privacy notes |
| [docs/RELEASING.md](docs/RELEASING.md) | Production release checklist |

## Native Modules

This repo is a pnpm workspace. You may see `node_modules` at the workspace root and under `apps/desktop`; both are expected.

`better-sqlite3` is rebuilt for Electron through the `postinstall` script in `apps/desktop` using `electron-builder install-app-deps`. If rebuild fails with a file lock, close the app or IDE and run `pnpm install` again from the workspace root.

## Configuration

| Topic | Notes |
| :--- | :--- |
| Scan roots | Use concrete folders, such as `E:\Projects`, not bare system drives |
| Launch | Detector defaults are editable per project in the app |
| Setup | Inferred from files and `.env.example`; mandatory external services appear as explicit blockers |
| Data | App data is stored locally; see [docs/PRIVACY.md](docs/PRIVACY.md) |

## Community

- Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR.
- Use [GitHub Issues](https://github.com/ashisht1812/runmyrepo/issues) for bugs and feature requests.
- Use [SECURITY.md](SECURITY.md) for vulnerability reports.
- Be kind and practical; this project follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Project Status

runmyrepo is currently a free, open-source project under the MIT License. No paid services, paid support, subscriptions, consulting, or commercial plans are offered by this project at this time.

## License

runmyrepo is free and open source under the [MIT License](LICENSE).

Created by [Ashish Thorat](https://github.com/ashisht1812) · [LinkedIn](https://www.linkedin.com/in/ashishthorat).
