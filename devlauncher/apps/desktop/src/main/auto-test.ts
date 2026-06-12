import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import { performance } from "node:perf_hooks";
import { getLaunchBlockedReason } from "@devlauncher/shared";
import { nameFromPath } from "@devlauncher/shared/utils/paths";
import { parseGitHubUrl } from "@devlauncher/shared/utils/github-url";
import type { FailureTaxonomyCode, RunDiagnostics } from "@devlauncher/shared";
import type {
  DependencyStep,
  EnvConfigStep,
  PrerequisiteStep,
  SetupPlan,
} from "@devlauncher/shared";
import {
  getFileSignature,
  resolveBestDetectionTarget,
} from "./services/detector-service.js";
import {
  cloneRepo,
  resolveDestination,
  type CloneResult,
} from "./services/git-clone-service.js";
import { hashProject } from "./infra/hash-project.js";
import { closeDb, getDb } from "./infra/db.js";
import {
  listLaunchProfiles,
  listProjects,
  normalizeGitHubUrl,
  saveLaunchProfiles,
  upsertProject,
  getProject,
  type LaunchProfileInsert,
} from "./services/inventory-service.js";
import {
  analyzeSetup,
  invalidateVersionCache,
  planHasFailingRequiredSteps,
  parseReadmeSetupSection,
} from "./services/setup-analysis-service.js";
import { mergeReadmeLaunchProfileInserts } from "./services/readme-launch-merge.js";
import {
  persistSetupPlanResult,
  getSetupState,
} from "./services/setup-state-service.js";
import {
  runAutomatedStep,
  runPrerequisiteInstall,
} from "./services/setup-run-service.js";
import { processService } from "./services/process-service.js";
import { logService } from "./services/log-service.js";
import { invalidateByKey } from "./services/cache-service.js";
import { applySmokeTestEnvOverrides } from "./services/setup-env-service.js";
import { buildAutoTestFailurePlaybook } from "@devlauncher/shared";
import type { FileSignature } from "@devlauncher/shared";

type RepoMatrixRow = {
  url: string;
  category: string;
  /** full_launch = expect running instance; clone_setup = detect + plan without launch requirement */
  expect: "full_launch" | "clone_setup";
};

const REPO_MATRIX: RepoMatrixRow[] = [
  {
    url: "https://github.com/vercel/next-react-server-components",
    category: "next",
    expect: "full_launch",
  },
  {
    url: "https://github.com/leerob/leerob.io",
    category: "next-content",
    expect: "full_launch",
  },
  {
    url: "https://github.com/steven-tey/dub",
    category: "next-monorepo",
    expect: "full_launch",
  },
  {
    url: "https://github.com/calcom/cal.com",
    category: "turbo-monorepo",
    expect: "clone_setup",
  },
  {
    url: "https://github.com/dubinc/dub",
    category: "next-commercial",
    expect: "full_launch",
  },
  {
    url: "https://github.com/sadmann7/shadcn-table",
    category: "next-shadcn",
    expect: "full_launch",
  },
  {
    url: "https://github.com/mickasmt/next-saas-stripe-starter",
    category: "next-saas",
    expect: "full_launch",
  },
  {
    url: "https://github.com/timlrx/pliny",
    category: "next-pliny",
    expect: "full_launch",
  },
  {
    url: "https://github.com/shuding/nextra",
    category: "nextra-monorepo",
    expect: "clone_setup",
  },
  {
    url: "https://github.com/cruip/open-react-template",
    category: "vite-react",
    expect: "full_launch",
  },
];

function loadRepoMatrixFromEnv(): RepoMatrixRow[] | null {
  const p = process.env.AUTO_TEST_REPO_JSON?.trim();
  if (!p) return null;
  if (!fs.existsSync(p)) {
    console.warn("[auto-test] AUTO_TEST_REPO_JSON not found:", p);
    return null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as unknown;
    const rows = Array.isArray(raw) ? raw : (raw as { repos?: unknown }).repos;
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const out: RepoMatrixRow[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (typeof row === "string") {
        out.push({ url: row, category: "imported", expect: "full_launch" });
        continue;
      }
      if (
        row &&
        typeof row === "object" &&
        typeof (row as { url?: unknown }).url === "string"
      ) {
        const u = row as {
          url: string;
          category?: unknown;
          expect?: unknown;
        };
        const exp = u.expect === "clone_setup" ? "clone_setup" : "full_launch";
        out.push({
          url: u.url,
          category:
            typeof u.category === "string" ? u.category : `imported-${i}`,
          expect: exp,
        });
      }
    }
    return out.length ? out : null;
  } catch (e) {
    console.warn("[auto-test] AUTO_TEST_REPO_JSON parse error:", e);
    return null;
  }
}

const LOADED_REPO_MATRIX = loadRepoMatrixFromEnv();
const ACTIVE_REPO_MATRIX = LOADED_REPO_MATRIX ?? REPO_MATRIX;
if (LOADED_REPO_MATRIX) {
  console.log(
    "[auto-test] Using AUTO_TEST_REPO_JSON:",
    LOADED_REPO_MATRIX.length,
    "repos",
  );
}

/** Optional: `AUTO_TEST_REPO_LIMIT=3` runs only the first N matrix rows (smoke). */
const REPO_LIMIT = (() => {
  const raw = process.env.AUTO_TEST_REPO_LIMIT?.trim();
  if (!raw) return null;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
})();

const URLS = (
  REPO_LIMIT ? ACTIVE_REPO_MATRIX.slice(0, REPO_LIMIT) : ACTIVE_REPO_MATRIX
).map((r) => r.url);

/** Treat like CloneFlow monorepo guidance: PASS after clone+detect+plan, no launch. */
function isKnownMonorepoSkipLaunchUrl(url: string): boolean {
  const r = parseGitHubUrl(url);
  if (!r) return false;
  const key = `${r.owner}/${r.repo}`.toLowerCase();
  return key === "calcom/cal.com" || key === "shuding/nextra";
}

/** Resolved from `apps/desktop` cwd (e.g. `pnpm run auto-test`). */
const E2E_REAL_ROOT = path.resolve(process.cwd(), "../../tests/e2e-real");
const CLONE_BASE = path.join(E2E_REAL_ROOT, "repos");
const RESULTS_PATH = path.join(E2E_REAL_ROOT, "auto-test-results.md");
const RESULTS_JSON_PATH = path.join(E2E_REAL_ROOT, "auto-test-results.json");
/** Install + turborepo first boot can exceed 3m; launch probe alone may be up to 180s. */
const REPO_TIMEOUT_MS = 360_000;
const POLL_MS = 750;
const BETWEEN_REPOS_MS = 5_000;

type RepoResult = {
  url: string;
  category?: string;
  expect?: "full_launch" | "clone_setup";
  status: "PASS" | "FAIL";
  phase:
    | "clone"
    | "setup"
    | "launch"
    | "clone_setup"
    | "skip_monorepo"
    | "unknown";
  detail?: string;
  error?: string;
  matrixGap?: string;
  /** Catalog folder used for setup/launch when known */
  projectPath?: string;
  /** Best-effort classification for failure aggregation (harness + runtime diagnostics). */
  taxonomyCode?: FailureTaxonomyCode;
  /** Structured diagnostics when launch failed after `process-service` attached them. */
  diagnostics?: RunDiagnostics | null;
  timingsMs: {
    clone: number;
    setup: number;
    launch: number;
    total: number;
  };
};

type ValidationSummaryJson = {
  generatedAt: string;
  repoTimeoutMs: number;
  repoLimit: number | null;
  matrixSize: number;
  overall: {
    pass: number;
    fail: number;
    total: number;
    passRatePct: number;
  };
  byCategory: Record<
    string,
    { pass: number; fail: number; passRatePct: number }
  >;
  /** Failures only; counts inferred taxonomy when `diagnostics` absent. */
  taxonomyCounts: Partial<Record<FailureTaxonomyCode, number>>;
  baselineComparison?: {
    baselinePath: string;
    baselineGeneratedAt?: string;
    overallPassRateDeltaPct: number;
    notes: string[];
  };
};

type ValidationReportFile = {
  summary: ValidationSummaryJson;
  repos: RepoResult[];
};

function inferTaxonomyFromFailure(
  phase: RepoResult["phase"],
  error: string | undefined,
  diagnostics?: RunDiagnostics | null,
): FailureTaxonomyCode | undefined {
  if (diagnostics?.taxonomyCode) return diagnostics.taxonomyCode;
  const e = error ?? "";
  const el = e.toLowerCase();
  if (
    /could not be detected|detection returned null|not contain a recognized app manifest/i.test(
      e,
    )
  ) {
    return "PROJECT_CLASSIFICATION_FAILURE";
  }
  if (
    phase === "clone" ||
    /clone failed|git (pull|clone)|destination_exists/i.test(el)
  ) {
    return "CLONE_FAILURE";
  }
  if (phase === "setup") {
    if (
      /dependency step failed|npm err|pnpm|yarn error|pip install|mvn|gradle/i.test(
        el,
      )
    ) {
      return "DEP_INSTALL_FAILURE";
    }
    if (/\.env|env variables|api key|missing required/i.test(el)) {
      return "ENV_SETUP_FAILURE";
    }
    if (/blocked|prerequisite|not ready|finish setup/i.test(el)) {
      return "PARTIAL_RUN_POSSIBLE_BUT_BLOCKED";
    }
    if (/timeout during|setup did not reach/i.test(el)) {
      return "UNKNOWN";
    }
  }
  if (phase === "launch") {
    if (
      /launch start failed|spawn|enoent|cannot find module|missing script/i.test(
        el,
      )
    ) {
      return "PROCESS_START_FAILURE";
    }
    if (/eaddrinuse|port.*in use|address already in use/i.test(el)) {
      return "PORT_DETECTION_FAILURE";
    }
    if (
      /instance ended|logs:|stopped|probe|timeout waiting for launch/i.test(el)
    ) {
      return "RUNTIME_READY_NOT_DETECTED";
    }
    return "LAUNCH_PROFILE_BAD_DEFAULT";
  }
  return "UNKNOWN";
}

function attachFailureDetails(
  partial: RepoResult,
  opts: {
    projectPath?: string | null;
    instanceId?: string | null;
  } = {},
): RepoResult {
  let diagnostics: RunDiagnostics | null | undefined;
  if (opts.instanceId) {
    const inst = processService.listAll().find((i) => i.id === opts.instanceId);
    diagnostics = inst?.diagnostics ?? null;
  }
  const taxonomyCode = inferTaxonomyFromFailure(
    partial.phase,
    partial.error ?? partial.detail,
    diagnostics,
  );
  return {
    ...partial,
    projectPath: opts.projectPath ?? partial.projectPath,
    diagnostics: diagnostics ?? partial.diagnostics,
    taxonomyCode: partial.status === "FAIL" ? taxonomyCode : undefined,
  };
}

function nowMs(): number {
  return performance.now();
}

function elapsedMs(start: number): number {
  return Math.round(performance.now() - start);
}

function slugFromUrl(url: string): string {
  return url
    .replace(/^https?:\/\//i, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function findExistingClonePath(slug: string): string | null {
  const candidates = [
    path.join(CLONE_BASE, slug),
    path.resolve(process.cwd(), "../../../tests/e2e-real/repos", slug),
    path.resolve(process.cwd(), "../../../../tests/e2e-real/repos", slug),
    path.resolve(process.cwd(), "../../tests/e2e-real/repos", slug),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Mirrors IPC `setup:runPrerequisiteInstall` (setup.ipc.ts): after a successful prereq install,
 * chain automated dependency steps until none remain, then refresh plan state.
 */
async function runPrerequisiteInstallLikeIpc(
  projectId: string,
  stepId: string,
): Promise<{ success: boolean; errorMessage?: string }> {
  const result = await runPrerequisiteInstall(projectId, stepId);
  if (!result?.success) {
    return {
      success: false,
      errorMessage: result?.errorMessage ?? "Prerequisite install failed",
    };
  }
  invalidateByKey(`setup:${projectId}`);
  invalidateByKey(`health:${projectId}`);
  let plan = await analyzeSetup(projectId);
  let guard = 0;
  let lastDepId: string | null = null;
  while (plan && guard++ < 20) {
    const dep = plan.steps.find(
      (s) =>
        s.kind === "dependency" &&
        s.status !== "pass" &&
        s.status !== "waiting",
    ) as DependencyStep | undefined;
    if (!dep) break;
    if (dep.id === lastDepId) break;
    lastDepId = dep.id;
    const depResult = await runAutomatedStep(projectId, dep.id);
    invalidateByKey(`setup:${projectId}`);
    invalidateByKey(`health:${projectId}`);
    if (!depResult.success) break;
    plan = await analyzeSetup(projectId);
  }
  const finalPlan = await analyzeSetup(projectId);
  if (finalPlan)
    persistSetupPlanResult(projectId, planHasFailingRequiredSteps(finalPlan));
  return { success: true };
}

/**
 * Same service chain as `clone:start` with `option: 'full_setup'` in clone.ipc.ts
 * (cloneRepo → detect → upsertProject → saveLaunchProfiles → recordProjectOpened).
 */
async function cloneStartFullSetup(
  url: string,
): Promise<{ projectId: string; destPath: string }> {
  const ref = parseGitHubUrl(url);
  if (!ref) throw new Error("Invalid GitHub URL");

  if (!fs.existsSync(CLONE_BASE)) fs.mkdirSync(CLONE_BASE, { recursive: true });
  const destination = resolveDestination(CLONE_BASE, ref.repo);
  if (!destination) throw new Error("Could not resolve clone destination");

  const slug = slugFromUrl(url);
  let clone: CloneResult;
  try {
    clone = await cloneRepo(
      { url, destination, shallow: true, branch: null },
      () => {},
    ).promise;
  } catch (err) {
    const message = toErrorMessage(err);
    if (message.includes("DESTINATION_EXISTS")) {
      clone = {
        success: false,
        destination: destination,
        durationSeconds: 0,
        sizeBytes: 0,
        error: "DESTINATION_EXISTS",
      };
    } else {
      throw err;
    }
  }

  const existingClonePath = findExistingClonePath(slug);
  const resolvedDestination = clone.success
    ? clone.destination
    : clone.error === "DESTINATION_EXISTS" && fs.existsSync(destination)
      ? destination
      : clone.error === "DESTINATION_EXISTS" && existingClonePath
        ? existingClonePath
        : null;
  if (!resolvedDestination)
    throw new Error(clone.error ?? clone.destination ?? "Clone failed");

  const resolvedDetect = await resolveBestDetectionTarget(resolvedDestination, {
    preferredSubdirectory: ref.subdirectory ?? null,
  });
  const projectPath = resolvedDetect?.projectPath ?? resolvedDestination;
  const resultDetect = resolvedDetect?.result ?? null;
  const projectHash = hashProject(projectPath);
  const usedNames = new Set(listProjects().map((p) => p.name));
  const folderName = nameFromPath(resolvedDestination);
  let name = folderName;
  if (usedNames.has(name)) {
    let n = 2;
    while (usedNames.has(`${name}-${n}`)) n++;
    name = `${name}-${n}`;
  }

  if (!resultDetect) {
    const sig: FileSignature = getFileSignature(projectPath);
    const hasAnyManifest =
      sig.hasPackageJson ||
      sig.hasPnpmLock ||
      sig.hasYarnLock ||
      sig.hasPackageLock ||
      sig.hasPyprojectToml ||
      sig.hasRequirementsTxt ||
      sig.hasPipfile ||
      sig.hasManagePy ||
      sig.hasPubspecYaml ||
      sig.hasSln ||
      sig.hasCsproj ||
      sig.hasPomXml ||
      sig.hasBuildGradle ||
      sig.hasBuildGradleKts ||
      sig.hasGradlew ||
      sig.hasGoMod ||
      sig.hasCargoToml ||
      sig.hasGemfile ||
      sig.hasComposerJson ||
      sig.hasArtisan ||
      sig.hasDockerCompose ||
      sig.hasRoutesRb;

    if (!hasAnyManifest) {
      const { id: projectIdStr } = upsertProject({
        name,
        path: projectPath,
        rootPath: resolvedDestination,
        projectHash,
        type: "docs_playbook",
        framework: null,
        language: null,
        configSource: "manual",
        detectedPort: null,
        detectedUrl: null,
        sizeBytes: null,
        githubUrl: normalizeGitHubUrl(url),
      });
      return { projectId: projectIdStr, destPath: resolvedDestination };
    }

    throw new Error("Project could not be detected after clone.");
  }

  const detectedPort =
    resultDetect.suggestedLaunchProfiles[0]?.expectedPorts[0] ?? null;
  const detectedUrl =
    resultDetect.suggestedLaunchProfiles[0]?.expectedUrls[0] ?? null;

  const { id: projectIdStr } = upsertProject({
    name,
    path: projectPath,
    rootPath: resolvedDestination,
    projectHash,
    type: resultDetect.type,
    framework: resultDetect.framework,
    language: resultDetect.language,
    configSource: "detected",
    detectedPort,
    detectedUrl,
    sizeBytes: null,
    githubUrl: normalizeGitHubUrl(url),
  });

  const baseProfiles: LaunchProfileInsert[] =
    resultDetect.suggestedLaunchProfiles.map((p) => ({
      projectId: projectIdStr,
      name: p.name,
      kind: p.kind,
      command: p.command,
      args: p.args,
      exePath: p.exePath,
      workingDirectory: p.workingDirectory ?? ".",
      env: p.env ?? {},
      expectedPorts: p.expectedPorts ?? [],
      expectedUrls: p.expectedUrls ?? [],
      isDefault: p.isDefault ?? false,
      source: "detected",
    }));
  const readme = await parseReadmeSetupSection(projectPath);
  const profiles = mergeReadmeLaunchProfileInserts(
    projectIdStr,
    baseProfiles,
    readme,
  );
  saveLaunchProfiles(projectIdStr, profiles);

  return { projectId: projectIdStr, destPath: resolvedDestination };
}

function matrixEntryForUrl(url: string) {
  return ACTIVE_REPO_MATRIX.find((m) => m.url === url);
}

async function waitForInstance(
  instanceId: string,
  repo: string,
  deadline: number,
): Promise<"running" | "failed"> {
  let lastLogKey = "";
  while (Date.now() < deadline) {
    const instance = processService.listAll().find((i) => i.id === instanceId);
    if (instance) {
      const logKey = `${instance.status}\0${instance.lastError ?? ""}`;
      if (logKey !== lastLogKey) {
        lastLogKey = logKey;
        console.log(
          "[auto-test launch]",
          repo,
          instance.status,
          instance.lastError ?? null,
        );
      }
    }
    if (instance?.status === "running") return "running";
    if (instance?.status === "failed" || instance?.status === "stopped") {
      return "failed";
    }
    await sleep(2000);
  }
  throw new Error("Timeout waiting for launch state");
}

/** Poll plan + persisted setup state until launch guard clears or timeout (mirrors post-setup UI readiness). */
async function pollSetupReady(
  projectId: string,
  deadline: number,
): Promise<SetupPlan | null> {
  while (Date.now() < deadline) {
    getSetupState(projectId);
    const plan = await analyzeSetup(projectId);
    if (plan) {
      persistSetupPlanResult(projectId, planHasFailingRequiredSteps(plan));
      if (getLaunchBlockedReason(plan) === null) return plan;
    }
    await sleep(POLL_MS);
  }
  return analyzeSetup(projectId);
}

/**
 * Full setup after clone — same sequence as CloneFlowView (prereq → deps → env handling).
 * Env / .env gaps are non-blocking in `getLaunchBlockedReason` (shared); only prereqs + deps block.
 */
async function runFullSetupLikeRenderer(
  url: string,
  projectId: string,
  deadline: number,
): Promise<{
  skipLaunch?: boolean;
  reason?: string;
  error?: string;
}> {
  let plan = await analyzeSetup(projectId);
  if (!plan) return { error: "Setup plan was null" };
  persistSetupPlanResult(projectId, planHasFailingRequiredSteps(plan));

  if (isKnownMonorepoSkipLaunchUrl(url)) {
    return {
      skipLaunch: true,
      reason: `known monorepo URL — skip launch (${plan.classification?.type ?? "unknown"} classification)`,
    };
  }

  const autoPrereqs = plan.steps.filter(
    (s): s is PrerequisiteStep =>
      s.kind === "prerequisite" &&
      s.status !== "pass" &&
      Boolean(s.installCommand),
  );

  for (const pre of autoPrereqs) {
    if (Date.now() > deadline) return { error: "Timeout during prerequisites" };
    const r = await runPrerequisiteInstallLikeIpc(projectId, pre.id);
    if (!r.success)
      return { error: r.errorMessage ?? `Prerequisite failed: ${pre.id}` };
  }

  plan = (await analyzeSetup(projectId)) ?? plan;
  const depSteps = plan.steps.filter(
    (s): s is DependencyStep => s.kind === "dependency",
  );
  for (const dep of depSteps) {
    if (
      dep.status === "pass" ||
      dep.status === "waiting" ||
      dep.status === "warning"
    )
      continue;
    if (Date.now() > deadline)
      return { error: "Timeout during dependency install" };
    const res = await runAutomatedStep(projectId, dep.id);
    if (!res.success)
      return { error: res.errorMessage ?? `Dependency step failed: ${dep.id}` };
    invalidateByKey(`setup:${projectId}`);
    invalidateByKey(`health:${projectId}`);
  }

  plan = (await analyzeSetup(projectId)) ?? plan;
  const proj = getProject(projectId);
  if (proj?.path) {
    applySmokeTestEnvOverrides(proj.path, proj.detectedPort ?? 3000);
    invalidateByKey(`setup:${projectId}`);
    invalidateByKey(`health:${projectId}`);
    plan = (await analyzeSetup(projectId)) ?? plan;
  }

  const envStep = plan.steps.find((s): s is EnvConfigStep => s.kind === "env");
  const hasManualEnvVars =
    envStep &&
    envStep.sourceFile !== "source scan" &&
    envStep.variables.some((v) => v.status === "missing" && !v.canAutoGenerate);

  if (hasManualEnvVars) {
    return {
      error:
        "Missing required .env values after smoke-test fill (app may require real API keys or stricter validation).",
    };
  }

  const readyPlan = await pollSetupReady(projectId, deadline);
  if (!readyPlan || getLaunchBlockedReason(readyPlan) !== null) {
    return {
      error:
        getLaunchBlockedReason(readyPlan ?? plan) ??
        "Setup did not reach a launch-ready state before timeout",
    };
  }

  return {};
}

async function runRepo(url: string): Promise<RepoResult> {
  const meta = matrixEntryForUrl(url);
  const totalStart = nowMs();
  let cloneMs = 0;
  let setupMs = 0;
  let launchMs = 0;
  let instanceId: string | null = null;
  let projectId: string | null = null;
  const deadline = Date.now() + REPO_TIMEOUT_MS;

  try {
    const cloneStart = nowMs();
    const cloneOut = await cloneStartFullSetup(url);
    projectId = cloneOut.projectId;
    cloneMs = elapsedMs(cloneStart);

    const project = getProject(projectId);
    if (project?.path) {
      const envPath = path.join(project.path, ".env");
      try {
        fs.unlinkSync(envPath);
      } catch {
        /* ignore */
      }
    }

    if (meta?.expect === "clone_setup") {
      const setupStart = nowMs();
      const plan = await analyzeSetup(projectId);
      setupMs = elapsedMs(setupStart);
      if (!plan) {
        throw new Error("Setup plan was null after clone");
      }
      persistSetupPlanResult(projectId, planHasFailingRequiredSteps(plan));
      return {
        url,
        category: meta.category,
        expect: meta.expect,
        status: "PASS",
        phase: "clone_setup",
        detail: `clone_setup expectation satisfied (${plan.classification?.type ?? "unknown"} classification)`,
        projectPath: project?.path,
        timingsMs: {
          clone: cloneMs,
          setup: setupMs,
          launch: 0,
          total: elapsedMs(totalStart),
        },
      };
    }

    const setupStart = nowMs();
    const setupOutcome = await runFullSetupLikeRenderer(
      url,
      projectId,
      deadline,
    );
    setupMs = elapsedMs(setupStart);

    if (setupOutcome.error) {
      throw new Error(setupOutcome.error);
    }

    if (setupOutcome.skipLaunch) {
      const matrixGap =
        meta?.expect === "full_launch"
          ? "Expected full_launch but stopped at clone/setup only"
          : undefined;
      return {
        url,
        category: meta?.category,
        expect: meta?.expect,
        status: matrixGap ? "FAIL" : "PASS",
        phase: "skip_monorepo",
        detail: setupOutcome.reason,
        matrixGap,
        projectPath: project?.path,
        timingsMs: {
          clone: cloneMs,
          setup: setupMs,
          launch: 0,
          total: elapsedMs(totalStart),
        },
      };
    }

    const profile =
      listLaunchProfiles(projectId).find((p) => p.isDefault) ??
      listLaunchProfiles(projectId)[0];
    if (!profile) throw new Error("No launch profile found");

    const launchStart = nowMs();
    const startResult = await processService.start(projectId, profile.id, {});
    if (
      !startResult ||
      "error" in startResult ||
      "portConflict" in startResult ||
      !("instanceId" in startResult)
    ) {
      throw new Error(`Launch start failed: ${JSON.stringify(startResult)}`);
    }
    instanceId = startResult.instanceId;

    const state = await waitForInstance(instanceId, url, deadline);
    launchMs = elapsedMs(launchStart);
    if (state !== "running") {
      const tail = await logService.getTail(instanceId, 120);
      const diagnostic = (tail ?? "").slice(-500).trim();
      throw new Error(
        diagnostic
          ? `Instance ended as ${state}. Logs: ${diagnostic}`
          : `Instance ended as ${state}`,
      );
    }

    return {
      url,
      category: meta?.category,
      expect: meta?.expect,
      status: "PASS",
      phase: "unknown",
      projectPath: getProject(projectId)?.path,
      timingsMs: {
        clone: cloneMs,
        setup: setupMs,
        launch: launchMs,
        total: elapsedMs(totalStart),
      },
    };
  } catch (err) {
    const phase: RepoResult["phase"] =
      cloneMs === 0
        ? "clone"
        : setupMs === 0
          ? "setup"
          : launchMs === 0
            ? "launch"
            : "unknown";
    const projPath = projectId ? getProject(projectId)?.path : undefined;
    return attachFailureDetails(
      {
        url,
        category: meta?.category,
        expect: meta?.expect,
        status: "FAIL",
        phase,
        error: toErrorMessage(err),
        projectPath: projPath,
        timingsMs: {
          clone: cloneMs,
          setup: setupMs,
          launch: launchMs,
          total: elapsedMs(totalStart),
        },
      },
      { projectPath: projPath, instanceId },
    );
  } finally {
    if (instanceId) {
      try {
        await processService.stop(instanceId);
      } catch {
        /* no-op */
      }
    }
  }
}

function buildValidationSummary(results: RepoResult[]): ValidationSummaryJson {
  const pass = results.filter((r) => r.status === "PASS").length;
  const fail = results.filter((r) => r.status === "FAIL").length;
  const total = results.length;
  const passRatePct = total ? Math.round((100 * pass) / total) : 0;

  const byCategory: Record<
    string,
    { pass: number; fail: number; passRatePct: number }
  > = {};
  for (const r of results) {
    const cat = r.category ?? "uncategorized";
    if (!byCategory[cat])
      byCategory[cat] = { pass: 0, fail: 0, passRatePct: 0 };
    if (r.status === "PASS") byCategory[cat].pass += 1;
    else byCategory[cat].fail += 1;
  }
  for (const k of Object.keys(byCategory)) {
    const b = byCategory[k]!;
    const t = b.pass + b.fail;
    b.passRatePct = t ? Math.round((100 * b.pass) / t) : 0;
  }

  const taxonomyCounts: Partial<Record<FailureTaxonomyCode, number>> = {};
  for (const r of results) {
    if (r.status !== "FAIL") continue;
    const code = r.taxonomyCode ?? "UNKNOWN";
    taxonomyCounts[code] = (taxonomyCounts[code] ?? 0) + 1;
  }

  const summary: ValidationSummaryJson = {
    generatedAt: new Date().toISOString(),
    repoTimeoutMs: REPO_TIMEOUT_MS,
    repoLimit: REPO_LIMIT,
    matrixSize: ACTIVE_REPO_MATRIX.length,
    overall: { pass, fail, total, passRatePct },
    byCategory,
    taxonomyCounts,
  };

  const baselinePath = process.env.AUTO_TEST_BASELINE_JSON?.trim();
  if (baselinePath && fs.existsSync(baselinePath)) {
    try {
      const raw = fs.readFileSync(baselinePath, "utf8");
      const prev = JSON.parse(raw) as ValidationReportFile;
      const bSum = prev.summary;
      const delta = passRatePct - (bSum.overall.passRatePct ?? 0);
      const notes: string[] = [];
      if (prev.repos?.length !== results.length) {
        notes.push(
          `Baseline run had ${prev.repos?.length ?? 0} repos; this run has ${results.length} (compare with caution).`,
        );
      }
      for (const cat of new Set([
        ...Object.keys(byCategory),
        ...Object.keys(bSum.byCategory ?? {}),
      ])) {
        const nowC = byCategory[cat]?.passRatePct ?? null;
        const wasC = bSum.byCategory?.[cat]?.passRatePct ?? null;
        if (nowC != null && wasC != null && nowC !== wasC) {
          notes.push(`Category **${cat}**: ${wasC}% → ${nowC}% pass rate.`);
        }
      }
      summary.baselineComparison = {
        baselinePath,
        baselineGeneratedAt: bSum.generatedAt,
        overallPassRateDeltaPct: delta,
        notes,
      };
    } catch {
      /* ignore malformed baseline */
    }
  }

  return summary;
}

function writeResults(results: RepoResult[]): void {
  const summary = buildValidationSummary(results);
  const pass = summary.overall.pass;
  const fail = summary.overall.fail;
  let md = "# RunMyRepo auto-test (real main-process)\n\n";
  md +=
    "This report exercises the same main-process paths as the desktop app (clone, setup, launch). **A FAIL row usually means the upstream repository or your environment needs something RunMyRepo cannot guess** (secrets, database, private GitHub, slow first compile), not that the RunMyRepo app is broken.\n\n";
  md += `Date: ${summary.generatedAt}\n`;
  md += `Timeout per repo: ${REPO_TIMEOUT_MS / 1000}s\n`;
  if (REPO_LIMIT != null) {
    md += `**Smoke mode:** ${URLS.length} of ${ACTIVE_REPO_MATRIX.length} matrix rows (\`AUTO_TEST_REPO_LIMIT=${REPO_LIMIT}\`).\n`;
  }
  md += "\n## Summary\n\n";
  md += `- PASS: **${pass}** | FAIL: ${fail} | Total: ${results.length} | Pass rate: **${summary.overall.passRatePct}%**\n\n`;

  if (summary.baselineComparison) {
    const bc = summary.baselineComparison;
    md += "## Before vs after (baseline)\n\n";
    md += `Baseline file: \`${bc.baselinePath}\` (generated ${bc.baselineGeneratedAt ?? "?"})\n\n`;
    md += `- **Overall pass-rate delta:** ${bc.overallPassRateDeltaPct >= 0 ? "+" : ""}${bc.overallPassRateDeltaPct}% vs baseline\n`;
    if (bc.notes.length) {
      md += "\nDetails:\n\n";
      for (const n of bc.notes) md += `- ${n}\n`;
    }
    md +=
      "\n> To capture a baseline: run the harness, then copy `auto-test-results.json` to a stable path and set `AUTO_TEST_BASELINE_JSON` to that path for the next run.\n\n";
  }

  md += "## Success rate by category\n\n";
  md +=
    "| Category | PASS | FAIL | Pass rate |\n|----------|------|------|-----------|\n";
  const cats = Object.keys(summary.byCategory).sort();
  for (const c of cats) {
    const b = summary.byCategory[c]!;
    md += `| ${c} | ${b.pass} | ${b.fail} | ${b.passRatePct}% |\n`;
  }
  md += "\n## Failure taxonomy counts (this run)\n\n";
  md += "| Taxonomy code | Count |\n|---------------|-------|\n";
  const taxKeys = Object.keys(
    summary.taxonomyCounts,
  ).sort() as FailureTaxonomyCode[];
  if (taxKeys.length === 0) md += "| *(no failures)* | 0 |\n";
  else {
    for (const k of taxKeys) {
      md += `| ${k} | ${summary.taxonomyCounts[k] ?? 0} |\n`;
    }
  }

  const examplesPass = results.filter((r) => r.status === "PASS");
  const examplesFail = results.filter((r) => r.status === "FAIL");
  md += "\n## Examples — passes\n\n";
  for (const r of examplesPass.slice(0, 15)) {
    md += `- **${r.category ?? "?"}** [${r.url}](${r.url}) — path: \`${r.projectPath ?? "?"}\`\n`;
  }
  md += "\n## Examples — failures\n\n";
  for (const r of examplesFail.slice(0, 15)) {
    const msg = (r.error ?? r.detail ?? "").replace(/\n/g, " ").slice(0, 280);
    md += `- **${r.category ?? "?"}** | \`${r.taxonomyCode ?? "?"}\` | [${r.url}](${r.url})\n`;
    md += `  - ${msg || "(no message)"}\n`;
    if (r.diagnostics?.nextAction) {
      md += `  - Next action: ${r.diagnostics.nextAction}\n`;
    }
  }

  md += "## Validation matrix (expectation vs outcome)\n\n";
  md +=
    "| Repo | Category | Expected | Actual | Gap |\n|------|----------|----------|--------|-----|\n";
  for (const r of results) {
    const exp = r.expect ?? "full_launch";
    const actual =
      r.status === "FAIL"
        ? "FAIL"
        : r.phase === "skip_monorepo" || r.phase === "clone_setup"
          ? "clone_setup"
          : "full_launch";
    let gap = "-";
    if (r.matrixGap) gap = r.matrixGap;
    else if (exp === "clone_setup" && actual === "full_launch")
      gap = "Ran launch though clone_setup only required (ok)";
    else if (exp === "full_launch" && actual === "clone_setup")
      gap = "MISS: expected launch";
    md += `| ${r.url} | ${r.category ?? "-"} | ${exp} | ${actual} | ${gap.replace(/\|/g, "\\|")} |\n`;
  }
  md += "\n## Results\n\n";
  md +=
    "| # | Repo | Status | Phase | Clone | Setup | Launch | Total | Notes / Error |\n";
  md +=
    "|---|------|--------|-------|-------|-------|--------|-------|---------------|\n";
  results.forEach((r, i) => {
    const icon = r.status === "PASS" ? "PASS" : "FAIL";
    const notes = (r.matrixGap ?? r.detail ?? r.error ?? "-")
      .replace(/\|/g, "\\|")
      .replace(/\n/g, " ")
      .slice(0, 200);
    md += `| ${i + 1} | ${r.url} | ${icon} | ${r.phase} | ${r.timingsMs.clone}ms | ${r.timingsMs.setup}ms | ${r.timingsMs.launch}ms | ${r.timingsMs.total}ms | ${notes} |\n`;
  });

  const failures = results.filter((r) => r.status === "FAIL");
  if (failures.length > 0) {
    md += "\n## What failed and what to do manually\n\n";
    md +=
      "Each block explains the **likely cause**, **manual steps**, and clarifies that this is normally **project or machine setup**, not a RunMyRepo defect.\n\n";
    for (const r of failures) {
      md += buildAutoTestFailurePlaybook({
        url: r.url,
        phase: r.phase,
        error: r.error ?? r.detail ?? "(no message)",
      });
    }
  }

  const dir = path.dirname(RESULTS_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(RESULTS_PATH, md, "utf8");
  const report: ValidationReportFile = { summary, repos: results };
  fs.writeFileSync(
    RESULTS_JSON_PATH,
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  console.log(`[auto-test] Wrote ${RESULTS_PATH}`);
  console.log(`[auto-test] Wrote ${RESULTS_JSON_PATH}`);
}

function withRepoTimeout(url: string): Promise<RepoResult> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void (async () => {
        for (const inst of processService.listAll()) {
          try {
            await processService.stop(inst.id);
          } catch {
            /* no-op */
          }
        }
        resolve(
          attachFailureDetails(
            {
              url,
              category: matrixEntryForUrl(url)?.category,
              expect: matrixEntryForUrl(url)?.expect,
              status: "FAIL",
              phase: "unknown",
              error: `Per-repo timeout (${REPO_TIMEOUT_MS}ms)`,
              timingsMs: {
                clone: 0,
                setup: 0,
                launch: 0,
                total: REPO_TIMEOUT_MS,
              },
            },
            {},
          ),
        );
      })();
    }, REPO_TIMEOUT_MS);

    void runRepo(url).then((r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    });
  });
}

export async function runAutoTestReal(): Promise<void> {
  await app.whenReady();
  getDb();
  const results: RepoResult[] = [];
  for (const url of URLS) {
    invalidateVersionCache();
    results.push(await withRepoTimeout(url));
    await sleep(BETWEEN_REPOS_MS);
  }
  writeResults(results);
  closeDb();
}
