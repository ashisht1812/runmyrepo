# runmyrepo Roadmap

This document tracks backend and UX enhancements. Backend and UX items are designed to be built in pairs so each feature compounds the other.

---

## Backend Enhancements

### 1. File watcher for live catalog sync ✅ Done

- **Status:** Implemented.
- **What:** Lightweight file watcher (chokidar) on scan roots. Detects when project directories are added or removed. Updates SQLite inventory in real time; no manual re-scan required.
- **Details:** Debounce 2s; ignore `node_modules`, `.venv`, `.git`, `dist`, etc. On `addDir`: if path is a project root (and not SDK path), run detector and upsert. On `unlinkDir`: mark project at that path as missing. Renderer subscribes via `inventory.onCatalogChanged()` and refreshes list/dashboard.
- **Files:** `watch-service.ts`, `scan-service.ts` (syncSingleProject, isSdkOrSystemPath), `inventory-service.ts` (getProjectIdByPath, markProjectMissing), main index + settings IPC (start/stop watcher).

### 2. Launch profile detection engine — Planned

- **Goal:** Proper profile resolver instead of defaulting to `npm run dev`.
- **Node:** Read `package.json` scripts; rank dev > start > serve; infer port from script args.
- **Python:** Detect uvicorn/gunicorn in pyproject.toml; look for Procfile; check for manage.py.
- **.NET:** Parse launchSettings.json.
- **Store:** Multiple profiles per project; user picks. Target: zero-config correct launch for most projects without a per-repo override config file (any future filename will likely align with **runmyrepo** branding).
- **Current:** Node detector already prefers `dev` then `start`; Python and .NET detectors exist. Enhancement is to broaden detection and ranking.

### 3. Port detection and health checking — Partially done

- **Current:** `process-service` already parses stdout for port patterns (e.g. "listening on", "localhost:3000") and has `waitForPort`; running instances have `detectedPorts` and `readyUrls`.
- **Planned:** Add more stdout patterns; fallback to polling common ports. Green "running on :3000" badge in list is already supported via running instance + detected port; can be surfaced more prominently.

### 4. Project fingerprinting and change detection ✅ Done

- **Status:** Implemented.
- **What:** Content hash of key config files (package.json, lock files, pyproject.toml, requirements.txt, Pipfile, *.csproj). Stored as `config_fingerprint`; on open we set `last_opened_config_hash`. `changedSinceLastOpened` = fingerprint !== last opened hash.
- **UI:** "Changed" badge in project list; "Changed since last opened" section on dashboard with "Config changed" label.
- **Files:** `hash-project.ts` (contentHashProject), `inventory-service.ts` (columns, recordProjectOpened), shared Project type, Dashboard + ProjectList.

### 5. Plugin architecture for detectors — Planned

- **Goal:** First-class extension system. Detector interface: `detect(dirPath): ProjectMeta | null` with priority/order. Ship Node, Python, .NET as built-in plugins. Allow custom detectors (Rust/Cargo, Go/mod, Java/Maven, Docker Compose) via a plugins folder.
- **Current:** `@devlauncher/detectors` has a fixed array of detectors (node, python, dotnet); detector-service runs them in order. Enhancement: load additional detectors from a configurable plugins directory and register with priority.

---

## UX Design Enhancements

### 1. Persistent action bar with contextual Run button — Planned

- Pin a slim action bar to the top of the detail pane: project name, prominent Run/Stop toggle, status (stopped | starting | running on :3000). Bar stays visible on scroll. Run → Stop → Restart with clear visual states (green / red / orange). Similar to VS Code’s pinned debug toolbar.

### 2. Grouped project list with workspace sections — Planned

- Replace flat list with collapsible workspace groups. Projects under the same parent (e.g. "claude — backend", "claude — frontend") nest under a "claude" workspace header. Ungrouped projects in their own section. Toggle between grouped view and flat alphabetical.

### 3. Dashboard home state ✅ Exists; enhanced

- **Current:** When no project is selected, dashboard shows: Resume Work (top 3), Recently Used (5), Changed since last opened, Needs Attention. Running state and sessions are loaded.
- **Planned:** Optional quick-launch row for favorites; ensure "currently running" is prominent with live status.

### 4. Inline settings and editable detail cards — Planned

- Move away from separate Settings page: "Add scan root" on home or first-run prompt. In detail pane, make launch command, tags, and notes editable inline (click to edit, auto-save, subtle "saved" toast). Notion-like metadata editing.

### 5. Scan experience with progressive results — Planned

- Replace bare "Start scan" with: progress bar, live count, scrolling feed of discovered projects (like a build log), cancel button. On complete: summary ("Found 53 projects across 3 roots. 2 new, 1 removed."). Option to dismiss removed or mark archived. Make the scan feel transparent and trustworthy.

---

## Meta

- **Port detection** enables the running status badge (already in use).
- **File watching** keeps the catalog accurate and feeds into "changed since last opened" via re-sync and fingerprint updates.
- **Plugin system** will allow richer type badges and more stacks without changing core code.
- Building backend and UX in pairs keeps each feature useful and visible.

---

## Implemented in this pass

1. **Agent setup (new)** — detect AI agent assets in a repo (Claude, Codex, Cursor, Copilot, Gemini, opencode): `agent-setup-service` scans for installable skills/configs with kind, install scope, confidence, and risk flags; `agent-environment-service` detects which agent hosts are installed; `agent:detectHosts` / `agent:previewRepo` IPC; `AgentSetupPanel` in the project detail view. Batch-validated by `scripts/validate-agent-setup.mjs` (`pnpm validate:agents:*`).
2. **Launch-profile healing** — projects with zero saved launch profiles get a one-time re-detect and persist (`heal-launch-profiles.ts`), merging README-derived commands via `readme-launch-merge`.
3. **Launch/setup hardening** — runtime-mode inference (`infer-launch-runtime-mode`), setup-launch guard, README run-command parsing, and log root-cause hints (`log-root-cause`) — each with unit tests; per-repo shim for Cal.com's hard-coded api-proxy port.
4. **Windows toolchain helpers** — Python `uv` resolution on win32 (`resolve-uv-win32`), Rust `cargo` path setting (`rustCargoBinDir`) with missing-cargo actions UI, prerequisite instruction panel backed by the shared instructions dictionary.
5. **UI/UX** — header/layout/dashboard/clone-flow refinements, clone URL heuristics, keyboard shortcut labels, open-settings event, adaptive log polling.
6. **Validation harness** — expanded parallel runner/worker, 13-ecosystem stress-matrix manifests, e2e matrix/resume PowerShell scripts, harness docs (README, SUPPORTED, LIMITATIONS).
7. **Open-source launch prep** — window navigation guards (`setWindowOpenHandler` + `will-navigate`), About tab with real repo links and author credit, GitHub Actions CI, SECURITY.md, README/CONTRIBUTING updates, removed unused `electron-updater`, gitignore fixes for test fixtures and run artifacts.

### Earlier passes (shipped)

1. **File watcher** — chokidar on scan roots, debounce, add/remove sync, `inventory:changed` IPC, list and dashboard refresh.
2. **Content fingerprint + changed since last opened** — contentHashProject, DB columns, recordProjectOpened updates hash, Project.changedSinceLastOpened, Dashboard section + list badge.
3. **Helpers** — getProjectIdByPath, markProjectMissing, syncSingleProject, isSdkOrSystemPath export.
