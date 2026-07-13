# runmyrepo

**runmyrepo** is a free, open-source desktop app that helps developers find local projects, understand how they run, and launch them without re-learning each repo from scratch.

It scans folders you choose, detects project types and launch commands, keeps a local inventory, and gives you a clearer path from "I cloned this" to "it is running."

## What It Does

| Area | What you get |
| :--- | :--- |
| Project inventory | Scan selected folders and keep a local catalog of repos and apps |
| Launch intelligence | Detect and launch Node, Python, Docker, Go, Rust, Java, .NET, Ruby, PHP, and Flutter projects; static sites are identified but not auto-launched |
| Clone flow | Paste a GitHub URL, preview the repo, clone it, and optionally run setup |
| Setup guidance | Surface missing tools, `.env` needs, service blockers, and practical next steps |
| Dashboard | See running projects, recently used repos, changed config, and items needing attention |
| Local persistence | Store settings and project metadata locally with SQLite |

## Supported stacks (one-click run)

These stacks are auto-detected and get a launch command with **no manual config**. ✓ = end-to-end verified live (clone → install → dev server → HTTP 200).

| Stack | Detected type | Auto run command | Verified |
| :--- | :--- | :--- | :--- |
| **Node** (Next.js, Remix, Nuxt, Vite, SvelteKit, Astro…) | `node_web_app` | `pnpm/npm/yarn run dev` | ✓ |
| **Python web** (Django) | `python_web_app` | `python manage.py runserver` | |
| **Python web** (Flask) | `python_web_app` | `python -m flask … run` | ✓ |
| **Go** | `go_web_app` | `go run .` | |
| **Rust** | `rust_cli` / `rust_web_app` | `cargo run` | |
| **Java** (Maven, Spring Boot) | `java_web_app` | `mvn spring-boot:run` | |
| **Ruby** (Rails) | `ruby_web_app` | `bundle exec rails server` | |
| **PHP** (Laravel) | `php_web_app` | `php artisan serve` | |
| **Flutter** | `flutter_app` | `flutter run` | |
| **Docker** | `docker_compose` | `docker compose up` | |
| **.NET** (WPF/WinForms, web) | `dotnet_desktop_app` / `dotnet_web_app` | `dotnet run --project …` | |

**That's 10 ecosystems** (Node, Python, Go, Rust, Java, .NET, Ruby, PHP, Flutter, Docker) detected with a correct one-click run command.

**Caveats (honesty matters):**

- **One-click ≠ zero prerequisites.** The app *detects and issues* the run command, but the matching toolchain must be installed (e.g. `mvn` for Java, `ruby/bundler`, `php/composer`, `go`, `docker`). Missing tools are surfaced in setup guidance, not installed.
- **Live-verified end-to-end:** Node/Next.js and Python/Flask (clone → install → dev server → HTTP 200). The other 8 are verified at the **detection + command** level; their install/launch simply needs the toolchain present.
- **Web apps** (port-binding) get the full launch + browser-ready experience. **CLI/desktop** stacks (Rust CLI, .NET desktop, Flutter) run the command but have no HTTP port to probe.
- **Static sites are not one-click** — they are identified but not auto-launched.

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
| macOS | Source build/test CI only today; signed installer and Finder-launched app validation are planned for v0.2 |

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
| `pnpm lint` | ESLint over source files (`scripts/lint.mjs` prunes fixtures and generated output) |
| `pnpm typecheck` | TypeScript checks for shared packages |
| `pnpm test` | Unit tests for shared launch/setup logic |
| `pnpm smoke` | Build and run the Electron smoke test |
| `pnpm package:dir` | Build an unpacked Windows app for smoke testing |
| `pnpm package` | Build the Windows installer (see [docs/RELEASING.md](../docs/RELEASING.md)) |
| `pnpm --filter @devlauncher/desktop package:mac` | Build macOS dmg/zip target on macOS (signing, notarization, and Finder-launched PATH validation still required for release) |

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
| [docs/MAC_SUPPORT.md](docs/MAC_SUPPORT.md) | macOS support scope, platform adapters, signing plan |
| [docs/PRIVACY.md](docs/PRIVACY.md) | Local data, network, and privacy notes |
| [docs/RELEASING.md](docs/RELEASING.md) | Production release checklist |

## Native Modules

This repo is a pnpm workspace. You may see `node_modules` at the workspace root and under `apps/desktop`; both are expected.

`better-sqlite3` is rebuilt for Electron through the `postinstall` script in `apps/desktop` using `electron-builder install-app-deps`. If rebuild fails with a file lock, close the app or IDE and run `pnpm install` again from the workspace root.

## Configuration

| Topic | Notes |
| :--- | :--- |
| **Scan roots** | Concrete folders (e.g. `E:\Projects`), not bare system drives; depth 1–10 (default 3). |
| **Launch** | Detector defaults (`npm run dev`, Nx/Turbo, `uvicorn`, …); commands editable per project in the app. |
| **Setup** | Inferred from files and `.env.example`; blockers when external services are mandatory. |
| **Data** | App data is stored locally; see [docs/PRIVACY.md](docs/PRIVACY.md) |
| **macOS status** | Shared source build/test CI is enabled; release support still requires signed/notarized packaging and Finder-launched PATH validation. See [docs/MAC_SUPPORT.md](docs/MAC_SUPPORT.md). |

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
