import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { app } from "electron";
import type { TestRepo } from "./repos.js";

type ClassificationType = "app" | "library" | "monorepo" | "static" | "unknown";

type WorkerRepoResult = {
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
    /** Strict validation: how we proved the app was really up (not just TCP). */
    verifiedBy?: "http" | "window" | "stdout" | null;
    verificationDetail?: string | null;
    /** After stop: all tracked listen ports released on localhost. */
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
};

const repo = JSON.parse(
  process.env.RUNMYREPO_VALIDATION_REPO ?? "{}",
) as TestRepo;
const cloneRoot = process.env.RUNMYREPO_VALIDATION_CLONE_ROOT
  ? path.resolve(process.env.RUNMYREPO_VALIDATION_CLONE_ROOT)
  : path.resolve(process.cwd(), ".repos");
const userDataRoot = process.env.RUNMYREPO_VALIDATION_USERDATA_ROOT
  ? path.resolve(process.env.RUNMYREPO_VALIDATION_USERDATA_ROOT)
  : path.resolve(process.cwd(), ".electron-userData");
const validationHttpPort = (() => {
  const raw = process.env.RUNMYREPO_VALIDATION_HTTP_PORT?.trim();
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 3000 || n > 64999) return null;
  return n;
})();
const workerResultPrefix = "__RUNMYREPO_VALIDATION_RESULT__=";
const workerStagePrefix = "__RUNMYREPO_VALIDATION_STAGE__=";
/**
 * Emit a coarse pipeline-phase marker to stdout. The runner tracks the last marker, so when the
 * outer per-repo timeout kills this worker externally — before any structured result is flushed —
 * the failure can name the phase that was in flight ("install" vs "launch" vs "probe") instead of
 * a blank "Timed out after Ns". Markers are emitted *before* each phase's work begins.
 */
function emitProgress(stage: string): void {
  try {
    process.stdout.write(`${workerStagePrefix}${stage}\n`);
  } catch {
    /* stdout closed; ignore */
  }
}
/**
 * Clone + detect + classify + setup can exceed 3m on heavier templates.
 * Keep this independent from install/launch budgets, and allow env override for stress runs.
 */
const prelaunchTimeoutMs = (() => {
  const raw = process.env.VALIDATION_PRELAUNCH_TIMEOUT_MS?.trim();
  if (!raw) return 600_000;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : 600_000;
})();
/** Wall-clock budget for prerequisite + dependency install steps (each step can take up to setup-run hard timeout). */
const installTimeoutMs = 1_800_000;
/** Large Next.js stores (e.g. commerce) can exceed 120s before the dev server reports running. */
/** Monorepos / Docker-backed Java can need several minutes before the dev process reports running. */
const launchTimeoutMs = 420_000;

let processServiceModule:
  | typeof import("../../apps/desktop/src/main/services/process-service.js")
  | null = null;
let dbModule: typeof import("../../apps/desktop/src/main/infra/db.js") | null =
  null;

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function safeRm(target: string): void {
  if (!fs.existsSync(target)) return;
  fs.rmSync(target, {
    recursive: true,
    force: true,
    maxRetries: 30,
    retryDelay: 250,
  });
}

function elapsedMs(start: number): number {
  return Math.round(performance.now() - start);
}

function asErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchUrlStatus(url: string): Promise<number> {
  const res = await fetch(url, { redirect: "manual" });
  return res.status;
}

const STRICT_HTTP_STATUSES_BASE = [
  200, 301, 302, 304, 307, 308, 401, 403,
];

function acceptableHttpStatusesForFramework(
  framework: string | null | undefined,
): number[] {
  const f = (framework ?? "").toLowerCase();
  const s = [...STRICT_HTTP_STATUSES_BASE];
  if (f.includes("flask")) s.push(404);
  return s;
}

async function waitUntilPortFreeLocalhost(
  port: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const busy = await new Promise<boolean>((resolve) => {
      const srv = net.createServer();
      srv.once("error", () => resolve(true));
      srv.once("listening", () => {
        srv.close(() => resolve(false));
      });
      srv.listen(port, "127.0.0.1");
    });
    if (!busy) return true;
    await sleep(250);
  }
  return false;
}

async function strictHttpVerify(
  url: string,
  framework: string | null | undefined,
): Promise<{ ok: boolean; status: number; detail: string }> {
  const res = await fetch(url, { redirect: "follow" });
  const acceptable = acceptableHttpStatusesForFramework(framework);
  const buf = await res.arrayBuffer();
  const bodyOk = buf.byteLength > 0;
  const ok = acceptable.includes(res.status) && bodyOk;
  const preview = new TextDecoder()
    .decode(buf.slice(0, Math.min(200, buf.byteLength)))
    .replace(/\s+/g, " ")
    .trim();
  const detail = `HTTP ${res.status}, ${buf.byteLength} bytes${preview ? `, head=${JSON.stringify(preview)}` : ""}`;
  return { ok, status: res.status, detail };
}

function verifyWindowsProcessWindow(pid: number): {
  ok: boolean;
  detail: string;
} {
  if (process.platform !== "win32" || !Number.isFinite(pid) || pid <= 0) {
    return { ok: false, detail: "window check only on Windows with valid pid" };
  }
  const script = String.raw`$root = ${pid}
$seen = @{}
$q = New-Object System.Collections.Queue
[void]$q.Enqueue($root)
while ($q.Count -gt 0) {
  $p = $q.Dequeue()
  if ($seen.ContainsKey($p)) { continue }
  $seen[$p] = $true
  $proc = Get-Process -Id $p -ErrorAction SilentlyContinue
  if ($proc -and $proc.MainWindowHandle -ne [IntPtr]::Zero) { exit 0 }
  Get-CimInstance Win32_Process -Filter "ParentProcessId=$p" -ErrorAction SilentlyContinue | ForEach-Object { [void]$q.Enqueue($_.ProcessId) }
}
exit 1`;
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true, timeout: 20_000 },
  );
  const ok = r.status === 0;
  return {
    ok,
    detail: ok
      ? `HWND>0 in PID tree from ${pid}`
      : `no HWND in tree from ${pid} (stdout=${(r.stdout ?? "").slice(0, 200)})`,
  };
}

function verifyTaskStyleLogs(
  tail: string,
  projectType: string | null,
  framework: string | null,
): { ok: boolean; detail: string } {
  const t = tail.toLowerCase();
  const fw = (framework ?? "").toLowerCase();
  const pt = (projectType ?? "").toLowerCase();
  const patterns: RegExp[] = [
    /you can now view your streamlit app/i,
    /flutter run key commands/i,
    /flutter\.dev/i,
    /listening on http/i,
    /local:\s*http/i,
    /ready in \d+ms/i,
    /compiled successfully/i,
  ];
  if (pt.includes("streamlit") || fw.includes("streamlit")) {
    patterns.unshift(/streamlit.*8501/i);
  }
  for (const re of patterns) {
    if (re.test(tail)) {
      return { ok: true, detail: `matched ${re.source.slice(0, 80)}` };
    }
  }
  return {
    ok: false,
    detail: `no readiness pattern in log tail (${tail.slice(-400)})`,
  };
}

/** Smoke-test PORT and framework defaults often disagree; try matrix + README + profile + detected ports. */
function buildHttpProbeCandidates(
  repo: TestRepo,
  selectedProfile: CandidateLaunchProfile,
  runningInstance: {
    readyUrls?: string[];
    detectedPorts?: number[];
  },
  readmePort: number | null,
): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const push = (u: string | null | undefined) => {
    if (!u) return;
    const t = u.trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    urls.push(t);
  };
  for (const u of runningInstance.readyUrls ?? []) {
    push(u);
  }
  for (const u of selectedProfile.expectedUrls ?? []) {
    push(u);
  }
  const ports: number[] = [];
  const addPort = (p: number | null | undefined) => {
    if (typeof p === "number" && p > 0 && p < 65536 && !ports.includes(p)) {
      ports.push(p);
    }
  };
  addPort(repo.expectedPort ?? null);
  addPort(readmePort);
  for (const p of selectedProfile.expectedPorts ?? []) {
    addPort(p);
  }
  for (const p of runningInstance.detectedPorts ?? []) {
    addPort(p);
  }
  for (const p of ports) {
    push(`http://127.0.0.1:${p}`);
    push(`http://localhost:${p}`);
  }
  return urls;
}

function portFromHttpUrl(u: string): number | null {
  try {
    const parsed = new URL(u);
    const n = parsed.port ? parseInt(parsed.port, 10) : null;
    return n && Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function emitAndExit(result: WorkerRepoResult, exitCode: number): void {
  console.log(`${workerResultPrefix}${JSON.stringify(result)}`);
  app.exit(exitCode);
}

function ensureValidationToolPaths(): void {
  if (process.platform !== "win32") return;
  const delimiter = path.delimiter;
  const currentRaw = process.env.PATH ?? process.env.Path ?? "";
  const parts = currentRaw
    .split(delimiter)
    .map((p) => p.trim())
    .filter(Boolean);
  const seen = new Set(parts.map((p) => p.toLowerCase()));
  const addPath = (candidate: string | undefined) => {
    if (!candidate) return;
    const normalized = candidate.trim();
    if (!normalized) return;
    if (!fs.existsSync(normalized)) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    parts.push(normalized);
    seen.add(key);
  };
  addPath(process.env.APPDATA ? path.join(process.env.APPDATA, "npm") : undefined);
  addPath(
    process.env.USERPROFILE
      ? path.join(process.env.USERPROFILE, ".corepack", "bin")
      : undefined,
  );
  addPath("C:\\Program Files\\Git\\cmd");
  addPath("C:\\Program Files\\Git\\bin");
  const merged = parts.join(delimiter);
  process.env.PATH = merged;
  process.env.Path = merged;
}

type CandidateLaunchProfile = {
  id: string;
  command?: string;
  args?: string[];
  source?: string | null;
  isDefault?: boolean;
  expectedPorts?: number[];
  expectedUrls?: string[];
};

function launchCommandText(profile: CandidateLaunchProfile): string {
  return `${profile.command ?? ""} ${(profile.args ?? []).join(" ")}`.trim();
}

function profileUsesYarn(profile: CandidateLaunchProfile): boolean {
  const cmd = (profile.command ?? "").trim().toLowerCase();
  const text = launchCommandText(profile).toLowerCase();
  if (/^yarn(\.cmd)?$/i.test(cmd)) return true;
  if (/^yarn(\.cmd)?\s/i.test(cmd)) return true;
  return /\byarn(\.cmd)?\s+run\b/.test(text);
}

function profileUsesPnpm(profile: CandidateLaunchProfile): boolean {
  const cmd = (profile.command ?? "").trim().toLowerCase();
  const text = launchCommandText(profile).toLowerCase();
  if (/^pnpm(\.cmd)?$/i.test(cmd)) return true;
  if (/^pnpm(\.cmd)?\s/i.test(cmd)) return true;
  return /\bpnpm(\.cmd)?\s+run\b/.test(text);
}

function profileUsesBun(profile: CandidateLaunchProfile): boolean {
  const cmd = (profile.command ?? "").trim().toLowerCase();
  const text = launchCommandText(profile).toLowerCase();
  if (/^bun(\.exe)?$/i.test(cmd)) return true;
  if (/^bun(\.exe)?\s/i.test(cmd)) return true;
  return /\bbun(\.exe)?\s+run\b/.test(text);
}

function profileUsesNpm(profile: CandidateLaunchProfile): boolean {
  const cmd = (profile.command ?? "").trim().toLowerCase();
  const text = launchCommandText(profile).toLowerCase();
  if (/^npm(\.cmd)?$/i.test(cmd)) return true;
  if (/^npm(\.cmd)?\s/i.test(cmd)) return true;
  return /\bnpm(\.cmd)?\s+run\b/.test(text);
}

function scoreLaunchProfile(
  profile: CandidateLaunchProfile,
  preferredPackageManager: string | null,
): number {
  const text = launchCommandText(profile).toLowerCase();
  let score = 0;
  if (!text) return -1000;

  if (profile.source === "detected") score += 45;
  if (profile.source === "readme") score += 10;
  if (profile.isDefault) score += 8;

  if (/\b(dev|start|serve|preview|bootrun|spring-boot:run)\b/.test(text)) {
    score += 20;
  }
  if (/\b(next|vite|nuxt|astro|remix|svelte|react|node)\b/.test(text)) {
    score += 10;
  }
  const preferred = (preferredPackageManager ?? "").toLowerCase();
  if (preferred === "bun") {
    if (profileUsesBun(profile)) score += 40;
    if (profileUsesNpm(profile)) score -= 35;
    if (/\bdev:web\b/.test(text)) score += 28;
    if (/\bdev:wasm\b/.test(text) || /\bbun\s+run\s+dev:wasm\b/.test(text)) {
      score -= 42;
    }
  } else if (preferred === "pnpm") {
    if (profileUsesPnpm(profile)) score += 25;
    if (profileUsesNpm(profile)) score -= 10;
  } else if (preferred === "yarn") {
    if (profileUsesYarn(profile)) score += 25;
    if (profileUsesNpm(profile)) score -= 10;
  }
  if (/docker\s+compose\b/.test(text) || /\bdocker-compose\b/.test(text)) {
    score -= 45;
  }
  if (
    /\b(db|database|migrate|migration|seed|studio|push|generate|lint|test)\b/.test(
      text,
    )
  ) {
    score -= 30;
  }
  if (/\b(mysql|postgres|redis)\b/.test(text)) {
    score -= 40;
  }
  if (/\b(build)\b/.test(text) && !/\b(start|serve|dev)\b/.test(text)) {
    score -= 15;
  }
  return score;
}

function pickBestLaunchProfile(
  profiles: CandidateLaunchProfile[],
  preferredPackageManager: string | null,
): CandidateLaunchProfile | null {
  if (profiles.length === 0) return null;
  const ranked = [...profiles].sort((a, b) => {
    const scoreDiff =
      scoreLaunchProfile(b, preferredPackageManager) -
      scoreLaunchProfile(a, preferredPackageManager);
    if (scoreDiff !== 0) return scoreDiff;
    if ((b.isDefault ? 1 : 0) !== (a.isDefault ? 1 : 0)) {
      return (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0);
    }
    return launchCommandText(a).localeCompare(launchCommandText(b));
  });
  return ranked[0] ?? null;
}

async function main(): Promise<void> {
  ensureValidationToolPaths();
  const userDataPath = path.join(userDataRoot, repo.slug);
  app.setPath("userData", userDataPath);
  ensureDir(cloneRoot);
  ensureDir(userDataRoot);
  await app.whenReady();

  const detectorService =
    await import("../../apps/desktop/src/main/services/detector-service.js");
  const classifierService =
    await import("../../apps/desktop/src/main/services/project-classifier.js");
  const setupAnalysisService =
    await import("../../apps/desktop/src/main/services/setup-analysis-service.js");
  const inventoryService =
    await import("../../apps/desktop/src/main/services/inventory-service.js");
  const readmeLaunchMerge =
    await import("../../apps/desktop/src/main/services/readme-launch-merge.js");
  const cloneService =
    await import("../../apps/desktop/src/main/services/git-clone-service.js");
  const setupRunService =
    await import("../../apps/desktop/src/main/services/setup-run-service.js");
  processServiceModule =
    await import("../../apps/desktop/src/main/services/process-service.js");
  const logServiceModule =
    await import("../../apps/desktop/src/main/services/log-service.js");
  const setupStateService =
    await import("../../apps/desktop/src/main/services/setup-state-service.js");
  const setupEnvService =
    await import("../../apps/desktop/src/main/services/setup-env-service.js");
  const cacheService =
    await import("../../apps/desktop/src/main/services/cache-service.js");
  const hashProjectModule =
    await import("../../apps/desktop/src/main/infra/hash-project.js");
  dbModule = await import("../../apps/desktop/src/main/infra/db.js");
  const githubApiService =
    await import("../../apps/desktop/src/main/services/github-api-service.js");
  const sharedModule = await import("../../packages/shared/src/index.ts");
  const githubUrlModule =
    await import("../../packages/shared/src/utils/github-url.ts");
  const pathUtilsModule =
    await import("../../packages/shared/src/utils/paths.ts");

  const result: WorkerRepoResult = {
    repo,
    status: "FAIL",
    stage: "clone",
    notes: [],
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
      summary: "",
    },
    launch: {
      attempted: false,
      ok: false,
      skippedReason: null,
      stage: null,
      selectedProfile: null,
      selectedProfileSource: null,
      fallbackUsed: false,
      port: null,
      httpStatus: null,
      firstResponseMs: null,
      error: null,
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
      total: 0,
    },
    rateLimit: {
      checked: false,
      remaining: null,
      resetAt: null,
      source: null,
      waited: false,
    },
  };

  let instanceId: string | null = null;
  let trackedPortsForShutdown: number[] = [];
  const repoRoot = path.join(cloneRoot, repo.slug);
  const totalStart = performance.now();

  try {
    const ref = githubUrlModule.parseGitHubUrl(repo.url);
    if (!ref) throw new Error("Invalid GitHub URL");

    safeRm(repoRoot);
    safeRm(userDataPath);
    ensureDir(cloneRoot);
    ensureDir(userDataPath);

    const prelaunchDeadline = Date.now() + prelaunchTimeoutMs;

    emitProgress("clone");
    const cloneStart = performance.now();
    const clone = await cloneService.cloneRepo(
      {
        url: ref.cloneUrl,
        destination: repoRoot,
        shallow: true,
        branch: ref.branch,
      },
      () => {},
    ).promise;
    result.timingsMs.clone = elapsedMs(cloneStart);
    result.clonePath = repoRoot;

    if (!clone.success) {
      try {
        result.rateLimit.checked = true;
        result.rateLimit.source = "fetchRepoMeta";
        await githubApiService.fetchRepoMeta(ref.owner, ref.repo);
      } catch (error) {
        if (error instanceof githubApiService.GitHubApiError) {
          if (error.code === "RATE_LIMITED") {
            result.rateLimit.waited = true;
            await sleep(60_000);
            try {
              await githubApiService.fetchRepoMeta(ref.owner, ref.repo);
            } catch {
              /* ignore */
            }
          } else if (error.code === "REPO_NOT_FOUND") {
            throw new Error("REPO NOT FOUND");
          }
        }
      }
      throw new Error(clone.error ?? "Clone failed");
    }

    emitProgress("detect");
    const detectStart = performance.now();
    const resolvedDetection = await detectorService.resolveBestDetectionTarget(
      repoRoot,
      { preferredSubdirectory: ref.subdirectory ?? null },
    );
    const projectPath = resolvedDetection?.projectPath
      ? path.resolve(resolvedDetection.projectPath)
      : ref.subdirectory
        ? path.resolve(repoRoot, ref.subdirectory)
        : repoRoot;
    result.projectPath = projectPath;
    detectorService.getFileSignature(projectPath);
    const detectResult =
      resolvedDetection?.projectPath === projectPath
        ? resolvedDetection.result
        : await detectorService.detect(projectPath);
    result.timingsMs.detect = elapsedMs(detectStart);
    result.detect = {
      ok: true,
      type: detectResult?.type ?? null,
      framework: detectResult?.framework ?? null,
      confidence: detectResult?.confidence ?? null,
    };
    result.stage = "detect";

    emitProgress("classify");
    const classifyStart = performance.now();
    const classification = classifierService.classifyProject(projectPath);
    result.timingsMs.classify = elapsedMs(classifyStart);
    result.classification = {
      ok: true,
      actual: classification.type,
      expected: repo.expectedClassification,
      match: classification.type === repo.expectedClassification,
      confidence: classification.confidence,
      reason: classification.reason,
    };
    result.stage = "classify";

    const projectHash = hashProjectModule.hashProject(projectPath);
    const detectedPort =
      detectResult?.suggestedLaunchProfiles?.[0]?.expectedPorts?.[0] ?? null;
    const detectedUrl =
      detectResult?.suggestedLaunchProfiles?.[0]?.expectedUrls?.[0] ?? null;
    const { id: projectId } = inventoryService.upsertProject({
      name: pathUtilsModule.nameFromPath(repoRoot),
      path: projectPath,
      rootPath: repoRoot,
      projectHash,
      type: detectResult?.type ?? "unknown",
      framework: detectResult?.framework ?? null,
      language: detectResult?.language ?? null,
      configSource: "detected",
      detectedPort,
      detectedUrl,
      sizeBytes: null,
      githubUrl: repo.url,
    });

    const baseProfiles =
      detectResult?.suggestedLaunchProfiles?.map((profile) => ({
        projectId,
        name: profile.name,
        kind: profile.kind,
        command: profile.command,
        args: profile.args,
        exePath: profile.exePath,
        workingDirectory: profile.workingDirectory ?? ".",
        env: profile.env ?? {},
        expectedPorts: profile.expectedPorts ?? [],
        expectedUrls: profile.expectedUrls ?? [],
        isDefault: profile.isDefault ?? false,
        source: "detected" as const,
      })) ?? [];

    emitProgress("setup");
    const readme =
      await setupAnalysisService.parseReadmeSetupSection(projectPath);
    const profiles = readmeLaunchMerge.mergeReadmeLaunchProfileInserts(
      projectId,
      baseProfiles,
      readme,
    );
    inventoryService.saveLaunchProfiles(projectId, profiles);

    const setupStart = performance.now();
    const detectedPackageManager =
      await setupAnalysisService.detectPackageManager(projectPath);
    const plan = await setupAnalysisService.analyzeSetup(projectId);
    result.timingsMs.setup = elapsedMs(setupStart);
    if (!plan) throw new Error("Setup plan was null");

    setupStateService.persistSetupPlanResult(
      projectId,
      setupAnalysisService.planHasFailingRequiredSteps(plan),
    );
    const readmeCommands = [
      readme?.runCommand,
      ...(readme?.runSectionCommands ?? []),
    ].filter((command): command is string =>
      Boolean(command && command.trim()),
    );
    const dependencySteps = plan.steps.filter(
      (step) => step.kind === "dependency",
    );
    const prerequisiteSteps = plan.steps.filter(
      (step) => step.kind === "prerequisite",
    );
    const envStep = plan.steps.find((step) => step.kind === "env");
    const envMissing =
      envStep?.kind === "env"
        ? envStep.variables.filter((variable) => variable.status === "missing")
            .length
        : 0;
    const failingRequired = plan.steps.filter(
      (step) =>
        (step.kind === "prerequisite" || step.kind === "dependency") &&
        step.status !== "pass" &&
        step.status !== "warning" &&
        step.status !== "waiting" &&
        (step.kind !== "prerequisite" || step.isRequired !== false),
    ).length;

    result.setup = {
      ok: true,
      packageManager: detectedPackageManager?.name ?? null,
      readmeCommands,
      readmePort: readme?.readmePort ?? null,
      totalSteps: plan.totalSteps,
      failingRequired,
      blockingSteps: sharedModule.getLaunchBlockedReason(plan) ? 1 : 0,
      dependencySteps: dependencySteps.length,
      prerequisiteSteps: prerequisiteSteps.length,
      envMissing,
      summary: `${plan.totalSteps} steps, ${dependencySteps.length} dependency, ${prerequisiteSteps.length} prerequisite, ${envMissing} missing env vars`,
    };
    const prereqNoteIndex = result.notes.push(
      `Prereqs: ${prerequisiteSteps.map((step) => `${step.id}:${step.status}`).join(", ") || "-"}`,
    );
    const depNoteIndex = result.notes.push(
      `Deps: ${dependencySteps.map((step) => `${step.id}:${step.status}`).join(", ") || "-"}`,
    );
    result.stage = "setup";

    if (Date.now() > prelaunchDeadline) {
      throw new Error("Timed out during clone/detect/classify/setup");
    }

    if (!repo.shouldLaunch) {
      result.launch = {
        attempted: false,
        ok: false,
        skippedReason: "shouldLaunch=false",
        stage: "skip",
        selectedProfile: null,
        selectedProfileSource: null,
        fallbackUsed: false,
        port: null,
        httpStatus: null,
        firstResponseMs: null,
        error: null,
        verifiedBy: null,
        verificationDetail: null,
        portsReleased: null,
      };
      result.status = "PASS";
      result.stage = "complete";
    } else {
      result.launch.attempted = true;
      emitProgress("install");
      const installDeadline = Date.now() + installTimeoutMs;
      const installStart = performance.now();
      const project = inventoryService.getProject(projectId);
      if (project?.path) {
        setupEnvService.applySmokeTestEnvOverrides(
          project.path,
          validationHttpPort ??
            repo.expectedPort ??
            project.detectedPort ??
            3000,
        );
        cacheService.invalidateByKey(`setup:${projectId}`);
        cacheService.invalidateByKey(`health:${projectId}`);
      }

      let launchPlan =
        (await setupAnalysisService.analyzeSetup(projectId)) ?? plan;
      for (const step of launchPlan.steps) {
        if (
          step.kind === "prerequisite" &&
          step.status !== "pass" &&
          step.status !== "warning" &&
          (step.installCommand ||
            step.id === "prereq_pnpm" ||
            step.id === "prereq_yarn" ||
            step.id === "prereq_bun")
        ) {
          if (Date.now() > installDeadline) {
            throw new Error("Timed out during install before launch");
          }
          const prereq = await setupRunService.runPrerequisiteInstall(
            projectId,
            step.id,
          );
          if (!prereq.success) {
            result.launch.stage = "install";
            throw new Error(
              prereq.errorMessage ?? `Prerequisite failed: ${step.id}`,
            );
          }
          cacheService.invalidateByKey(`setup:${projectId}`);
          cacheService.invalidateByKey(`health:${projectId}`);
          launchPlan =
            (await setupAnalysisService.analyzeSetup(projectId)) ?? launchPlan;
        }
      }

      for (const step of launchPlan.steps) {
        if (
          step.kind === "dependency" &&
          step.status !== "pass" &&
          step.status !== "waiting"
        ) {
          if (Date.now() > installDeadline) {
            throw new Error("Timed out during dependency install");
          }
          const dep = await setupRunService.runAutomatedStep(
            projectId,
            step.id,
          );
          result.notes.push(
            `Dependency attempt ${step.id}: ${dep.success ? "success" : (dep.errorMessage ?? "failed")}`,
          );
          if (!dep.success) {
            result.launch.stage = "install";
            throw new Error(
              dep.errorMessage ?? `Dependency step failed: ${step.id}`,
            );
          }
          cacheService.invalidateByKey(`setup:${projectId}`);
          cacheService.invalidateByKey(`health:${projectId}`);
        }
      }
      result.timingsMs.install = elapsedMs(installStart);

      launchPlan =
        (await setupAnalysisService.analyzeSetup(projectId)) ?? launchPlan;
      const latestDependencySteps = launchPlan.steps.filter(
        (step) => step.kind === "dependency",
      );
      const latestPrerequisiteSteps = launchPlan.steps.filter(
        (step) => step.kind === "prerequisite",
      );
      const latestEnvStep = launchPlan.steps.find(
        (step) => step.kind === "env",
      );
      const latestEnvMissing =
        latestEnvStep?.kind === "env"
          ? latestEnvStep.variables.filter(
              (variable) => variable.status === "missing",
            ).length
          : 0;
      const latestFailingRequired = launchPlan.steps.filter(
        (step) =>
          (step.kind === "prerequisite" || step.kind === "dependency") &&
          step.status !== "pass" &&
          step.status !== "warning" &&
          step.status !== "waiting" &&
          (step.kind !== "prerequisite" || step.isRequired !== false),
      ).length;
      result.setup = {
        ...result.setup,
        totalSteps: launchPlan.totalSteps,
        failingRequired: latestFailingRequired,
        blockingSteps: sharedModule.getLaunchBlockedReason(launchPlan) ? 1 : 0,
        dependencySteps: latestDependencySteps.length,
        prerequisiteSteps: latestPrerequisiteSteps.length,
        envMissing: latestEnvMissing,
        summary: `${launchPlan.totalSteps} steps, ${latestDependencySteps.length} dependency, ${latestPrerequisiteSteps.length} prerequisite, ${latestEnvMissing} missing env vars`,
      };
      result.notes[prereqNoteIndex - 1] =
        `Prereqs: ${latestPrerequisiteSteps.map((step) => `${step.id}:${step.status}`).join(", ") || "-"}`;
      result.notes[depNoteIndex - 1] =
        `Deps: ${latestDependencySteps.map((step) => `${step.id}:${step.status}`).join(", ") || "-"}`;
      setupStateService.persistSetupPlanResult(
        projectId,
        setupAnalysisService.planHasFailingRequiredSteps(launchPlan),
      );
      const blockedReason = sharedModule.getLaunchBlockedReason(launchPlan);
      if (blockedReason) {
        result.launch.stage = "install";
        throw new Error(blockedReason);
      }

      const profilesAfterSetup = inventoryService.listLaunchProfiles(projectId);
      const yarnPrereq = launchPlan.steps.find(
        (s) => s.kind === "prerequisite" && s.id === "prereq_yarn",
      );
      const allowYarnLaunchProfiles =
        !yarnPrereq ||
        yarnPrereq.status === "pass" ||
        yarnPrereq.status === "warning";
      const pnpmPrereq = launchPlan.steps.find(
        (s) => s.kind === "prerequisite" && s.id === "prereq_pnpm",
      );
      const allowPnpmLaunchProfiles =
        !pnpmPrereq ||
        pnpmPrereq.status === "pass" ||
        pnpmPrereq.status === "warning";
      const bunPrereq = launchPlan.steps.find(
        (s) => s.kind === "prerequisite" && s.id === "prereq_bun",
      );
      const allowBunLaunchProfiles = !bunPrereq || bunPrereq.status === "pass";
      let profileCandidates = profilesAfterSetup as CandidateLaunchProfile[];
      if (!allowYarnLaunchProfiles && profileCandidates.length > 0) {
        const withoutYarn = profileCandidates.filter((p) => !profileUsesYarn(p));
        if (withoutYarn.length > 0) {
          profileCandidates = withoutYarn;
        }
      }
      if (!allowPnpmLaunchProfiles && profileCandidates.length > 0) {
        const withoutPnpm = profileCandidates.filter((p) => !profileUsesPnpm(p));
        if (withoutPnpm.length > 0) {
          profileCandidates = withoutPnpm;
        }
      }
      if (!allowBunLaunchProfiles && profileCandidates.length > 0) {
        const withoutBun = profileCandidates.filter((p) => !profileUsesBun(p));
        if (withoutBun.length > 0) {
          profileCandidates = withoutBun;
        }
      }
      const selectedProfile = pickBestLaunchProfile(
        profileCandidates,
        detectedPackageManager?.name ?? null,
      );
      if (!selectedProfile) {
        result.launch.stage = "launch";
        throw new Error("No launch profile found");
      }

      result.launch.selectedProfile =
        `${selectedProfile.command ?? ""} ${(selectedProfile.args ?? []).join(" ")}`.trim();
      result.launch.selectedProfileSource = selectedProfile.source ?? null;
      result.launch.fallbackUsed = selectedProfile.source === "readme";

      emitProgress("launch");
      const launchStart = performance.now();
      const launchDeadline = Date.now() + launchTimeoutMs;
      const startResult = await processServiceModule.processService.start(
        projectId,
        selectedProfile.id,
        {},
      );
      if (
        !startResult ||
        !("instanceId" in startResult) ||
        !startResult.instanceId
      ) {
        result.launch.stage = "launch";
        throw new Error(`Launch start failed: ${JSON.stringify(startResult)}`);
      }
      instanceId = startResult.instanceId;

      let runningInstance =
        processServiceModule.processService
          .listAll()
          .find((instance) => instance.id === instanceId) ?? null;
      while (Date.now() <= launchDeadline) {
        runningInstance =
          processServiceModule.processService
            .listAll()
            .find((instance) => instance.id === instanceId) ?? null;
        const hasReadySignal =
          Boolean(runningInstance?.readyUrls?.length) ||
          Boolean(runningInstance?.detectedPorts?.length);
        if (runningInstance?.status === "running" || hasReadySignal) break;
        if (
          runningInstance?.status === "failed" ||
          runningInstance?.status === "stopped"
        ) {
          result.launch.stage = "launch";
          throw new Error(
            runningInstance.lastError ??
              `Instance ended as ${runningInstance.status}`,
          );
        }
        await sleep(1_000);
      }
      const hasReadySignal =
        Boolean(runningInstance?.readyUrls?.length) ||
        Boolean(runningInstance?.detectedPorts?.length);
      if (!runningInstance || (!hasReadySignal && runningInstance.status !== "running")) {
        result.launch.stage = "launch";
        throw new Error("Launch did not reach running state before timeout");
      }

      trackedPortsForShutdown = [
        ...(runningInstance.detectedPorts?.filter(
          (p) => typeof p === "number" && p > 0 && p < 65536,
        ) ?? []),
      ];

      emitProgress("probe");
      const probeUrls = buildHttpProbeCandidates(
        repo,
        selectedProfile,
        runningInstance,
        readme?.readmePort ?? null,
      );

      const runtimeMode =
        repo.runtimeModeHint ??
        sharedModule.inferLaunchRuntimeMode(
          result.detect.type ?? "unknown",
          selectedProfile,
        );

      const verifyStrictLaunch = async (): Promise<{
        ok: boolean;
        verifiedBy: "http" | "window" | "stdout";
        detail: string;
        httpStatus: number | null;
        firstResponseMs: number;
      }> => {
        const fw = result.detect.framework;
        const t0 = performance.now();
        if (runtimeMode === "http") {
          if (probeUrls.length === 0) {
            return {
              ok: false,
              verifiedBy: "http",
              detail: "no probe URLs for http runtime mode",
              httpStatus: null,
              firstResponseMs: elapsedMs(t0),
            };
          }
          while (Date.now() <= launchDeadline) {
            for (const candidate of probeUrls) {
              try {
                const v = await strictHttpVerify(candidate, fw);
                if (v.ok) {
                  return {
                    ok: true,
                    verifiedBy: "http",
                    detail: v.detail,
                    httpStatus: v.status,
                    firstResponseMs: elapsedMs(t0),
                  };
                }
              } catch {
                /* try next URL */
              }
            }
            await sleep(1_000);
          }
          return {
            ok: false,
            verifiedBy: "http",
            detail: "strict HTTP probe failed for all candidates",
            httpStatus: null,
            firstResponseMs: elapsedMs(t0),
          };
        }

        if (runtimeMode === "process") {
          const pid = runningInstance?.pid ?? 0;
          if (process.platform === "win32" && pid > 0) {
            const w = verifyWindowsProcessWindow(pid);
            if (w.ok) {
              return {
                ok: true,
                verifiedBy: "window",
                detail: w.detail,
                httpStatus: null,
                firstResponseMs: elapsedMs(t0),
              };
            }
          }
          for (const candidate of probeUrls) {
            try {
              const v = await strictHttpVerify(candidate, fw);
              if (v.ok) {
                return {
                  ok: true,
                  verifiedBy: "http",
                  detail: `desktop HTTP fallback: ${v.detail}`,
                  httpStatus: v.status,
                  firstResponseMs: elapsedMs(t0),
                };
              }
            } catch {
              /* ignore */
            }
          }
          return {
            ok: false,
            verifiedBy: "window",
            detail:
              process.platform === "win32"
                ? "no HWND in process tree and strict HTTP failed"
                : "non-Windows: process mode needs HTTP fallback; strict HTTP failed",
            httpStatus: null,
            firstResponseMs: elapsedMs(t0),
          };
        }

        while (Date.now() <= launchDeadline) {
          if (!instanceId) break;
          const tail =
            (await logServiceModule.logService.getTail(instanceId, 500)) ?? "";
          const t = verifyTaskStyleLogs(
            tail,
            result.detect.type,
            fw,
          );
          if (t.ok) {
            return {
              ok: true,
              verifiedBy: "stdout",
              detail: t.detail,
              httpStatus: null,
              firstResponseMs: elapsedMs(t0),
            };
          }
          for (const candidate of probeUrls) {
            try {
              const v = await strictHttpVerify(candidate, fw);
              if (v.ok) {
                return {
                  ok: true,
                  verifiedBy: "http",
                  detail: `task HTTP fallback: ${v.detail}`,
                  httpStatus: v.status,
                  firstResponseMs: elapsedMs(t0),
                };
              }
            } catch {
              /* ignore */
            }
          }
          await sleep(1_000);
        }
        return {
          ok: false,
          verifiedBy: "stdout",
          detail: "task log + HTTP verification timed out",
          httpStatus: null,
          firstResponseMs: elapsedMs(t0),
        };
      };

      const verdict = await verifyStrictLaunch();
      // Node dev servers (Next/Vite) should still be running after a 200 probe. If the child
      // already exited non-zero, the probe may have hit a stale listener or a race — do not PASS.
      if (verdict.ok && result.detect.type === "node_web_app") {
        const postProbeInstance =
          processServiceModule.processService
            .listAll()
            .find((i) => i.id === instanceId) ?? null;
        if (
          postProbeInstance &&
          (postProbeInstance.status === "stopped" ||
            postProbeInstance.status === "failed") &&
          postProbeInstance.exitCode != null &&
          postProbeInstance.exitCode !== 0
        ) {
          throw new Error(
            postProbeInstance.lastError ??
              `The dev process exited with code ${postProbeInstance.exitCode} after the HTTP probe (response may not be from this run).`,
          );
        }
      }
      result.timingsMs.launchProbe = verdict.firstResponseMs;
      result.launch.stage = "probe";
      result.launch.ok = verdict.ok;
      result.launch.verifiedBy = verdict.verifiedBy;
      result.launch.verificationDetail = verdict.detail;
      result.launch.httpStatus = verdict.httpStatus;
      result.launch.firstResponseMs = verdict.firstResponseMs;
      if (verdict.ok && probeUrls.length > 0) {
        const winning = probeUrls[0];
        const fromUrl = portFromHttpUrl(winning);
        result.launch.port =
          fromUrl ??
          runningInstance.detectedPorts?.[0] ??
          selectedProfile.expectedPorts?.[0] ??
          repo.expectedPort ??
          null;
      } else if (verdict.ok) {
        result.launch.port =
          runningInstance.detectedPorts?.[0] ??
          selectedProfile.expectedPorts?.[0] ??
          repo.expectedPort ??
          null;
      }

      if (!verdict.ok) {
        throw new Error(
          verdict.detail ||
            "Launch verification failed (strict probe / window / log)",
        );
      }

      result.status = "PASS";
      result.stage = "complete";
    }
  } catch (error) {
    result.error = asErrorMessage(error);
    if (result.error === "REPO NOT FOUND" && repo.slug === "fake-repo") {
      result.status = "PASS";
      result.stage = "complete";
      result.classification = {
        ok: true,
        actual: "unknown",
        expected: repo.expectedClassification,
        match: true,
        confidence: 1,
        reason: "Expected nonexistent repository.",
      };
      result.launch = {
        attempted: false,
        ok: false,
        skippedReason: "expected missing repo",
        stage: "skip",
        selectedProfile: null,
        selectedProfileSource: null,
        fallbackUsed: false,
        port: null,
        httpStatus: null,
        firstResponseMs: null,
        error: null,
        verifiedBy: null,
        verificationDetail: null,
        portsReleased: null,
      };
      result.notes.push("Expected REPO NOT FOUND");
    } else {
      result.status = "FAIL";
      result.launch.error = result.launch.error ?? result.error;
      result.notes.push(result.error);
    }
  } finally {
    result.timingsMs.total = elapsedMs(totalStart);
    if (instanceId && processServiceModule) {
      try {
        await Promise.race([
          processServiceModule.processService.stop(instanceId),
          sleep(15_000),
        ]);
      } catch {
        /* ignore */
      }
      if (trackedPortsForShutdown.length > 0) {
        let allFree = true;
        for (const p of trackedPortsForShutdown) {
          const free = await waitUntilPortFreeLocalhost(p, 8_000);
          if (!free) allFree = false;
        }
        result.launch.portsReleased = allFree;
      } else {
        result.launch.portsReleased = true;
      }
    }
    if (dbModule) {
      try {
        dbModule.closeDb();
      } catch {
        /* ignore */
      }
    }
  }

  emitAndExit(result, result.status === "PASS" ? 0 : 1);
  return;
}

void main().catch((error) => {
  const fallback: WorkerRepoResult = {
    repo,
    status: "FAIL",
    stage: "complete",
    error: asErrorMessage(error),
    notes: [asErrorMessage(error)],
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
      summary: "",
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
      error: asErrorMessage(error),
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
      total: 0,
    },
    rateLimit: {
      checked: false,
      remaining: null,
      resetAt: null,
      source: null,
      waited: false,
    },
  };
  emitAndExit(fallback, 1);
});
