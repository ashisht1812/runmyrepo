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
const cloneRoot = path.join(validationRoot, ".repos");
const userDataRoot = path.join(validationRoot, ".electron-userData");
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
/** Install + dev server + HTTP probe can exceed ~5m on large Next.js / monorepos; keep above worker launch wait + slack. */
const repoTimeoutMs = 600_000;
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
const activeRepos = (
  repoSlugFilter
    ? REPOS.filter((repo) => repo.slug.toLowerCase() === repoSlugFilter)
    : REPOS
).slice(0, repoLimit ?? REPOS.length);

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
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeRm(target: string): Promise<void> {
  if (!fs.existsSync(target)) return;
  let lastError: unknown = null;
  const maxAttempts = process.platform === "win32" ? 28 : 12;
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
        cleanupWorkspaceElectronProcesses();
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
  const rounds = process.platform === "win32" ? 5 : 2;
  for (let attempt = 0; attempt < rounds; attempt += 1) {
    cleanupWorkspaceElectronProcesses();
    if (attempt > 0) {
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
    return `OK ${status}`;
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
  return [...dirs];
}

function writeResults(
  results: WorkerRepoResult[],
  envInfo: { node: string; os: string; pnpm: string },
  rateLimit: {
    remaining: number | null;
    resetAt: string | null;
    waited: boolean;
    note: string;
  },
): void {
  const tierNames = [...new Set(activeRepos.map((repo) => repo.tier))];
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
  md += `**Date:** ${new Date().toISOString()}\n`;
  md += `**Environment:** ${envInfo.os}, Node ${envInfo.node}, pnpm ${envInfo.pnpm}\n`;
  md += `**Matrix size:** ${activeRepos.length} repos from the active validation run`;
  if (activeRepos.length !== REPOS.length) {
    md += ` (${REPOS.length} total in the provided spec)`;
  }
  md += "\n";
  md += `**GitHub API rate limit:** remaining ${rateLimit.remaining ?? "unknown"}, reset ${rateLimit.resetAt ?? "unknown"}${rateLimit.waited ? " (waited and retried once)" : ""}, status ${rateLimit.note}\n\n`;

  md += "## Summary\n";
  md +=
    "| Tier | Total | Detect OK | Classify OK | Launch OK | Launch Fail | Skip |\n";
  md +=
    "|------|-------|-----------|-------------|-----------|-------------|------|\n";
  for (const tier of tierNames) {
    const tierResults = results.filter((result) => result.repo.tier === tier);
    const tierRepos = activeRepos.filter((repo) => repo.tier === tier);
    md += `| ${tier} | ${tierRepos.length} | ${tierResults.filter((r) => r.detect.ok).length} | ${tierResults.filter((r) => r.classification.match).length} | ${tierResults.filter((r) => r.launch.attempted && r.launch.ok).length} | ${tierResults.filter((r) => r.launch.attempted && !r.launch.ok).length} | ${tierResults.filter((r) => !r.launch.attempted).length} |\n`;
  }

  md += "\n## Detailed Results\n";
  md +=
    "| # | Repo | Tier | Framework | Classification | Expected | Match? | Launch | Port | Time | README cmds | Notes |\n";
  md +=
    "|---|------|------|-----------|---------------|----------|--------|--------|------|------|-------------|-------|\n";
  results.forEach((result, index) => {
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

  fs.writeFileSync(resultsPath, `${md}\n`, "utf8");
}

function buildTimeoutResult(repo: TestRepo): WorkerRepoResult {
  return {
    repo,
    status: "FAIL",
    stage: "complete",
    error: `Timed out after ${Math.round(repoTimeoutMs / 1000)}s`,
    notes: ["Worker process exceeded the allowed repo timeout."],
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

async function runRepo(repo: TestRepo): Promise<WorkerRepoResult> {
  cleanupWorkspaceElectronProcesses();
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
    const injectedPath = [...toolDirs, process.env.PATH ?? ""]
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
    };

    const child = spawn(process.execPath, [electronCliPath, workerPath], {
      cwd: validationRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (result: WorkerRepoResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void (async () => {
        cleanupWorkspaceElectronProcesses();
        if (!keepArtifacts(result)) {
          try {
            await cleanupArtifactsWithRetry(repo.slug);
          } catch (error) {
            const detail =
              error instanceof Error ? error.message : String(error);
            result.notes.push(`Cleanup warning: ${detail}`);
          }
        }
        await sleep(1500);
        resolve(result);
      })();
    };

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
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
      finish(buildTimeoutResult(repo));
    }, repoTimeoutMs);

    child.on("exit", () => {
      if (settled) return;
      const line = stdout
        .split(/\r?\n/)
        .find((entry) => entry.startsWith(workerResultPrefix));
      if (!line) {
        const fallback = buildTimeoutResult(repo);
        fallback.error =
          `Worker exited without structured result. ${stderr || stdout || "No output."}`.slice(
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

async function main(): Promise<void> {
  ensureDir(cloneRoot);
  ensureDir(userDataRoot);

  const envInfo = {
    node: process.version,
    os: `${os.platform()} ${os.release()}`,
    pnpm: await getPnpmVersion(),
  };
  const rateLimit = await fetchRateLimitSnapshot();
  const results: WorkerRepoResult[] = [];

  writeResults(results, envInfo, rateLimit);
  logValidationLine(
    `[validation] starting sequential validation for ${activeRepos.length} repos`,
  );

  for (const [index, repo] of activeRepos.entries()) {
    logValidationLine(
      `[validation] ${index + 1}/${activeRepos.length} ${repo.slug}`,
    );
    const result = await runRepo(repo);
    results.push(result);
    writeResults(results, envInfo, rateLimit);
  }

  logValidationLine(`[validation] wrote ${resultsPath}`);
}

void main().catch((error) => {
  const msg = `[validation] fatal ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`;
  process.stderr.write(msg);
  appendValidationLiveLog(msg);
  process.exitCode = 1;
});
