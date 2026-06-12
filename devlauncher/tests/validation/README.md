# Real-service validation (`pnpm test`)

Runs `runner.ts`, which spawns one Electron worker per repo. Default is **sequential** (`VALIDATION_CONCURRENCY=1`). Set **`VALIDATION_CONCURRENCY`** (1–16) to run multiple repos concurrently.

## Stress matrix (`repos-matrix.json`)

The authoritative list is **`repos-matrix.json`** (100 rows). Source fragments live under **`scripts/stress-matrix-data/`**. Regenerate after editing fragments:

```bash
node scripts/merge-stress-matrix.mjs
```

The legacy helper `scripts/annotate-matrix-ecosystem.mjs` is optional now — `merge-stress-matrix.mjs` assigns **`ecosystem`** and **`sizeHint`** automatically.

Each matrix row gets a fixed HTTP port **`40000 + rowIndex`** via `RUNMYREPO_VALIDATION_HTTP_PORT` so parallel workers do not race on the same `PORT` (see `process-service`).

## Rules (avoid false failures)

1. **Do not start a second full-matrix run** while another is still using the same `.repos` / `.electron-userData` folders. The runner assigns unique dev ports per row; overlapping **separate** runner processes can still contend for disk, CPU, and GitHub rate limits.
2. **Do not pipe stdout through `Select-Object -First N` (PowerShell).** That closes the pipe after N lines and **terminates** the Node process mid-run.
3. **One log sink per run.** The runner sync-appends to **`VALIDATION_LOG_FILE`** (see `runner.ts`). Do **not** also redirect the same Node process into that path (e.g. `*> log`, `Tee-Object`, or `Start-Process -RedirectStandardOutput`) — you will get **interleaved/duplicated** lines. Prefer:
   ```powershell
   cd devlauncher/tests/validation
   $env:VALIDATION_LOG_FILE = "$PWD\logs\my-run.log"
   node tsx.js runner.ts
   ```
   If you omit `VALIDATION_LOG_FILE` and only use shell redirection, that is fine; just do not set both to the **same** file.
4. If you see **EBUSY** deleting `.repos\<slug>`: wait for the previous Electron worker to exit, or close Explorer windows on that folder. The runner retries deletes and kills workspace `electron.exe` processes on Windows before each repo.

## Output

- `results.md` — updated after each repo finishes (full matrix only when `VALIDATION_REPO_LIMIT` / `VALIDATION_REPO_SLUG` are unset).
- `results-filtered.md` — filtered runs (`VALIDATION_REPO_SLUG`, `VALIDATION_REPO_SLUGS`, `VALIDATION_REPO_LIMIT`, etc.).

### Reference: all `shouldLaunch: true` rows (launch cohort)

As of **2026-04**, a full **38-repo** launch-only run (every matrix row with `shouldLaunch: true`) was recorded as **`results-filtered.md`** with run id **`launch-cohort-20260419`**, log under **`logs/launch-cohort-20260419.log`**. To reproduce the same cohort, pass every launch-eligible slug via `VALIDATION_REPO_SLUGS` (comma-separated); derive the list from `repos-matrix.json` where `shouldLaunch` is true, or run `node -e "const j=require('./repos-matrix.json'); console.log(j.filter(r=>r.shouldLaunch).map(r=>r.slug).join(','))"` from this directory.
- **Replay** a past run from a log file (rebuilds `results.md` without re-cloning):

  ```powershell
  cd devlauncher/tests/validation
  $env:VALIDATION_REPLAY_LOG="validation-full-100.log"
  pnpm run replay-results
  ```

  Clear `VALIDATION_REPO_SLUG` / `VALIDATION_REPO_LIMIT` first so the header is not marked “filtered”.  
  Archived logs: `logs/full-100-20260417-run.log` (copy of the full 100×4 worker log), and `triage-three-20260417.log` (sequential re-run of three previously failing slugs after Yarn/npm fixes).

- Clone/userData under `.repos/` and `.electron-userData/` (see `.gitignore`).

## Full matrix backup

Keep a copy of `repos.ts` **outside** `.repos/` (e.g. `repos.full-matrix.ts` in this folder). The harness deletes per-repo folders under `.repos/`; a backup stored only inside `.repos/` can be removed during cleanup.
