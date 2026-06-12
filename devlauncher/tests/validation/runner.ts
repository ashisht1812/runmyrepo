import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REPOS, type TestRepo } from "./repos.js";

type ClassificationType = "app" | "library" | "monorepo" | "static" | "unknown";

interface WorkerRepoResult {
  repo: TestRepo;
  status: "PASS" | "FAIL";
  stage:
    | "clone"
    | "detect"
    | "classify"
    | "setup"
    | "install"
    | "launch"
    | "probe"
    | "complete";
  error?: string;
  notes: string[];
  clonePath?: string;
  projectPath?: string;
  detect: {
    ok: boolean;
    type: string | null;
    framework: string | null;
    confidence: number | null;
  };
  classification: {
    ok: boolean;
    actual: ClassificationType | null;
    expected: ClassificationType;
    match: boolean;
    confidence: number | null;
    reason: string | null;
  };
  setup: {
    ok: boolean;
    packageManager: string | null;
    readmeCommands: string[];
    readmePort: number | null;
    totalSteps: number;
    failingRequired: number;
    blockingSteps: number;
    dependencySteps: number;
    prerequisiteSteps: number;
    envMissing: number;
    summary: string;
  };
  launch: {
    attempted: boolean;
    ok: boolean;
    skippedReason: string | null;
    stage: "skip" | "install" | "launch" | "probe" | null;
    selectedProfile: string | null;
    selectedProfileSource: string | null;
    fallbackUsed: boolean;
    port: number | null;
    httpStatus: number | null;
    firstResponseMs: number | null;
    error: string | null;
    verifiedBy?: "http" | "window" | "stdout" | null;
    verificationDetail?: string | null;
    portsReleased?: boolean | null;
  };
  timingsMs: {
    clone: number;
    detect: number;
    classify: number;
    setup: number;
    install: number;
    launchProbe: number;
    total: number;
  };
  rateLimit: {
    checked: boolean;
    remaining: number | null;
    resetAt: string | null;
    source: string | null;
    waited: boolean;
  };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const workspaceRoot = path.resolve(__dirname, "../..");
const validationRoot = __dirname;
const resultsPath = path.join(validationRoot, "results.md");
const filteredResultsPath = path.join(validationRoot, "results-filtered.md");
const repoSlugsListFilter = (() => {
  const raw = process.env.VALIDATION_REPO_SLUGS?.trim();
  if (!raw) return null;
  const set = new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  return set.size > 0 ? set : null;
})();
const isFilteredRun =
  process.env.VALIDATION_REPO_SLUG != null ||
  process.env.VALIDATION_REPO_LIMIT != null ||
  repoSlugsListFilter != null;
const validationRunId =
  process.env.VALIDATION_RUN_ID?.trim() ||
  new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
const runRoot = path.join(validationRoot, ".runs", validationRunId);
const cloneRoot = path.join(runRoot, ".repos");
const userDataRoot = path.join(runRoot, ".electron-userData");
const workerPath = path.join(validationRoot, "worker.ts");
const electronCliPath = path.join(
  workspaceRoot,
  "apps",
  "desktop",
  "node_modules",
  "electron",
  "cli.js",
);
const tsxLoaderPath = path.join(
  workspaceRoot,
  "node_modules",
  ".pnpm",
  "tsx@4.21.0",
  "node_modules",
  "tsx",
  "dist",
  "loader.mjs",
);
const tsxLoaderUrl = pathToFileURL(tsxLoaderPath).href;
const workerResultPrefix = "__RUNMYREPO_VALIDATION_RESULT__=";
const workerStagePrefix = "__RUNMYREPO_VALIDATION_STAGE__=";
/** Unique HTTP port per matrix row so parallel validation workers do not collide on PORT (see process-service). */
const VALIDATION_HTTP_PORT_BASE = 40_000;
/** Install + dev server + HTTP probe can exceed ~5m on large Next.js / monorepos; keep above worker launch wait + slack. */
const repoTimeoutMs = 900_000;
/** Among `shouldLaunch: true` matrix entries, at least this fraction should reach HTTP probe OK (clone → install → dev server → probe). */
const LAUNCH_END_TO_END_TARGET_PERCENT = 90;
const artifactPolicy =
  (process.env.VALIDATION_KEEP_ARTIFACTS?.trim().toLowerCase() || "fail") as
    | "all"
    | "fail"
    | "none";
const repoSlugFilter =
  process.env.VALIDATION_REPO_SLUG?.trim().toLowerCase() || null;
const repoLimit = (() => {
  const raw = process.env.VALIDATION_REPO_LIMIT?.trim();
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
})();
/** Skip matrix head when resuming a long run (0-based index into the filtered list). */
const validationStartIndex = (() => {
  const raw = process.env.VALIDATION_START_INDEX?.trim();
  if (!raw) return 0;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, REPOS.length);
})();
/** Multi-slug filter wins over single `VALIDATION_REPO_SLUG` so failed-batch reruns are not shadowed by a stale env. */
const baseRepoList = repoSlugsListFilter
  ? REPOS.filter((repo) => repoSlugsListFilter.has(repo.slug.toLowerCase()))
  : repoSlugFilter
    ? REPOS.filter((repo) => repo.slug.toLowerCase() === repoSlugFilter)
    : REPOS;
const afterStart = baseRepoList.slice(validationStartIndex);
const activeRepos = afterStart.slice(0, repoLimit ?? afterStart.length);
/** Full 102-row table + stable HTTP ports when resuming a full-matrix run. */
const useFullMatrixSlots =
  validationStartIndex > 0 && repoSlugFilter == null && repoLimit == null;

const validationConcurrencyRaw = process.env.VALIDATION_CONCURRENCY?.trim();
const validationConcurrency = (() => {
  if (!validationConcurrencyRaw) return 1;
  const n = Number.parseInt(validationConcurrencyRaw, 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(16, n);
})();

/** When >1, Electron cleanup is per-slug only so parallel workers are not killed. */
let validationParallelMode = false;

/** When stdout is piped/redirected (e.g. cmd >> file), Node may fully buffer; sync append enables live tail. */
const validationLiveLogFile = process.env.VALIDATION_LOG_FILE?.trim() || null;

function appendValidationLiveLog(chunk: string): void {
  if (!validationLiveLogFile || chunk.length === 0) return;
  try {
    fs.appendFileSync(validationLiveLogFile, chunk, "utf8");
  } catch {
    /* ignore */
  }
}

function logValidationLine(message: string): void {
  const line = `${message}\n`;
  process.stdout.write(line);
  appendValidationLiveLog(line);
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function cleanupWorkspaceElectronProcesses(): void {
  if (process.platform !== "win32") return;
  const escapedWorkspace = workspaceRoot.replace(/'/g, "''");
  const script = [
    `$workspace='${escapedWorkspace}'.ToLower()`,
    "Get-CimInstance Win32_Process",
    "| Where-Object { $_.Name -eq 'electron.exe' -and $_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith($workspace) }",
    "| ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
  ].join(" ");
  spawnSync("powershell.exe", ["-NoProfile", "-Command", script], {
    stdio: "ignore",
    windowsHide: true,
    timeout: 12_000,
  });
}

/**
 * Kill anything still holding validation dirs for `slug` (parallel runs cannot use global Electron kill).
 * Matches command lines containing the clone or userData path (either separator style) and workspace
 * `electron.exe` whose argv mentions the slug.
 */
function killProcessesHoldingClonePath(slug: string): void {
  if (process.platform !== "win32") return;
  const cloneDir = path.join(cloneRoot, slug);
  const userDir = path.join(userDataRoot, slug);
  const cloneForward = cloneDir.replace(/\\/g, "/").toLowerCase();
  const userForward = userDir.replace(/\\/g, "/").toLowerCase();
  const escapedWorkspace = workspaceRoot.replace(/'/g, "''");
  const escapedClone = cloneDir.replace(/'/g, "''");
  const escapedUser = userDir.replace(/'/g, "''");
  const escapedCloneF = cloneForward.replace(/'/g, "''");
  const escapedUserF = userForward.replace(/'/g, "''");
  const escapedSlug = slug.replace(/'/g, "''");
  const script = [
    `$w = '${escapedWorkspace}'.ToLower()`,
    `$c = '${escapedClone}'.ToLowerInvariant()`,
    `$u = '${escapedUser}'.ToLowerInvariant()`,
    `$cf = '${escapedCloneF}'`,
    `$uf = '${escapedUserF}'`,
    `$s = '${escapedSlug}'.ToLowerInvariant()`,
    "Get-CimInstance Win32_Process | Where-Object {",
    "  $cl = $_.CommandLine",
    "  if (-not $cl) { return $false }",
    "  $cli = $cl.ToLowerInvariant()",
    "  $byPath = $cli.Contains($c) -or $cli.Contains($u) -or $cli.Contains($cf) -or $cli.Contains($uf)",
    "  $byElectron = $_.Name -eq 'electron.exe' -and $_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith($w) -and $cli.Contains($s)",
    "  $byPath -or $byElectron",
    "} | ForEach-Object {",
    "  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue",
    "}",
  ].join(" ");
  spawnSync("powershell.exe", ["-NoProfile", "-Command", script], {
    stdio: "ignore",
    windowsHide: true,
    timeout: 20_000,
  });
}

/** Best-effort: kill child processes still tied to `parentPid` (vite/next orphans). Recursive; safe if parent already exited. */
function killWindowsProcessesSpawnedBy(parentPid: number): void {
  if (process.platform !== "win32" || !parentPid) return;
  const script = [
    `$ppid = ${parentPid}`,
    "function Kill-Descendants($p) {",
    "  Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $p } | ForEach-Object {",
    "    Kill-Descendants $_.ProcessId",
    "    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue",
    "  }",
    "}",
    "Kill-Descendants $ppid",
  ].join(" ");
  spawnSync("powershell.exe", ["-NoProfile", "-Command", script], {
    stdio: "ignore",
    windowsHide: true,
    timeout: 25_000,
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function slugFromValidationCleanupTarget(target: string): string | null {
  const n = path.normalize(target);
  for (const base of [cloneRoot, userDataRoot]) {
    const b = path.normalize(base);
    const rel = path.relative(b, n);
    if (rel.startsWith("..") || rel.length === 0) continue;
    const seg = rel.split(path.sep).filter(Boolean)[0];
    return seg ?? null;
  }
  return null;
}

async function safeRm(target: string): Promise<void> {
  if (!fs.existsSync(target)) return;
  let lastError: unknown = null;
  const maxAttempts =
    process.platform === "win32" && validationParallelMode ? 14 : 8;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      const code =
        error && typeof error === "object" && "code" in error
          ? String((error as NodeJS.ErrnoException).code ?? "")
          : "";
      if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY") {
        throw error;
      }
      if (code === "EBUSY" || code === "EPERM") {
        if (validationParallelMode) {
          const slug = slugFromValidationCleanupTarget(target);
          if (slug) killProcessesHoldingClonePath(slug);
        } else {
          cleanupWorkspaceElectronProcesses();
          const slug = slugFromValidationCleanupTarget(target);
          if (slug) killProcessesHoldingClonePath(slug);
        }
      }
      const backoff = Math.min(500 * (attempt + 1), 8000);
      await sleep(process.platform === "win32" ? backoff + 400 : backoff);
    }
  }
  if (lastError) throw lastError;
}

function keepArtifacts(result: WorkerRepoResult): boolean {
  if (artifactPolicy === "all") return true;
  if (artifactPolicy === "none") return false;
  return result.status === "FAIL";
}

async function cleanupArtifacts(slug: string): Promise<void> {
  await safeRm(path.join(cloneRoot, slug));
  await safeRm(path.join(userDataRoot, slug));
}

/** Windows often returns EBUSY on `.repos\\slug` while AV/indexer/Electron release handles; retry outer loop too. */
async function cleanupArtifactsWithRetry(slug: string): Promise<void> {
  let lastError: unknown = null;
  const rounds = process.platform === "win32" && validationParallelMode ? 4 : 2;
  for (let attempt = 0; attempt < rounds; attempt += 1) {
    if (validationParallelMode) {
      killProcessesHoldingClonePath(slug);
    } else {
      cleanupWorkspaceElectronProcesses();
      killProcessesHoldingClonePath(slug);
    }
    if (process.platform === "win32" && validationParallelMode) {
      await sleep(attempt === 0 ? 700 : 400 + 900 * attempt);
    } else if (attempt > 0) {
      await sleep(process.platform === "win32" ? 2000 * attempt : 800);
    }
    try {
      await cleanupArtifacts(slug);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) throw lastError;
}

function escapeCell(value: string | number | null | undefined): string {
  return String(value ?? "-")
    .replace(/\|/g, "\\|")
    .replace(/\n/g, " ");
}

function seconds(ms: number): string {
  return `${Math.round(ms / 100) / 10}s`;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx] ?? 0;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2)
    : (sorted[mid] ?? 0);
}

function benchmarkRow(values: number[]): {
  median: number;
  p90: number;
  max: number;
} {
  return {
    median: median(values),
    p90: percentile(values, 90),
    max: values.length ? Math.max(...values) : 0,
  };
}

async function getPnpmVersion(): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn("pnpm", ["--version"], {
      cwd: validationRoot,
      stdio: ["ignore", "pipe", "ignore"],
      shell: process.platform === "win32",
    });
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk.toString();
    });
    child.on("exit", () => {
      resolve(out.trim() || "unknown");
    });
    child.on("error", () => resolve("unknown"));
  });
}

async function fetchRateLimitSnapshot(): Promise<{
  remaining: number | null;
  resetAt: string | null;
  waited: boolean;
  note: string;
}> {
  const readSnapshot = async (): Promise<Response> =>
    fetch("https://api.github.com/rate_limit", {
      headers: {
        "User-Agent": "runmyrepo-validation",
        Accept: "application/vnd.github+json",
      },
    });

  let waited = false;
  let res: Response;
  try {
    res = await readSnapshot();
  } catch (error) {
    return {
      remaining: null,
      resetAt: null,
      waited,
      note: `rate-limit check failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (res.status === 403 || res.status === 429) {
    waited = true;
    await new Promise((resolve) => setTimeout(resolve, 60_000));
    try {
      res = await readSnapshot();
    } catch (error) {
      return {
        remaining: null,
        resetAt: null,
        waited,
        note: `rate-limit retry failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  const remainingRaw = res.headers.get("x-ratelimit-remaining");
  const resetRaw = res.headers.get("x-ratelimit-reset");
  const remaining =
    remainingRaw != null && remainingRaw !== ""
      ? Number.parseInt(remainingRaw, 10)
      : null;
  const resetAt =
    resetRaw != null && resetRaw !== ""
      ? new Date(Number.parseInt(resetRaw, 10) * 1000).toISOString()
      : null;
  return {
    remaining: Number.isFinite(remaining ?? NaN) ? remaining : null,
    resetAt,
    waited,
    note: `${res.status} ${res.statusText}`,
  };
}

function summarizeLaunch(result: WorkerRepoResult): string {
  if (!result.launch.attempted) {
    return result.launch.skippedReason
      ? `SKIP ${result.launch.skippedReason}`
      : "SKIP";
  }
  if (result.launch.ok) {
    const status =
      result.launch.httpStatus != null
        ? `HTTP ${result.launch.httpStatus}`
        : "running";
    const vb = result.launch.verifiedBy
      ? ` (${result.launch.verifiedBy})`
      : "";
    return `OK ${status}${vb}`;
  }
  return `FAIL ${result.launch.stage ?? "launch"}`;
}

function buildSuggestedFix(result: WorkerRepoResult): string {
  switch (result.stage) {
    case "clone":
      return "Check the repo URL, branch/subdirectory path, Git availability, or GitHub access.";
    case "detect":
      return "Inspect detector coverage for this repo shape and verify subdirectory resolution.";
    case "classify":
      return "Review project-classifier heuristics for this repo layout.";
    case "setup":
      return "Inspect setup blockers, README extraction, and package-manager detection.";
    case "install":
      return "Open the failing dependency or prerequisite step in the setup plan and reproduce locally.";
    case "launch":
    case "probe":
      return "Inspect the chosen launch profile, README fallback ordering, and actual bound port.";
    default:
      return "Inspect the worker logs and the cloned repo artifact for the failing stage.";
  }
}

function discoverToolDirs(commands: string[]): string[] {
  const dirs = new Set<string>();
  for (const command of commands) {
    const lookup =
      process.platform === "win32"
        ? spawnSync("where.exe", [command], { encoding: "utf8" })
        : spawnSync("which", [command], { encoding: "utf8" });
    if (lookup.status !== 0) continue;
    for (const line of lookup.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      dirs.add(path.dirname(trimmed));
    }
  }
  if (process.platform === "win32") {
    const appDataNpm = process.env.APPDATA
      ? path.join(process.env.APPDATA, "npm")
      : "";
    if (appDataNpm) dirs.add(appDataNpm);
    dirs.add(path.join(os.homedir(), ".corepack", "bin"));
    const npmPrefix = spawnSync("npm.cmd", ["prefix", "-g"], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (npmPrefix.status === 0) {
      const globalPrefix = npmPrefix.stdout.trim();
      if (globalPrefix) dirs.add(globalPrefix);
    }
  }
  return [...dirs];
}

function writeResults(
  orderedSlots: Array<WorkerRepoResult | null>,
  envInfo: { node: string; os: string; pnpm: string },
  rateLimit: {
    remaining: number | null;
    resetAt: string | null;
    waited: boolean;
    note: string;
  },
  /** Defaults to `activeRepos`; use `REPOS` when replaying a full-matrix log while env filters are set. */
  reportRepos: TestRepo[] = activeRepos,
  reportOptions?: { scopeNote?: string; preamble?: string },
): void {
  const results = orderedSlots.filter((r): r is WorkerRepoResult => r != null);
  const tierNames = [...new Set(reportRepos.map((repo) => repo.tier))];
  const cloneBench = benchmarkRow(
    results.map((r) => r.timingsMs.clone).filter((n) => n > 0),
  );
  const detectBench = benchmarkRow(
    results.map((r) => r.timingsMs.detect).filter((n) => n > 0),
  );
  const setupBench = benchmarkRow(
    results.map((r) => r.timingsMs.setup).filter((n) => n > 0),
  );
  const installBench = benchmarkRow(
    results.map((r) => r.timingsMs.install).filter((n) => n > 0),
  );
  const launchBench = benchmarkRow(
    results.map((r) => r.timingsMs.launchProbe).filter((n) => n > 0),
  );

  let md = "# RunMyRepo Validation Results\n";
  if (reportOptions?.preamble) {
    md += `${reportOptions.preamble}\n`;
  }
  md += `**Date:** ${new Date().toISOString()}\n`;
  md += `**Environment:** ${envInfo.os}, Node ${envInfo.node}, pnpm ${envInfo.pnpm}\n`;
  md += `**Matrix size:** ${reportRepos.length} repos from the active validation run`;
  if (reportRepos.length !== REPOS.length) {
    md += ` (${REPOS.length} total in the provided spec)`;
  }
  if (reportOptions?.scopeNote) {
    md += ` · **Scope:** ${reportOptions.scopeNote}`;
  } else if (isFilteredRun) {
    const scope = repoSlugFilter
      ? `filtered by slug=\`${repoSlugFilter}\``
      : repoSlugsListFilter
        ? `filtered by \`VALIDATION_REPO_SLUGS\` (${repoSlugsListFilter.size} slugs)`
        : `limited by VALIDATION_REPO_LIMIT=${repoLimit ?? "?"}`;
    md += ` · **Scope:** ${scope}`;
  } else {
    md += " · **Scope:** full matrix";
  }
  if (validationConcurrency > 1) {
    md += ` · **Concurrency:** ${validationConcurrency} (set \`VALIDATION_CONCURRENCY=1\` for sequential)`;
  }
  md += "\n";
  md += `**GitHub API rate limit:** remaining ${rateLimit.remaining ?? "unknown"}, reset ${rateLimit.resetAt ?? "unknown"}${rateLimit.waited ? " (waited and retried once)" : ""}, status ${rateLimit.note}\n\n`;

  const pendingCount = orderedSlots.filter((r) => r == null).length;
  const overallPass = results.filter((r) => r.status === "PASS").length;
  const launchCohort = results.filter((r) => r.repo.shouldLaunch);
  const launchOkCount = launchCohort.filter((r) => r.launch.ok).length;
  const launchEligible = launchCohort.length;
  const launchPct =
    launchEligible > 0
      ? Math.round((100 * launchOkCount) / launchEligible)
      : 100;
  const minLaunchOkAtTarget = Math.ceil(
    (launchEligible * LAUNCH_END_TO_END_TARGET_PERCENT) / 100,
  );
  const meetsLaunchTarget =
    launchEligible === 0 || launchOkCount >= minLaunchOkAtTarget;

  md += "## KPI (90% end-to-end)\n\n";
  md +=
    "The matrix mixes **launch-eligible** repos (`shouldLaunch: true`, expect clone → install → dev server → HTTP probe) with **intentional skips** (`shouldLaunch: false`: subfolders, monorepos, libraries, Docker-only, etc.). ";
  md +=
    "The product goal is **at least 90% success among launch-eligible repos**, not 90% of every row.\n\n";
  md += "| Metric | Count | Notes |\n";
  md += "|--------|-------|-------|\n";
  md += `| Overall matrix PASS | ${overallPass}/${results.length}${pendingCount ? ` (${pendingCount} pending)` : ""} (${results.length ? Math.round((100 * overallPass) / results.length) : 0}%) | Includes intentional launch skips as PASS when clone/detect/classify/setup succeed. |\n`;
  md += `| Launch cohort | ${launchEligible} repos | \`shouldLaunch: true\` |\n`;
  md += `| Launch + probe OK | ${launchOkCount}/${launchEligible} (${launchPct}%) | Dev server reached running and HTTP probe succeeded. |\n`;
  md += `| 90% floor (this run) | need ≥${minLaunchOkAtTarget} OK | ${meetsLaunchTarget ? "**Target met**" : "**Below target** — triage failures table below."} |\n`;

  // Showcase / it-just-works cohort: repos flagged `showcase: true` in the
  // matrix. These are the launch-day marketing candidates — they return an
  // HTTP 2xx without any manual env / DB bootstrapping. The rest of the
  // launch cohort typically returns HTTP 500 because the app legitimately
  // needs secrets we don't provide.
  const showcaseCohort = results.filter((r) => r.repo.showcase === true);
  const showcaseSize = showcaseCohort.length;
  const showcaseOk2xx = showcaseCohort.filter(
    (r) =>
      r.launch.ok &&
      typeof r.launch.httpStatus === "number" &&
      r.launch.httpStatus >= 200 &&
      r.launch.httpStatus < 300,
  ).length;
  if (showcaseSize > 0) {
    const pct = Math.round((100 * showcaseOk2xx) / showcaseSize);
    md += `| Showcase cohort (HTTP 2xx) | ${showcaseOk2xx}/${showcaseSize} (${pct}%) | \`showcase: true\` — the "it just works" launch-day list (no env/DB setup). |\n`;
  }
  // Honest end-to-end 2xx count across the full launch cohort — so the
  // reporter cannot be mistaken for claiming "N launch OK" == "N render".
  const launchCohort2xx = launchCohort.filter(
    (r) =>
      r.launch.ok &&
      typeof r.launch.httpStatus === "number" &&
      r.launch.httpStatus >= 200 &&
      r.launch.httpStatus < 300,
  ).length;
  md += `| Launch cohort HTTP 2xx | ${launchCohort2xx}/${launchEligible} | Subset of launch OK that rendered successfully (others return 5xx because external deps aren't bootstrapped). |\n`;

  const noLaunchTotal = results.filter((r) => !r.repo.shouldLaunch).length;
  const noLaunchPass = results.filter(
    (r) => !r.repo.shouldLaunch && r.status === "PASS",
  ).length;
  const launchAttemptPass = results.filter(
    (r) => r.repo.shouldLaunch && r.status === "PASS",
  ).length;
  md += `| **Analysis-only PASS** (clone → detect → classify → setup plan; **no** install/launch) | ${noLaunchPass}/${noLaunchTotal} | \`shouldLaunch: false\` rows — **not** comparable to full end-to-end. |\n`;
  md += `| **Full launch PASS** (install + dev server + HTTP probe, any status) | ${launchAttemptPass}/${launchEligible} | \`shouldLaunch: true\` rows that completed the worker pipeline. |\n`;

  const strictOk = launchCohort.filter(
    (r) => r.launch.ok && r.launch.verifiedBy != null,
  ).length;
  md += `| **Strict launch verified** (\`verifiedBy\` set: http / window / stdout) | ${strictOk}/${launchEligible} | Stricter than legacy "any HTTP status" — see \`worker.ts\`. |\n`;

  const portLeak = results.filter((r) => r.launch.portsReleased === false).length;
  const portTracked = results.filter((r) => r.launch.portsReleased != null).length;
  md += `| **Ports released after stop** | ${portTracked - portLeak}/${portTracked} workers with data | \`portsReleased: false\` ⇒ possible TIME_WAIT or leaked listener (${portLeak} rows). |\n`;
  md += "\n";

  md += "## Per-ecosystem (strict launch among `shouldLaunch`)\n\n";
  md +=
    "| Ecosystem | shouldLaunch | strict OK | Rate |\n|-----------|--------------|-----------|------|\n";
  const ecoIds = [
    ...new Set(reportRepos.map((r) => r.ecosystem ?? "unknown")),
  ].sort();
  for (const eco of ecoIds) {
    const should = reportRepos.filter(
      (r) => r.ecosystem === eco && r.shouldLaunch,
    ).length;
    if (should === 0) continue;
    const ok = launchCohort.filter(
      (r) =>
        (r.repo.ecosystem ?? "unknown") === eco &&
        r.launch.ok &&
        r.launch.verifiedBy != null,
    ).length;
    const pct = Math.round((100 * ok) / should);
    md += `| ${eco} | ${should} | ${ok} | ${pct}% |\n`;
  }
  md += "\n";

  md += "## Per-runtime mode (matrix hint + verifier)\n\n";
  md +=
    "| Mode | shouldLaunch | strict OK | Rate |\n|------|--------------|-----------|------|\n";
  function runtimeBucket(repo: TestRepo): string {
    return repo.runtimeModeHint ?? "inferred";
  }
  const modeIds = [
    ...new Set(reportRepos.map((r) => runtimeBucket(r))),
  ].sort();
  for (const mode of modeIds) {
    const should = reportRepos.filter(
      (r) => runtimeBucket(r) === mode && r.shouldLaunch,
    ).length;
    if (should === 0) continue;
    const ok = launchCohort.filter(
      (r) =>
        runtimeBucket(r.repo) === mode &&
        r.launch.ok &&
        r.launch.verifiedBy != null,
    ).length;
    const pct = Math.round((100 * ok) / should);
    md += `| ${mode} | ${should} | ${ok} | ${pct}% |\n`;
  }
  const byVerifier = ["http", "window", "stdout"] as const;
  md += "\n| VerifiedBy (successful launches) | Count |\n|-----------------------------------|-------|\n";
  for (const v of byVerifier) {
    const c = results.filter(
      (r) => r.launch.ok && r.launch.verifiedBy === v,
    ).length;
    md += `| ${v} | ${c} |\n`;
  }
  md += "\n";

  md += "## Summary\n";
  md +=
    "| Tier | Total | Detect OK | Classify OK | Launch OK | Launch Fail | Skip |\n";
  md +=
    "|------|-------|-----------|-------------|-----------|-------------|------|\n";
  for (const tier of tierNames) {
    const tierResults = results.filter((result) => result.repo.tier === tier);
    const tierRepos = reportRepos.filter((repo) => repo.tier === tier);
    md += `| ${tier} | ${tierRepos.length} | ${tierResults.filter((r) => r.detect.ok).length} | ${tierResults.filter((r) => r.classification.match).length} | ${tierResults.filter((r) => r.launch.attempted && r.launch.ok).length} | ${tierResults.filter((r) => r.launch.attempted && !r.launch.ok).length} | ${tierResults.filter((r) => !r.launch.attempted).length} |\n`;
  }

  md += "\n## Detailed Results\n";
  md +=
    "| # | Repo | Tier | Framework | Classification | Expected | Match? | Launch | Port | Time | README cmds | Notes |\n";
  md +=
    "|---|------|------|-----------|---------------|----------|--------|--------|------|------|-------------|-------|\n";
  orderedSlots.forEach((result, index) => {
    const repo = reportRepos[index]!;
    if (result == null) {
      md += `| ${index + 1} | ${escapeCell(repo.slug)} | ${escapeCell(repo.tier)} | — | — | ${escapeCell(repo.expectedClassification)} | — | pending | — | — | — | — |\n`;
      return;
    }
    md += `| ${index + 1} | ${escapeCell(result.repo.slug)} | ${escapeCell(result.repo.tier)} | ${escapeCell(result.detect.framework ?? "-")} | ${escapeCell(result.classification.actual ?? "-")} | ${escapeCell(result.repo.expectedClassification)} | ${result.classification.match ? "✓" : "✗"} | ${escapeCell(summarizeLaunch(result))} | ${escapeCell(result.launch.port ?? "-")} | ${escapeCell(seconds(result.timingsMs.total))} | ${escapeCell(result.setup.readmeCommands.length)} | ${escapeCell(result.error ?? (result.notes.join("; ") || result.setup.summary || result.repo.notes))} |\n`;
  });

  md += "\n## README Fallback Analysis\n";
  md +=
    "| Repo | Primary profile | README commands found | Fallback used? | Result |\n";
  md +=
    "|------|----------------|----------------------|----------------|--------|\n";
  for (const result of results) {
    md += `| ${escapeCell(result.repo.slug)} | ${escapeCell(result.launch.selectedProfile ?? "-")} | ${escapeCell(result.setup.readmeCommands.length)} | ${result.launch.fallbackUsed ? "Yes" : "No"} | ${escapeCell(result.launch.ok ? "OK" : result.launch.attempted ? "FAIL" : "SKIP")} |\n`;
  }

  md += "\n## Failures\n";
  md += "| Repo | Stage | Error | Suggested fix |\n";
  md += "|------|-------|-------|---------------|\n";
  const failures = results.filter((result) => result.status === "FAIL");
  if (failures.length === 0) {
    md += "| - | - | - | - |\n";
  } else {
    for (const result of failures) {
      md += `| ${escapeCell(result.repo.slug)} | ${escapeCell(result.stage)} | ${escapeCell(result.error ?? result.launch.error ?? "Unknown failure")} | ${escapeCell(buildSuggestedFix(result))} |\n`;
    }
  }

  md += "\n## Timing Benchmarks\n";
  md += "| Phase | Median | P90 | Max |\n";
  md += "|-------|--------|-----|-----|\n";
  md += `| Clone | ${seconds(cloneBench.median)} | ${seconds(cloneBench.p90)} | ${seconds(cloneBench.max)} |\n`;
  md += `| Detect | ${seconds(detectBench.median)} | ${seconds(detectBench.p90)} | ${seconds(detectBench.max)} |\n`;
  md += `| Setup analysis | ${seconds(setupBench.median)} | ${seconds(setupBench.p90)} | ${seconds(setupBench.max)} |\n`;
  md += `| Install | ${seconds(installBench.median)} | ${seconds(installBench.p90)} | ${seconds(installBench.max)} |\n`;
  md += `| Launch + probe | ${seconds(launchBench.median)} | ${seconds(launchBench.p90)} | ${seconds(launchBench.max)} |\n`;

  // Filtered runs (single slug or partial via VALIDATION_REPO_LIMIT) must not
  // clobber the authoritative full-matrix report. Write to a sidecar instead
  // so reviewers can tell the two apart at a glance.
  const reportingFullSpec = reportRepos.length === REPOS.length;
  const outPath =
    reportingFullSpec ? resultsPath : isFilteredRun ? filteredResultsPath : resultsPath;
  fs.writeFileSync(outPath, `${md}\n`, "utf8");
}

function buildTimeoutResult(
  repo: TestRepo,
  lastStage?: string | null,
): WorkerRepoResult {
  const phase = lastStage ? ` during stage: ${lastStage}` : "";
  return {
    repo,
    status: "FAIL",
    stage: "complete",
    error: `Timed out after ${Math.round(repoTimeoutMs / 1000)}s${phase}`,
    notes: [
      `Worker process exceeded the allowed repo timeout${phase}.`,
      lastStage
        ? `Last in-flight phase before kill: ${lastStage}. If this is "install", suspect dependency-install wall-time under concurrency; if "launch"/"probe", suspect first-compile or a dev server that never bound.`
        : "No phase marker was captured before the worker was killed.",
    ],
    detect: { ok: false, type: null, framework: null, confidence: null },
    classification: {
      ok: false,
      actual: null,
      expected: repo.expectedClassification,
      match: false,
      confidence: null,
      reason: null,
    },
    setup: {
      ok: false,
      packageManager: null,
      readmeCommands: [],
      readmePort: null,
      totalSteps: 0,
      failingRequired: 0,
      blockingSteps: 0,
      dependencySteps: 0,
      prerequisiteSteps: 0,
      envMissing: 0,
      summary: "Worker timeout",
    },
    launch: {
      attempted: repo.shouldLaunch,
      ok: false,
      skippedReason: null,
      stage: repo.shouldLaunch ? "launch" : "skip",
      selectedProfile: null,
      selectedProfileSource: null,
      fallbackUsed: false,
      port: null,
      httpStatus: null,
      firstResponseMs: null,
      error: "Worker timeout",
      verifiedBy: null,
      verificationDetail: null,
      portsReleased: null,
    },
    timingsMs: {
      clone: 0,
      detect: 0,
      classify: 0,
      setup: 0,
      install: 0,
      launchProbe: 0,
      total: repoTimeoutMs,
    },
    rateLimit: {
      checked: false,
      remaining: null,
      resetAt: null,
      source: null,
      waited: false,
    },
  };
}

async function runRepo(
  repo: TestRepo,
  matrixIndex: number,
): Promise<WorkerRepoResult> {
  if (!validationParallelMode) {
    cleanupWorkspaceElectronProcesses();
  }
  killProcessesHoldingClonePath(repo.slug);
  await sleep(process.platform === "win32" ? 1200 : 500);
  try {
    await cleanupArtifactsWithRetry(repo.slug);
  } catch (error) {
    const failure = buildTimeoutResult(repo);
    failure.stage = "clone";
    failure.error = `Failed to clean validation artifacts: ${error instanceof Error ? error.message : String(error)}`;
    failure.notes = [failure.error];
    failure.timingsMs = {
      clone: 0,
      detect: 0,
      classify: 0,
      setup: 0,
      install: 0,
      launchProbe: 0,
      total: 0,
    };
    return failure;
  }
  return new Promise((resolve) => {
    const toolDirs = discoverToolDirs([
      "pnpm",
      "corepack",
      "npm",
      "yarn",
      "bun",
    ]);
    const injectedPath = [
      ...toolDirs,
      process.env.PATH ?? process.env.Path ?? "",
    ]
      .filter(Boolean)
      .join(path.delimiter);
    const env = {
      ...process.env,
      PATH: injectedPath,
      Path: injectedPath,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${tsxLoaderUrl}`]
        .filter(Boolean)
        .join(" "),
      RUNMYREPO_VALIDATION_REPO: JSON.stringify(repo),
      RUNMYREPO_VALIDATION_CLONE_ROOT: cloneRoot,
      RUNMYREPO_VALIDATION_USERDATA_ROOT: userDataRoot,
      RUNMYREPO_VALIDATION_HTTP_PORT: String(
        VALIDATION_HTTP_PORT_BASE + matrixIndex,
      ),
    };

    const child = spawn(process.execPath, [electronCliPath, workerPath], {
      cwd: validationRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const workerPid = child.pid;

    let stdout = "";
    let stderr = "";
    let settled = false;
    let lastStage: string | null = null;

    /** Electron/npm often buffer stdout for minutes; keep log viewers alive. */
    const heartbeatMs = 90_000;
    const heartbeat = setInterval(() => {
      if (settled) return;
      logValidationLine(
        `[validation] heartbeat · still running worker for ${repo.slug} (no output yet — long install/compile is normal)`,
      );
    }, heartbeatMs);

    const finish = (result: WorkerRepoResult) => {
      if (settled) return;
      settled = true;
      clearInterval(heartbeat);
      clearTimeout(timer);
      void (async () => {
        if (process.platform === "win32" && workerPid) {
          killWindowsProcessesSpawnedBy(workerPid);
        }
        if (!validationParallelMode) {
          cleanupWorkspaceElectronProcesses();
        }
        killProcessesHoldingClonePath(repo.slug);
        if (!keepArtifacts(result)) {
          try {
            await cleanupArtifactsWithRetry(repo.slug);
          } catch (error) {
            const detail =
              error instanceof Error ? error.message : String(error);
            result.notes.push(`Cleanup warning: ${detail}`);
          }
        }
        await sleep(
          process.platform === "win32" && validationParallelMode ? 2200 : 1500,
        );
        resolve(result);
      })();
    };

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
      for (const entry of text.split(/\r?\n/)) {
        if (entry.startsWith(workerStagePrefix)) {
          lastStage = entry.slice(workerStagePrefix.length).trim() || lastStage;
        }
      }
      process.stdout.write(text);
      appendValidationLiveLog(text);
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      process.stderr.write(text);
      appendValidationLiveLog(text);
    });

    const timer = setTimeout(() => {
      if (process.platform === "win32" && child.pid) {
        spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
          stdio: "ignore",
        });
      } else {
        child.kill("SIGKILL");
      }
      finish(buildTimeoutResult(repo, lastStage));
    }, repoTimeoutMs);

    child.on("exit", () => {
      if (settled) return;
      const line = stdout
        .split(/\r?\n/)
        .find((entry) => entry.startsWith(workerResultPrefix));
      if (!line) {
        const fallback = buildTimeoutResult(repo, lastStage);
        const phase = lastStage ? ` (last phase: ${lastStage})` : "";
        fallback.error =
          `Worker exited without structured result${phase}. ${stderr || stdout || "No output."}`.slice(
            0,
            1600,
          );
        finish(fallback);
        return;
      }
      try {
        finish(
          JSON.parse(line.slice(workerResultPrefix.length)) as WorkerRepoResult,
        );
      } catch (error) {
        const fallback = buildTimeoutResult(repo);
        fallback.error = `Failed to parse worker result: ${error instanceof Error ? error.message : String(error)}`;
        finish(fallback);
      }
    });
  });
}

async function runPoolConcurrent(
  taskCount: number,
  concurrency: number,
  task: (index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  async function worker(): Promise<void> {
    while (true) {
      const i = next++;
      if (i >= taskCount) return;
      await task(i);
    }
  }
  const workers = Math.min(Math.max(1, concurrency), taskCount);
  await Promise.all(Array.from({ length: workers }, () => worker()));
}

async function replayValidationFromLog(logPath: string): Promise<void> {
  const PREFIX = "__RUNMYREPO_VALIDATION_RESULT__=";
  const raw = fs.readFileSync(logPath, "utf8");
  const bySlug = new Map<string, WorkerRepoResult>();
  for (const line of raw.split(/\r?\n/)) {
    const p = line.indexOf(PREFIX);
    if (p === -1) continue;
    try {
      const r = JSON.parse(line.slice(p + PREFIX.length)) as WorkerRepoResult;
      bySlug.set(r.repo.slug, r);
    } catch {
      /* malformed line */
    }
  }
  const orderedSlots = REPOS.map((matrixRepo) => {
    const r = bySlug.get(matrixRepo.slug);
    if (!r) return null;
    return {
      ...r,
      repo: { ...r.repo, ...matrixRepo },
    } as WorkerRepoResult;
  });
  const missing = REPOS.filter((r) => !bySlug.has(r.slug)).map((r) => r.slug);
  if (missing.length > 0) {
    process.stderr.write(
      `[validation] replay: missing ${missing.length} slug(s) (no JSON line): ${missing.slice(0, 25).join(", ")}${missing.length > 25 ? "…" : ""}\n`,
    );
  }
  const envInfo = {
    node: process.version,
    os: `${os.platform()} ${os.release()}`,
    pnpm: await getPnpmVersion(),
  };
  const rateLimit = await fetchRateLimitSnapshot();
  writeResults(orderedSlots, envInfo, rateLimit, REPOS, {
    scopeNote:
      "full matrix (worker JSON replay — see `logs/full-100-20260417-run.log`)",
    preamble: [
      "",
      "> **Stress matrix:** `repos-matrix.json` (100 rows) · **Captured log:** `logs/full-100-20260417-run.log` · **Replay:** `VALIDATION_REPLAY_LOG=validation-full-100.log pnpm exec tsx runner.ts`",
      "",
    ].join("\n"),
  });
  const results = orderedSlots.filter((r): r is WorkerRepoResult => r != null);
  const launchCohort = results.filter((r) => r.repo.shouldLaunch);
  const launchOkCount = launchCohort.filter((r) => r.launch.ok).length;
  const minLaunchOkAtTarget =
    launchCohort.length === 0
      ? 0
      : Math.ceil(
          (launchCohort.length * LAUNCH_END_TO_END_TARGET_PERCENT) / 100,
        );
  if (launchCohort.length === 0) {
    logValidationLine(
      `[validation] replay KPI: no launch-eligible repos in replay (shouldLaunch=false only)`,
    );
  } else {
    logValidationLine(
      `[validation] replay KPI: launch+probe OK ${launchOkCount}/${launchCohort.length} (90% target: need ≥${minLaunchOkAtTarget})`,
    );
  }
  logValidationLine(`[validation] replay wrote ${resultsPath}`);
}

async function main(): Promise<void> {
  const replayPath = process.env.VALIDATION_REPLAY_LOG?.trim();
  if (replayPath) {
    const abs = path.isAbsolute(replayPath)
      ? replayPath
      : path.join(validationRoot, replayPath);
    await replayValidationFromLog(abs);
    return;
  }

  validationParallelMode = validationConcurrency > 1;
  ensureDir(cloneRoot);
  ensureDir(userDataRoot);
  if (validationLiveLogFile) {
    try {
      const logAbs = path.resolve(validationLiveLogFile);
      ensureDir(path.dirname(logAbs));
      appendValidationLiveLog(
        `[validation] tee → ${logAbs} (heartbeat every 90s while a repo worker is busy)\n`,
      );
    } catch {
      /* ignore */
    }
  }

  if (activeRepos.length === 0) {
    logValidationLine(
      `[validation] nothing to run (VALIDATION_START_INDEX=${validationStartIndex} is past the end of the matrix)`,
    );
    return;
  }

  const envInfo = {
    node: process.version,
    os: `${os.platform()} ${os.release()}`,
    pnpm: await getPnpmVersion(),
  };
  const rateLimit = await fetchRateLimitSnapshot();
  const reportReposForWrite = useFullMatrixSlots ? REPOS : activeRepos;
  const orderedSlots: Array<WorkerRepoResult | null> = Array.from(
    { length: useFullMatrixSlots ? REPOS.length : activeRepos.length },
    () => null,
  );
  const resumeScopeNote =
    validationStartIndex > 0
      ? `VALIDATION_START_INDEX=${validationStartIndex} — running ${activeRepos.length} repo(s), matrix positions ${validationStartIndex + 1}–${REPOS.length}; earlier rows stay "pending" unless you merge a prior log`
      : undefined;

  writeResults(orderedSlots, envInfo, rateLimit, reportReposForWrite, {
    scopeNote: resumeScopeNote,
  });
  logValidationLine(
    `[validation] starting validation for ${activeRepos.length} repos (concurrency=${validationConcurrency})${validationStartIndex > 0 ? ` · resume from matrix index ${validationStartIndex} (${REPOS.length} total)` : ""}`,
  );

  let completed = 0;
  await runPoolConcurrent(
    activeRepos.length,
    validationConcurrency,
    async (index) => {
      const repo = activeRepos[index]!;
      const globalIndex = validationStartIndex + index;
      logValidationLine(
        `[validation] batch ${index + 1}/${activeRepos.length} · matrix ${globalIndex + 1}/${REPOS.length} ${repo.slug}`,
      );
      const result = await runRepo(repo, globalIndex);
      if (useFullMatrixSlots) {
        orderedSlots[globalIndex] = result;
      } else {
        orderedSlots[index] = result;
      }
      completed += 1;
      writeResults(orderedSlots, envInfo, rateLimit, reportReposForWrite, {
        scopeNote: resumeScopeNote,
      });
      logValidationLine(
        `[validation] finished ${completed}/${activeRepos.length} (${globalIndex + 1}/${REPOS.length} ${repo.slug})`,
      );
    },
  );

  const results = orderedSlots.filter((r): r is WorkerRepoResult => r != null);
  const launchCohort = results.filter((r) => r.repo.shouldLaunch);
  const launchOkCount = launchCohort.filter((r) => r.launch.ok).length;
  const minLaunchOkAtTarget =
    launchCohort.length === 0
      ? 0
      : Math.ceil(
          (launchCohort.length * LAUNCH_END_TO_END_TARGET_PERCENT) / 100,
        );
  if (launchCohort.length === 0) {
    logValidationLine(
      `[validation] KPI: no launch-eligible repos in this run (all rows had shouldLaunch=false — analysis-only cohort)`,
    );
  } else {
    logValidationLine(
      `[validation] KPI: launch+probe OK ${launchOkCount}/${launchCohort.length} (90% target: need ≥${minLaunchOkAtTarget})`,
    );
  }
  logValidationLine(
    `[validation] wrote ${isFilteredRun ? filteredResultsPath : resultsPath}`,
  );
}

void main().catch((error) => {
  const msg = `[validation] fatal ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`;
  process.stderr.write(msg);
  appendValidationLiveLog(msg);
  process.exitCode = 1;
});
