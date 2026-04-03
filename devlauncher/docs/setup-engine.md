# Setup engine

The setup **intelligence** layer: what we analyze, what we run automatically, and what we refuse to fake.

## Purpose

After **detection** assigns a stack and launch profiles, **setup analysis** builds a `SetupPlan`: prerequisites, dependency installs, environment files, optional service/cost hints, and **blockers** when the app cannot proceed safely.

Implementation is centered on `apps/desktop/src/main/services/setup-analysis-service.ts` and `setup-run-service.ts`, with classification helpers (e.g. `project-classifier.ts`, `setup-services-detection.js`).

## Three tiers (contract with the user)

| Tier | Meaning | Examples |
|------|---------|----------|
| **1 — Automated** | Project-scoped, reversible; we run these without asking | `npm`/`pnpm`/`yarn` install, Python venv + `pip install`, copy `.env.example` → `.env`, generate safe random secrets for known keys, `go mod download`, `cargo build`, `mvn compile`, `corepack enable` |
| **2 — Guide only** | System-level; we detect and link, we do **not** install | Node, Python, JDK, Go, Rust, Ruby, PHP, Docker Desktop, .NET SDK, Maven, Yarn, pnpm — verify command + “Re-check” |
| **3 — Blockers** | We do not install or start these; Run stays disabled until resolved | Local DB servers, Docker when compose expects it but Docker is unavailable, (future) heavy SDKs |

Blockers are inferred from `.env.example` patterns (`DATABASE_URL`, `POSTGRES_*`, `REDIS_URL`, …) and compose files. **Docker is not required for `npm install`** — Node dependency steps are not blocked by Docker; databases and similar appear as explicit blockers when the project truly needs them on localhost.

## What we don’t do

- We **do not** run OS installers or elevate privileges for Tier 2.
- We **do not** start PostgreSQL/MySQL/Mongo/Redis as services.
- We **do not** execute arbitrary README shell as gospel — README **enriches** intent (e.g. Node library vs dev server cross-check); manifests and lockfiles stay authoritative.

## Caching

Setup plans and version checks are cached (SQLite + in-memory) so reopening projects and restarts stay fast until the project changes or the user invalidates cache.

## Related docs

- [architecture.md](./architecture.md) — where setup sits in the full pipeline  
- [DETECTORS.md](./DETECTORS.md) — Node README cross-check and `ProjectType`  
- [process-engine.md](./process-engine.md) — what happens after setup succeeds  
