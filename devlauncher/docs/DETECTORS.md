# Project detection reference

> **Canonical copy:** this file lives in the repo at `docs/DETECTORS.md`. Update it whenever detection or scan behavior changes.

How runmyrepo decides that a folder is a project root, which detector runs, and which `ProjectType` values are produced.

Types are defined in `packages/shared/src/models/project.ts`. Detectors live in `packages/detectors/src/`. Root detection and signatures are built in `apps/desktop/src/main/services/detector-service.ts`.

**Quick intro:** [detector-overview.md](./detector-overview.md)

---

## When is a folder a project root?

A directory is a candidate root if its **file signature** includes any of:

| Signal   | Files / condition                                                                |
| -------- | -------------------------------------------------------------------------------- |
| Node     | `package.json`, or lockfiles: `pnpm-lock.yaml`, `yarn.lock`, `package-lock.json` |
| Flutter  | `pubspec.yaml` (also enables `flutterDetector` after Node)                        |
| Python   | `pyproject.toml`, `requirements.txt`, `Pipfile`, or `manage.py`                  |
| .NET     | `*.sln`, `*.csproj`                                                              |
| Java     | `pom.xml`, `build.gradle`, `build.gradle.kts`                                    |
| Go       | `go.mod`                                                                         |
| Rust     | `Cargo.toml`                                                                     |
| Ruby     | `Gemfile`                                                                        |
| PHP      | `composer.json`                                                                  |
| Docker   | `docker-compose.yml` / `.yaml`, `compose.yml` / `.yaml`                          |
| Git-only | `.git` **directory** in the root listing                                         |

`config/routes.rb` augments the signature (Rails hint) but does not by itself make a root.

**Scan note:** A directory that only contains a `.git` folder (no other row in this table) is a weak root: the scanner **keeps walking** for nested manifests (monorepos). If nothing under it registers as a project, the folder is stored as **`docs_playbook`**.

---

## Flutter / React Native platform children (not separate projects)

`isFlutterOrRNPlatformChildFolder()` in `apps/desktop/src/main/services/detector-service.ts` treats a path as a platform child when:

- Basename is one of: `android`, `ios`, `macos`, `windows`, `linux`, `web`, **and**
- **Parent** has any of: `pubspec.yaml`, `react-native.config.js`, or `app.json` with a top-level `expo` object.

Those directories are skipped for catalog and watcher sync; the parent is the registered project.

---

## Detector order (first match wins)

Order in `packages/detectors/src/index.ts`:

1. `nodeDetector`
2. `flutterDetector`
3. `pythonDetector`
4. `javaDetector`
5. `goDetector`
6. `rustDetector`
7. `dotnetDetector`
8. `rubyDetector`
9. `phpDetector`
10. `dockerDetector`

If no detector returns a result, `detect()` returns `null`. Clone / auto-test paths may still assign `docs_playbook` when there is no manifest match.

---

## Per-detector logic and `ProjectType`

### Node (`node-detector.ts`)

- **Entry:** `package.json` present and parseable, **or** only a Node lockfile (`pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`) — generic `node_web_app` / `npm|pnpm|yarn run dev` fallback.
- **`node_web_app`:** Default for most web stacks; inferred from `dependencies` / `devDependencies` and scripts (Next, Nuxt, SvelteKit, Astro, Remix, Storybook, Vite, React, etc.).
- **`node_api`:** Express in dependencies.
- Workspace tooling (Nx, Turborepo, Lerna) affects **framework** strings and launch profiles (e.g. `npx nx serve`, `npx turbo run dev`, optional single-package dev under **`apps/web`**, **`apps/frontend`**, **`apps/client`**, **`frontend`**, or **`web`** when that package has `dev`/`start`).
- **Language** metadata is `JavaScript` even for TypeScript projects.
- **Ports:** Parsed from scripts where possible; otherwise defaults (e.g. Vite 5173, Next 3000, Storybook 6006, Astro 4321).

#### README cross-check (optional enrichment)

When `detect()` yields `node_web_app` from dependency heuristics (e.g. `react` in `devDependencies`) but **`package.json` has no `start` / `dev` / `serve` / `develop` script** and **does** have `test`, the pipeline reads `README.md` / `Readme.md` / `readme.md` (capped at the same size as setup README parsing). If the README:

- documents `npm test` / `pnpm test` / `yarn test`, and  
- does **not** mention `localhost` / `127.0.0.1` or common dev-server phrasing (`npm run dev`, `next dev`, `npm start`, `vite` dev flows, etc.),

then the match is treated as a **library-style** workflow: **`analyzeReadmeNodeLibraryCrosscheck()`** in `packages/detectors/src/readme-node-crosscheck.ts` caps detector confidence and the **setup plan** sets `classification.readmeCrosscheckNote` so the UI explains that **Run** aligns with documented **tests**, not a dev server.

**Scope:** README confirms intent; it does **not** replace manifest parsing (`.env`, lockfiles, `package.json`), and we do **not** execute arbitrary README shell verbatim. Relabeling to `node_api` was avoided for non-Express libraries; the note plus `node_web_app` keeps types honest enough while steering UX.

**Wiring:** `enrichNodeWebAppFromReadmeCrosscheck` in `apps/desktop/src/main/services/detector-service.ts` (post-`detect()`), and `loadReadmeNodeLibraryCrosscheck` in `apps/desktop/src/main/services/setup-analysis-service.ts` (setup plan).

### Flutter (`flutter-detector.ts`)

- **Entry:** `pubspec.yaml` present and readable.
- **Type:** `flutter_app`.
- **Framework:** `Flutter`, **language:** `Dart`.
- **Launch:** `flutter run`.

### Python (`python-detector.ts`)

- **Entry:** `pyproject.toml`, `requirements.txt`, `Pipfile`, or `manage.py`.
- **`python_web_app`:** Django, FastAPI, Flask, or generic Python manifests without a UI framework.
- **`python_web_ui`:** Streamlit, Gradio.
- **Launch:** Framework-specific commands (e.g. `manage.py runserver`, `flask --app … run`, `streamlit run`, Gradio `python app.py`). FastAPI suggests multiple **uvicorn** entry fallbacks (`main:app`, `app.main:app`, …). **`python` vs `python3`** follows the OS (Windows vs Unix). Install hints in setup use **Poetry** when `[tool.poetry]` is present (pyproject-only), else **`pip install -e .`** when there is no `requirements.txt`.

### Java / Kotlin (`java-detector.ts`)

- **Entry:** `pom.xml` and/or Gradle files (Gradle must read successfully).
- **Framework from deps:** Spring Boot, Quarkus, Micronaut; Ktor → `java_api`.
- **Maven:** **Quarkus** and generic `compile exec:java` use the same **mvnw / mvn** choice as Spring (`mvnw.cmd` / `./mvnw` when wrappers exist).
- **`java_web_app`:** Web-style frameworks when not Ktor.
- **`java_api`:** Ktor or no recognized web framework.
- **Language:** Kotlin if `.kts` / kotlin in Gradle; else Java.

### Go (`go-detector.ts`)

- **Entry:** `go.mod` readable.
- **`go_web_app`:** Gin, Fiber, Echo, Gorilla Mux in `go.mod`, or `main.go` imports `net/http` without a named framework.
- **`go_cli`:** Default otherwise.
- **Launch:** `go run .`; may prefer `make dev` / `make run` from `Makefile`.

### Rust (`rust-detector.ts`)

- **Entry:** `Cargo.toml` readable.
- **`rust_web_app`:** Actix, Axum, Rocket, Warp in dependencies.
- **`rust_cli`:** Default; Tauri stays `rust_cli` with framework `Tauri`.
- **Launch:** `cargo run`.

### .NET (`dotnet-detector.ts`)

- **Entry:** A `.csproj` at the folder root **or** a `.sln` with referenced projects (reads the solution file, prefers a **Web SDK** `.csproj` when multiple projects exist).
- **`dotnet_desktop_app`:** `WinExe` output type.
- **`dotnet_web_app`:** Web SDK or web-like reference; non-web console projects are still typed `dotnet_web_app` in the current implementation.
- **Launch:** `dotnet run` or `dotnet run --project <path>` when the runnable project is not the folder root; secondary **`dotnet watch run`** profile for web apps. Suggested ports 5000/5001 for web.

### Ruby (`ruby-detector.ts`)

- **Entry:** `Gemfile` readable.
- **Type:** always `ruby_web_app`.
- **Framework:** Rails (rails gem or `config/routes.rb`), Sinatra, Hanami, or null.

### PHP (`php-detector.ts`)

- **Entry:** `composer.json` parseable.
- **Type:** always `php_web_app`.
- **Framework:** Laravel (+ `artisan`), Symfony, Slim, CakePHP from `require` / `require-dev`.

### Docker (`docker-detector.ts`)

- **Entry:** Compose file present.
- **Guard:** Skips if the same folder has stronger manifests: `package.json`, `pubspec.yaml`, Python, .NET, Cargo, Go, Gemfile, Composer (see `hasOtherProjectIndicators`). Maven/Gradle are **not** in that guard list; Java detector runs earlier in the pipeline.
- **Type:** `docker_compose`.
- **Launch:** `docker compose up`.

---

## Types not produced by detectors

| Type                  | Notes                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| `generic_desktop_app` | In the union; not assigned by current detectors.                                                              |
| `unknown`             | In the union; not assigned by current detectors.                                                              |
| `docs_playbook`       | Set by clone / auto-test / catalog scan when there is no detector match and no runnable manifest (see below). |

> **`docs_playbook` — expanded scope:** This type also covers repos that contain only markdown files, images, assets, or other non-runnable content (e.g. a README-only repo, a design assets repo, a wiki). These repos are still cloned and shown as a project entry so the user can browse files, but no run command is inferred and no **Run** action is exposed. As soon as the user adds a recognized manifest and rescans, the type upgrades automatically.

---

## Quick `ProjectType` summary

| `ProjectType`                    | Source                                  |
| -------------------------------- | --------------------------------------- |
| `node_web_app`                   | Node detector                           |
| `node_api`                       | Node detector (Express)                 |
| `flutter_app`                    | Flutter detector                        |
| `python_web_app`                 | Python detector                         |
| `python_web_ui`                  | Python detector                         |
| `java_web_app`                   | Java detector                           |
| `java_api`                       | Java detector                           |
| `go_web_app`                     | Go detector                             |
| `go_cli`                         | Go detector                             |
| `rust_web_app`                   | Rust detector                           |
| `rust_cli`                       | Rust detector                           |
| `dotnet_web_app`                 | .NET detector                           |
| `dotnet_desktop_app`             | .NET detector                           |
| `ruby_web_app`                   | Ruby detector                           |
| `php_web_app`                    | PHP detector                            |
| `docker_compose`                 | Docker detector                         |
| `docs_playbook`                  | Inventory / clone / scan, not detectors |
| `generic_desktop_app`, `unknown` | Reserved; not used by detectors today   |

---

## Examples

### Example 1 – Simple Next.js app (Node web)

**Repo:** `github.com/acme/nextjs-blog`

**Key files at root:**

- `package.json` (with `next`, `react`, `react-dom` in `dependencies`)
- `next.config.js`
- `pages/index.tsx`

**Detector:** `nodeDetector` → `node_web_app`, framework **Next.js**, default launch typically `npm run dev` / `pnpm dev` with expected port **3000** (unless overridden in scripts).

### Example 2 – Monorepo under `.git` only at root

**Layout:** Root has only `.git` and `docs/`; packages live under `packages/app` with `package.json`.

**Scan:** Root does not stop detection; recursion finds `packages/app` with a strong manifest → `node_web_app` (or other) there. Root may become `docs_playbook` if nothing else matches.

### Example 3 – Compose-only infra repo

**Key files:** `docker-compose.yml` only (no `package.json`, `go.mod`, etc.), no Java/Maven at same folder.

**Detector:** `dockerDetector` → `docker_compose`, launch `docker compose up`.

---

## Scan behavior summary

- **Strong signal** at a path → `detect()` runs; **one project per folder**; children under that path are not scanned as separate projects.
- If `detect()` returns **no match** but the folder still has a **strong manifest** (e.g. workspace-only root `package.json`), the scanner and file watcher call **`resolveBestDetectionTarget()`** to pick the best nested runnable folder under that root (same helper as **clone** after `git clone`).
- **SDK / system paths** (Program Files, Android SDK, Cloud SDK, Recycle Bin, …) are **skipped** — never cataloged.
- **Watcher** (`watch-service.ts`) calls `syncSingleProject` for new roots under scan roots; same rules as `detect()`.

## Clone / GitHub URL targeting

- **Tree URLs** (`/tree/<branch>/path/to/subdir`) populate `GitHubRepoRef.subdirectory`. **Preview** (`clone:preview`) lists files under that subdirectory; **clone** runs **`resolveBestDetectionTarget`** with `preferredSubdirectory` so the catalog **`path`** is the app folder and **`rootPath`** stays the repository root. **`git pull`** uses **`rootPath`** so nested targets still update.
- **Repo config** (`.runmyrepo.json`, with legacy `.devlauncher.json` also accepted) may set `projectRoot` / `preferredSubdirectory` to pin the runnable folder inside a larger repository. It may also provide a launch override so desktop apps or unusual projects do not inherit incorrect web-port assumptions from generic detection.

---

## Change discipline

When you add a detector, change root signals, or alter README cross-check rules:

1. Update this file and `packages/detectors/src/index.ts` order comment.
2. Add or adjust tests under `packages/detectors` / desktop services as appropriate.
3. Ensure `ProjectType` in `packages/shared` stays in sync.
