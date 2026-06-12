# Known limitations (launch-day honesty)

## Toolchains must exist on the host

The worker **does not** install JDK, Go, Rust, .NET SDK, Ruby, PHP, Composer, Flutter, or Docker. Missing tools surface as `prereq_*:fail` in the report — that is expected on a minimal machine.

## Windows vs Unix dev scripts

Some upstream repos ship `package.json` scripts that only work in bash (`VAR=value cmd`, single-quoted `concurrently` args). Those are marked **`shouldLaunch: false`** in the matrix when identified (e.g. historical `web-check` entry).

## Strict HTTP vs real “pixels”

Strict mode proves **HTTP semantics + non-empty body** (or HWND / log markers). It does **not** run a browser, execute client-side JS, or assert visual correctness.

## Desktop (process) verification

- **Windows**: HWND check may fail for headless Electron or apps that delay window creation past the probe window; HTTP fallback helps when a dev server exposes localhost.
- **macOS/Linux**: No HWND path; HTTP fallback only.

## Ports after stop

`process-service.stop` now waits for listen ports to become free on localhost (with a second `taskkill` retry on Windows). Lingering `TIME_WAIT` sockets can still occasionally race the next repo under extreme parallel load — see `portsReleased` in worker results.

## Flutter

`prereq_flutter` verifies `flutter --version`. There is **no** automatic Flutter SDK installer; users must install the SDK manually.

## Yarn Classic vs Berry

For **lockfile v1** `yarn.lock`, the setup path runs `corepack prepare yarn@1.22.22 --activate` **before** `yarn --version` / install checks so parallel workers do not briefly see Yarn Berry and fail with “install yarn globally”.

## npm peer resolution (`ERESOLVE`)

Automated `npm install` for `dep_node` sets `npm_config_legacy_peer_deps=true` to reduce peer-dep dead ends in mixed React/Streamlit-style repos.

## Full-matrix stress (2026-04-17) — follow-up triage

The first **100×4** run’s replay showed **37/40** strict launch OK (target met). The three previously failing launch cohort rows were re-run sequentially (`VALIDATION_CONCURRENCY=1`, run id `triage-three-20260417`, log `triage-three-20260417.log`) after fixes:

- **`developer-portfolio`** — **PASS** (Yarn Classic ordering + install).
- **`tailwind-nextjs-starter-blog`** — **PASS** (Classic pin before `yarn --version`; long install ~5m is normal).
- **`streamlit-echarts`** — **PASS** (`npm_config_legacy_peer_deps` for `dep_node`).

**`fastapi-realworld`** remains **analysis-only** in the matrix (Poetry not assumed on PATH).

## Matrix rows that need local services

Examples: **`symfony-demo`** (Composer + PHP extensions), **`go-gin-example`** (MySQL), **`rails-tutorial-sample`** (Bundler + DB). These may **FAIL** the launch cohort on a minimal laptop even when classification/detection is correct — flip `shouldLaunch` to `false` with rationale in `notes` if they prove flaky in your environment.

## Editable Python installs

Pin relaxation for `pip install -e .` rewrites version pins in `pyproject.toml`, `setup.cfg`, or `setup.py` (best-effort regex) when `requirements.txt` relaxation does not apply.
