import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import { performance } from "node:perf_hooks";
import { nameFromPath } from "@devlauncher/shared/utils/paths";
import { parseGitHubUrl } from "@devlauncher/shared/utils/github-url";
import { resolveBestDetectionTarget } from "./services/detector-service.js";
import { cloneRepo, type CloneResult } from "./services/git-clone-service.js";
import { hashProject } from "./infra/hash-project.js";
import { closeDb, getDb } from "./infra/db.js";
import {
  listLaunchProfiles,
  listProjects,
  normalizeGitHubUrl,
  saveLaunchProfiles,
  upsertProject,
  type LaunchProfileInsert,
} from "./services/inventory-service.js";
import {
  analyzeSetup,
  invalidateVersionCache,
  planHasFailingRequiredSteps,
  parseReadmeSetupSection,
} from "./services/setup-analysis-service.js";
import { mergeReadmeLaunchProfileInserts } from "./services/readme-launch-merge.js";
import { persistSetupPlanResult } from "./services/setup-state-service.js";
import {
  runAutomatedStep,
  runPrerequisiteInstall,
} from "./services/setup-run-service.js";
import { processService } from "./services/process-service.js";
import { logService } from "./services/log-service.js";

type RepoResult = {
  url: string;
  status: "PASS" | "FAIL";
  phase: "clone" | "setup" | "launch" | "unknown";
  error?: string;
  timingsMs: {
    clone: number;
    setupPlan: number;
    setupRun: number;
    launch: number;
    total: number;
  };
};

const REPO_URLS = [
  "https://github.com/ibelick/motion-primitives",
  "https://github.com/cruip/open-react-template",
  "https://github.com/jpedroschmitz/typescript-nextjs-starter",
  "https://github.com/remix-run/remix-jokes",
  "https://github.com/shadcn-ui/taxonomy",
  "https://github.com/pheralb/svgl",
  "https://github.com/kamranahmedse/developer-roadmap",
  "https://github.com/theodorusclarence/ts-nextjs-tailwind-starter",
  "https://github.com/Lissy93/web-check",
  "https://github.com/timlrx/tailwind-nextjs-starter-blog",
] as const;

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

const CLONE_BASE = path.resolve(process.cwd(), "../../../tests/e2e-real/repos");
const RESULTS_PATH = path.resolve(
  process.cwd(),
  "../../../tests/e2e-real/results.md",
);
const LAUNCH_TIMEOUT_MS = 180_000;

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

async function cloneAndRegister(
  url: string,
): Promise<{ projectId: string; projectPath: string }> {
  if (!fs.existsSync(CLONE_BASE)) fs.mkdirSync(CLONE_BASE, { recursive: true });
  const slug = slugFromUrl(url);
  const destination = path.join(CLONE_BASE, slug);
  const ref = parseGitHubUrl(url);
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
        destination,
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
    : clone.error === "DESTINATION_EXISTS" && existingClonePath
      ? existingClonePath
      : null;
  if (!resolvedDestination)
    throw new Error(clone.error ?? clone.destination ?? "Clone failed");

  const resolvedDetect = await resolveBestDetectionTarget(resolvedDestination, {
    preferredSubdirectory: ref?.subdirectory ?? null,
  });
  const projectPath = resolvedDetect?.projectPath ?? resolvedDestination;
  const resultDetect = resolvedDetect?.result ?? null;
  if (!resultDetect) throw new Error("Detection returned null after clone");

  const usedNames = new Set(listProjects().map((p) => p.name));
  const folderName = nameFromPath(resolvedDestination);
  let name = folderName;
  if (usedNames.has(name)) {
    let n = 2;
    while (usedNames.has(`${name}-${n}`)) n++;
    name = `${name}-${n}`;
  }

  const { id: projectId } = upsertProject({
    name,
    path: projectPath,
    rootPath: resolvedDestination,
    projectHash: hashProject(projectPath),
    type: resultDetect.type,
    framework: resultDetect.framework,
    language: resultDetect.language,
    configSource: "detected",
    detectedPort:
      resultDetect.suggestedLaunchProfiles[0]?.expectedPorts[0] ?? null,
    detectedUrl:
      resultDetect.suggestedLaunchProfiles[0]?.expectedUrls[0] ?? null,
    sizeBytes: null,
    githubUrl: normalizeGitHubUrl(url),
  });

  const baseProfiles: LaunchProfileInsert[] =
    resultDetect.suggestedLaunchProfiles.map((p) => ({
      projectId,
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
    projectId,
    baseProfiles,
    readme,
  );
  saveLaunchProfiles(projectId, profiles);
  return { projectId, projectPath: projectPath };
}

async function waitForInstance(
  instanceId: string,
  repo: string,
): Promise<"running" | "failed"> {
  const started = Date.now();
  while (Date.now() - started < LAUNCH_TIMEOUT_MS) {
    const instance = processService.listAll().find((i) => i.id === instanceId);
    if (instance) {
      console.log(
        "[LAUNCH POLL]",
        repo,
        instance.status,
        instance.lastError ?? null,
        instance.detectedPorts ?? [],
      );
    }
    if (instance?.status === "running") return "running";
    if (instance?.status === "failed") return "failed";
    await sleep(5000);
  }
  throw new Error(`Timeout waiting for launch state (${LAUNCH_TIMEOUT_MS}ms)`);
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function median(values: number[]): number {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  const a = sorted[mid - 1];
  const b = sorted[mid];
  return a != null && b != null ? Math.round((a + b) / 2) : 0;
}

function writeResults(results: RepoResult[]): void {
  const pass = results.filter((r) => r.status === "PASS").length;
  const fail = results.filter((r) => r.status === "FAIL").length;
  let md = "# RunMyRepo E2E Real Electron Results\n";
  md += `Date: ${new Date().toISOString()}\n`;
  md += "Harness: Real clone/setup/launch main-process services\n\n";
  md += "## Summary\n";
  md += `- **PASS: ${pass}** | FAIL: ${fail} | Total: ${results.length}\n\n`;
  md += "## Results\n\n";
  md +=
    "| # | Repo | Status | Failed phase | Clone | Setup plan | Setup run | Launch | Total | Error |\n";
  md +=
    "|---|------|--------|--------------|-------|------------|-----------|--------|-------|-------|\n";
  results.forEach((r, i) => {
    const icon = r.status === "PASS" ? "✅" : "❌";
    const error = (r.error ?? "-").replace(/\|/g, "\\|").slice(0, 120);
    md += `| ${i + 1} | ${r.url} | ${icon} ${r.status} | ${r.phase} | ${r.timingsMs.clone}ms | ${r.timingsMs.setupPlan}ms | ${r.timingsMs.setupRun}ms | ${r.timingsMs.launch}ms | ${r.timingsMs.total}ms | ${error} |\n`;
  });

  md += "\n## Phase Timing (median)\n\n";
  md += "| Phase | Median |\n";
  md += "|-------|--------|\n";
  md += `| Clone | ${median(results.map((r) => r.timingsMs.clone))}ms |\n`;
  md += `| Setup plan | ${median(results.map((r) => r.timingsMs.setupPlan))}ms |\n`;
  md += `| Setup run | ${median(results.map((r) => r.timingsMs.setupRun))}ms |\n`;
  md += `| Launch | ${median(results.map((r) => r.timingsMs.launch))}ms |\n`;
  md += `| Total | ${median(results.map((r) => r.timingsMs.total))}ms |\n`;

  if (!fs.existsSync(path.dirname(RESULTS_PATH))) {
    fs.mkdirSync(path.dirname(RESULTS_PATH), { recursive: true });
  }
  fs.writeFileSync(RESULTS_PATH, md, "utf8");
}

async function runRepo(url: string): Promise<RepoResult> {
  const totalStart = nowMs();
  let cloneMs = 0;
  let setupPlanMs = 0;
  let setupRunMs = 0;
  let launchMs = 0;
  let instanceId: string | null = null;

  try {
    const cloneStart = nowMs();
    const { projectId, projectPath } = await cloneAndRegister(url);
    cloneMs = elapsedMs(cloneStart);

    const envPath = path.join(projectPath, ".env");
    try {
      fs.unlinkSync(envPath);
    } catch {
      // ignore when missing
    }

    const setupPlanStart = nowMs();
    const plan = await analyzeSetup(projectId);
    if (!plan) throw new Error("Setup plan was null");
    persistSetupPlanResult(projectId, planHasFailingRequiredSteps(plan));
    setupPlanMs = elapsedMs(setupPlanStart);

    const setupRunStart = nowMs();
    for (const step of plan.steps) {
      if (step.kind === "dependency" && step.actionType === "auto") {
        const res = await runAutomatedStep(projectId, step.id);
        if (!res.success)
          throw new Error(
            res.errorMessage ?? `Setup dependency failed: ${step.id}`,
          );
      } else if (step.kind === "prerequisite" && step.installCommand) {
        const res = await runPrerequisiteInstall(projectId, step.id);
        if (!res.success)
          throw new Error(
            res.errorMessage ?? `Setup prerequisite failed: ${step.id}`,
          );
      }
    }
    setupRunMs = elapsedMs(setupRunStart);
    const envPathAfterSetup = path.join(projectPath, ".env");
    if (fs.existsSync(envPathAfterSetup)) {
      const envPreview = fs
        .readFileSync(envPathAfterSetup, "utf8")
        .slice(0, 2000);
      console.log(`[e2e] ${url} .env after setup:\n${envPreview}`);
    } else {
      console.log(`[e2e] ${url} .env after setup: <missing>`);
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
    setTimeout(async () => {
      try {
        const res = await fetch("http://127.0.0.1:3000");
        console.log("[MANUAL PROBE]", res.status);
      } catch (e) {
        console.log("[MANUAL PROBE] failed", (e as Error).message);
      }
    }, 30000);

    const state = await waitForInstance(instanceId, url);
    launchMs = elapsedMs(launchStart);
    if (state !== "running") {
      const tail = await logService.getTail(instanceId, 120);
      console.log("[LAUNCH LOGS]", tail?.slice(0, 500) ?? "");
      const diagnostic = tail.slice(-500).trim();
      throw new Error(
        diagnostic
          ? `Instance ended as ${state}. Logs: ${diagnostic}`
          : `Instance ended as ${state}`,
      );
    }

    return {
      url,
      status: "PASS",
      phase: "unknown",
      timingsMs: {
        clone: cloneMs,
        setupPlan: setupPlanMs,
        setupRun: setupRunMs,
        launch: launchMs,
        total: elapsedMs(totalStart),
      },
    };
  } catch (err) {
    if (instanceId && (launchMs === 0 || launchMs > 0)) {
      const tail = await logService.getTail(instanceId, 50);
      console.log("[LAUNCH LOGS]", tail?.slice(0, 500) ?? "");
    }
    const phase: RepoResult["phase"] =
      cloneMs === 0
        ? "clone"
        : setupRunMs === 0
          ? "setup"
          : launchMs === 0
            ? "launch"
            : "unknown";
    return {
      url,
      status: "FAIL",
      phase,
      error: toErrorMessage(err),
      timingsMs: {
        clone: cloneMs,
        setupPlan: setupPlanMs,
        setupRun: setupRunMs,
        launch: launchMs,
        total: elapsedMs(totalStart),
      },
    };
  } finally {
    if (instanceId) {
      try {
        await processService.stop(instanceId);
      } catch {
        // no-op
      }
    }
  }
}

export async function runE2EReal(): Promise<void> {
  await app.whenReady();
  getDb();
  const results: RepoResult[] = [];
  for (const url of REPO_URLS) {
    invalidateVersionCache();
    results.push(await runRepo(url));
  }
  writeResults(results);
  closeDb();
}
