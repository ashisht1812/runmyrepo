import fs from "node:fs";
import path from "node:path";
import process from "node:process";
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
const workerResultPrefix = "__RUNMYREPO_VALIDATION_RESULT__=";
const prelaunchTimeoutMs = 180_000;
/** Wall-clock budget for prerequisite + dependency install steps (each step can take up to setup-run hard timeout). */
const installTimeoutMs = 1_800_000;
/** Large Next.js stores (e.g. commerce) can exceed 120s before the dev server reports running. */
const launchTimeoutMs = 240_000;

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
  fs.rmSync(target, { recursive: true, force: true });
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

function emitAndExit(result: WorkerRepoResult, exitCode: number): void {
  console.log(`${workerResultPrefix}${JSON.stringify(result)}`);
  app.exit(exitCode);
}

async function main(): Promise<void> {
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
    result.notes.push(
      `Prereqs: ${prerequisiteSteps.map((step) => `${step.id}:${step.status}`).join(", ") || "-"}`,
    );
    result.notes.push(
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
      };
      result.status = "PASS";
      result.stage = "complete";
    } else if (classification.type !== "app") {
      result.launch = {
        attempted: false,
        ok: false,
        skippedReason: `classification=${classification.type}`,
        stage: "skip",
        selectedProfile: null,
        selectedProfileSource: null,
        fallbackUsed: false,
        port: null,
        httpStatus: null,
        firstResponseMs: null,
        error: null,
      };
      result.status = result.classification.match ? "PASS" : "FAIL";
      result.stage = "complete";
    } else {
      result.launch.attempted = true;
      const installDeadline = Date.now() + installTimeoutMs;
      const installStart = performance.now();
      const project = inventoryService.getProject(projectId);
      if (project?.path) {
        setupEnvService.applySmokeTestEnvOverrides(
          project.path,
          repo.expectedPort ?? project.detectedPort ?? 3000,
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
          (step.installCommand ||
            step.id === "prereq_pnpm" ||
            step.id === "prereq_yarn")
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
          step.status !== "warning" &&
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
      const selectedProfile =
        profilesAfterSetup.find((profile) => profile.isDefault) ??
        profilesAfterSetup[0] ??
        null;
      if (!selectedProfile) {
        result.launch.stage = "launch";
        throw new Error("No launch profile found");
      }

      result.launch.selectedProfile =
        `${selectedProfile.command ?? ""} ${(selectedProfile.args ?? []).join(" ")}`.trim();
      result.launch.selectedProfileSource = selectedProfile.source ?? null;
      result.launch.fallbackUsed = selectedProfile.source === "readme";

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
        if (runningInstance?.status === "running") break;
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
      if (!runningInstance || runningInstance.status !== "running") {
        result.launch.stage = "launch";
        throw new Error("Launch did not reach running state before timeout");
      }

      const readyPort =
        runningInstance.detectedPorts[0] ??
        selectedProfile.expectedPorts?.[0] ??
        repo.expectedPort ??
        null;
      const readyUrl =
        runningInstance.readyUrls[0] ??
        (readyPort != null ? `http://127.0.0.1:${readyPort}` : null);
      result.launch.port = readyPort;

      if (!readyUrl) {
        result.launch.stage = "probe";
        throw new Error("No ready URL or detected port available for probe");
      }

      while (Date.now() <= launchDeadline) {
        try {
          const status = await fetchUrlStatus(readyUrl);
          result.launch.ok = true;
          result.launch.stage = "probe";
          result.launch.httpStatus = status;
          result.launch.firstResponseMs = elapsedMs(launchStart);
          break;
        } catch {
          await sleep(1_000);
        }
      }
      result.timingsMs.launchProbe = elapsedMs(launchStart);

      if (!result.launch.ok) {
        result.launch.stage = "probe";
        throw new Error(`No HTTP response from ${readyUrl} before timeout`);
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
        await processServiceModule.processService.stop(instanceId);
      } catch {
        /* ignore */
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
