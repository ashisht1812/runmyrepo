# Autorun reliability — pipeline, failures, taxonomy

This document supports engineering reviews and regression tracking for **runmyrepo** end-to-end autorun.

## Executive summary — pipeline

1. **Ingest / clone** — Normalize GitHub URL → `git clone` → repo root on disk (`clone.ipc`, `git-clone-service`).
2. **Target selection** — Choose runnable folder: optional **tree/subdirectory** from URL, else repo root, else **nested discovery** under root (monorepos) with scoring (`detector-service`).
3. **Detect** — File signature → first matching detector → launch profiles (`packages/detectors`, `detector-service`).
4. **Setup plan** — Prerequisites, deps, env (non-blocking for Run), soft/hard blockers (`setup-analysis-service`); launch blocked only by failing **required** prerequisites and failing **dependency** steps (`setup-launch-guard`).
5. **Setup run** — Install steps, timeouts, optional retries (`setup-run-service`).
6. **Launch** — Spawn profile, PORT + CLI hints, stdout port parse, HTTP probe, optional **profile fallback** (`process-service`, `launch-probe`, `port-detector`).

## Prioritized failure points (historical / design)

| Priority | Area | Issue |
|----------|------|--------|
| P0 | Clone / URL | `github.com/.../tree/branch/path` not applied → wrong root for `detect`. |
| P0 | Monorepo | Root workspace has no dev server; nested app never selected. |
| P1 | Detection | Node-first registry hides Python/Java at same path. |
| P1 | Python | Default `uvicorn main:app` misses Flask / layout variants. |
| P1 | Setup | `node_modules` heuristics miss `frontend/`/`web/` workspaces → false “deps fail”. |
| P2 | Launch | Default profile wrong; no second attempt with alternate profile. |
| P2 | Idle install | Long silent `pnpm install` killed by idle timeout. |

## Failure taxonomy (codes)

Structured payloads use `FailureTaxonomyCode` from `@devlauncher/shared` (see `models/failure-taxonomy.ts`).

| Code | Typical stage |
|------|----------------|
| `CLONE_FAILURE` | clone |
| `ROOT_DETECTION_FAILURE` | detect |
| `PROJECT_CLASSIFICATION_FAILURE` | detect / setup |
| `BLOCKER_FALSE_POSITIVE` | setup |
| `BLOCKER_FALSE_NEGATIVE` | setup / runtime |
| `DEP_INSTALL_FAILURE` | setup |
| `ENV_SETUP_FAILURE` | setup / runtime |
| `LAUNCH_PROFILE_BAD_DEFAULT` | launch |
| `PROCESS_START_FAILURE` | launch |
| `PORT_DETECTION_FAILURE` | runtime |
| `PARTIAL_RUN_POSSIBLE_BUT_BLOCKED` | setup |
| `RUNTIME_READY_NOT_DETECTED` | runtime |

## Validation

- **Harness:** `apps/desktop/src/main/auto-test.ts` — matrix of representative repos and phases.
- **CLI:** From the **devlauncher** repo root, run `pnpm --dir apps/desktop run auto-test` (builds the desktop main bundle, then `electron ./out/main/main/index.js --auto-test` runs the harness and exits).
- **Artifacts (each run):** Under the **devlauncher** repo root at `tests/e2e-real/` (paths resolve from `apps/desktop` via `../../tests/e2e-real/`):
  - `auto-test-results.md` — human report: pass rate **by category**, **failure taxonomy counts**, baseline delta (optional), example passes/failures.
  - `auto-test-results.json` — machine-readable `{ summary, repos }` for dashboards or CI.
  - `repos/` — cloned working copies (created as needed).
- **Environment:**
  - `AUTO_TEST_REPO_LIMIT=N` — smoke: first N matrix rows only.
  - `AUTO_TEST_REPO_JSON=path/to/file.json` — **replace** the baked-in matrix with an external list. JSON may be a top-level array or `{ "repos": [...] }`. Each item is either a GitHub URL string or `{ "url", "category"?, "expect"? }` where `expect` is `full_launch` (default) or `clone_setup`.
  - `AUTO_TEST_BASELINE_JSON=path/to/prior-auto-test-results.json` — **before vs after** overall pass rate and per-category deltas (use a checked-in or archived prior JSON).
- **Product principle:** Maximize “something running” with clear diagnostics when full automation is impossible.

### Measuring “Phase 1” impact

1. Run the harness on the full matrix (or a fixed subset) and archive `auto-test-results.json` as the baseline.
2. After changes, re-run with the same matrix and set `AUTO_TEST_BASELINE_JSON` to the archived file.
3. Compare **pass rate by category** and **taxonomy counts** in the generated Markdown; failures list includes **taxonomy** and **`process-service` diagnostics** when available.
