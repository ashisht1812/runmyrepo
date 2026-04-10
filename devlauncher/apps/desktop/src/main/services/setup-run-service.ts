/**
 * Run a single automated setup step (npm install, pip install, etc.) with progress.
 * Also supports installing package manager prerequisites (Yarn, pnpm) via corepack or npm.
 */

import { spawn, execSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { getProject } from "./inventory-service.js";
import { getMainWindow } from "../window.js";
import { logger } from "../infra/logger.js";
import {
  explainDotnetRestoreFailure,
  type DependencyStep,
  type PrerequisiteStep,
  type SetupPlan,
} from "@devlauncher/shared";
import { rootOrWorkspaceNodeModulesPresent } from "@devlauncher/shared/node-modules-presence";
import { analyzeSetup, buildPmToolPathEnv } from "./setup-analysis-service.js";
import { invalidateByKey } from "./cache-service.js";
import {
  addCompletedStep,
  setInstallInProgress,
} from "./setup-state-service.js";
import { ensureEnvFile } from "./setup-env-service.js";
import { appendLog, clearLog } from "./log-service.js";
import { getRealNodeBinDir } from "./node-bin.js";

/** Active dependency step processes so they can be cancelled. Key: `${projectId}:${stepId}` */
const activeStepProcesses = new Map<
  string,
  { child: ReturnType<typeof spawn> }
>();
const INSTALL_IDLE_TIMEOUT_MS = 2 * 60 * 1000;
const INSTALL_HARD_TIMEOUT_MS = 15 * 60 * 1000;
/** Node monorepos: Yarn/pnpm "link" can emit nothing for many minutes while disk churns. */
const INSTALL_IDLE_TIMEOUT_NODE_MS = 15 * 60 * 1000;
const INSTALL_HARD_TIMEOUT_NODE_MS = 90 * 60 * 1000;

interface PreLaunchStep {
  id: string;
  title: string;
  command: string;
  required: boolean;
}

function prependNodeBinToPath(basePath?: string): string {
  const nodeBinDir = getRealNodeBinDir();
  if (!nodeBinDir) return basePath ?? process.env.PATH ?? "";
  const current = basePath ?? process.env.PATH ?? "";
  const parts = current.split(path.delimiter).filter(Boolean);
  const hasNodeBin = parts.some(
    (p) => p.toLowerCase() === nodeBinDir.toLowerCase(),
  );
  return hasNodeBin ? current : `${nodeBinDir}${path.delimiter}${current}`;
}

function buildShellEnv(
  cwd: string,
  opts?: { pmToolProjectRoot?: string },
): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env, PWD: cwd };
  if (opts?.pmToolProjectRoot) {
    const pm = buildPmToolPathEnv(opts.pmToolProjectRoot, process.env);
    return { ...base, PATH: pm.PATH ?? base.PATH };
  }
  return {
    ...base,
    PATH: prependNodeBinToPath(process.env.PATH),
  };
}

const SUB_COMMAND_TIMEOUT_MS = 120_000;

function runPnpmCommand(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  logInstanceId: string,
): Promise<{ code: number; stderr: string; stdout: string }> {
  return new Promise((resolve) => {
    const spawnEnv = { ...env, CI: "1", PWD: cwd };
    const shell = process.platform === "win32";
    const parts = command.split(/\s+/);
    const cmd = parts[0];
    const args = parts.slice(1);
    const child = shell
      ? spawn(command, [], {
          cwd,
          env: spawnEnv,
          shell: true,
          stdio: ["ignore", "pipe", "pipe"],
        })
      : spawn(cmd, args, {
          cwd,
          env: spawnEnv,
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
        });
    let stderr = "";
    let stdout = "";
    let done = false;
    const finish = (code: number, errMsg: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stderr: errMsg || stderr, stdout });
    };
    const timer = setTimeout(() => {
      appendLog(
        logInstanceId,
        "stderr",
        `Command timed out after ${SUB_COMMAND_TIMEOUT_MS / 1000}s: ${command}`,
      );
      try {
        if (process.platform === "win32" && child.pid) {
          execSync(`taskkill /T /F /PID ${child.pid}`, { stdio: "ignore" });
        } else {
          child.kill("SIGTERM");
        }
      } catch {
        /* ignore */
      }
      finish(1, `Timed out after ${SUB_COMMAND_TIMEOUT_MS / 1000}s`);
    }, SUB_COMMAND_TIMEOUT_MS);
    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
      appendLog(logInstanceId, "stdout", text);
    });
    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      appendLog(logInstanceId, "stderr", text);
    });
    child.on("error", (err) => {
      appendLog(logInstanceId, "stderr", `Command failed: ${err.message}`);
      finish(1, err.message);
    });
    child.on("exit", (code) => {
      finish(code ?? 1, stderr);
    });
  });
}

function firstMeaningfulLine(text: string): string | null {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

function canWriteToDirectory(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function ensurePnpmFlag(command: string, flag: string): string {
  if (!/^pnpm(?:\.cmd)?\b/i.test(command)) return command;
  const escapedFlag = flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\s${escapedFlag}(?:\\s|$)`, "i").test(command)) {
    return command;
  }
  return command.replace(/^pnpm(?:\.cmd)?\b/i, `$& ${flag}`);
}

function isPnpmFrozenLockfileMismatch(output: string): boolean {
  return (
    /ERR_PNPM_FROZEN_LOCKFILE_WITH_OUTDATED_LOCKFILE/i.test(output) ||
    /Cannot perform a frozen installation because the version of the lockfile is incompatible with this version of pnpm/i.test(
      output,
    )
  );
}

function getPnpmVersionInfo(
  cwd: string,
  pmToolProjectRoot?: string,
): { major: number; minor: number } | null {
  try {
    const env = pmToolProjectRoot
      ? { ...buildShellEnv(cwd, { pmToolProjectRoot }), PWD: cwd }
      : { ...process.env, PWD: cwd };
    const out = execSync("pnpm --version", {
      cwd,
      encoding: "utf8",
      timeout: 10000,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "ignore"],
      env,
    }).trim();
    const major = parseInt((out.split(".")[0] ?? "").trim(), 10);
    const minor = parseInt((out.split(".")[1] ?? "0").trim(), 10);
    if (Number.isNaN(major) || Number.isNaN(minor)) return null;
    return { major, minor };
  } catch {
    return null;
  }
}

function ensurePnpmNpmrc(
  cwd: string,
  _pnpmVersion: { major: number; minor: number } | null,
): void {
  const npmrcPath = path.join(cwd, ".npmrc");
  const requiredEntries: Record<string, string> = {
    "auto-install-peers": "true",
    "strict-peer-dependencies": "false",
  };
  let existing = "";
  if (fs.existsSync(npmrcPath)) {
    existing = fs.readFileSync(npmrcPath, "utf-8");
  }
  const lines = existing.split(/\r?\n/);
  const cleanedLines = lines.filter((l) => {
    const key = l.split("=")[0]?.trim().toLowerCase();
    // Remove previously injected invalid/empty config that can break pnpm install.
    return key !== "onlybuiltdependenciesfile";
  });
  const normalizedExisting = cleanedLines.join("\n");
  const presentKeys = new Set(
    cleanedLines
      .map((l) => l.split("=")[0]?.trim().toLowerCase())
      .filter(Boolean),
  );
  const toAppend: string[] = [];
  for (const [key, value] of Object.entries(requiredEntries)) {
    if (!presentKeys.has(key.toLowerCase())) {
      toAppend.push(`${key}=${value}`);
    }
  }
  if (toAppend.length > 0 || normalizedExisting !== existing) {
    const suffix =
      normalizedExisting.endsWith("\n") || normalizedExisting === ""
        ? ""
        : "\n";
    fs.writeFileSync(
      npmrcPath,
      `${normalizedExisting}${suffix}${toAppend.join("\n")}${toAppend.length > 0 ? "\n" : ""}`,
      "utf8",
    );
  }
}

function runCommandCheck(
  command: string,
  cwd: string,
  pmToolProjectRoot?: string,
  timeoutMs?: number,
): boolean {
  try {
    execSync(command, {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs ?? 15_000,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "ignore"],
      env: buildShellEnv(
        cwd,
        pmToolProjectRoot ? { pmToolProjectRoot } : undefined,
      ),
    });
    return true;
  } catch {
    return false;
  }
}

function ensurePackageManagerAvailable(
  pm: "pnpm" | "yarn",
  cwd: string,
  pmToolProjectRoot: string,
): {
  ok: boolean;
  message?: string;
} {
  const checkCmd = `${pm} --version`;
  const envRoot = pmToolProjectRoot;
  if (runCommandCheck(checkCmd, cwd, envRoot)) {
    return { ok: true };
  }
  if (runCommandCheck("corepack --version", cwd, envRoot)) {
    runCommandCheck("corepack enable", envRoot, envRoot, 60_000);
    runCommandCheck("corepack install", envRoot, envRoot, 120_000);
    if (runCommandCheck(checkCmd, cwd, envRoot)) {
      return { ok: true };
    }
    return {
      ok: false,
      message:
        pm === "pnpm"
          ? "Please install pnpm manually: corepack enable && corepack install, or npm i -g pnpm"
          : "Please install yarn manually: corepack enable && corepack install, or npm i -g yarn",
    };
  }
  return {
    ok: false,
    message:
      pm === "pnpm"
        ? "Please install pnpm manually: npm i -g pnpm"
        : "Please install yarn manually: npm i -g yarn",
  };
}

async function existsAsync(filePath: string): Promise<boolean> {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function detectPrismaCommands(
  projectPath: string,
): Promise<PreLaunchStep[]> {
  const schemaPath = path.join(projectPath, "prisma", "schema.prisma");
  const hasSchema = await existsAsync(schemaPath);
  if (!hasSchema) return [];

  const localPrisma = path.join(
    projectPath,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "prisma.cmd" : "prisma",
  );
  const prismaCmd = (await existsAsync(localPrisma))
    ? `"${localPrisma}"`
    : "npx prisma";
  const steps: PreLaunchStep[] = [
    {
      id: "prisma_generate",
      title: "Generate Prisma client",
      command: `${prismaCmd} generate`,
      required: false,
    },
  ];
  try {
    const schema = await fs.promises.readFile(schemaPath, "utf-8");
    if (/provider\s*=\s*"sqlite"/i.test(schema)) {
      steps.push({
        id: "prisma_db_push",
        title: "Push Prisma schema",
        command: `${prismaCmd} db push --accept-data-loss`,
        required: false,
      });
    }
  } catch {
    // ignore
  }
  return steps;
}

async function detectDrizzleCommands(
  projectPath: string,
): Promise<PreLaunchStep[]> {
  const hasConfigTs = await existsAsync(
    path.join(projectPath, "drizzle.config.ts"),
  );
  const hasConfigJs = await existsAsync(
    path.join(projectPath, "drizzle.config.js"),
  );
  if (!hasConfigTs && !hasConfigJs) return [];
  return [
    {
      id: "drizzle_push",
      title: "Push Drizzle schema",
      command: "npx drizzle-kit push",
      required: false,
    },
  ];
}

async function runPreLaunchDatabaseSteps(
  projectPath: string,
  sendProgress: (message: string, count?: number) => void,
): Promise<void> {
  const prisma = await detectPrismaCommands(projectPath);
  const drizzle = await detectDrizzleCommands(projectPath);
  const steps = [...prisma, ...drizzle];
  if (steps.length === 0) return;
  sendProgress("Setting up database...");
  for (const step of steps) {
    const parts = step.command.split(/\s+/);
    const cmd = parts[0];
    const args = parts.slice(1);
    const preLaunchEnv = { ...process.env, PWD: projectPath };
    await new Promise<void>((resolve, reject) => {
      const child =
        process.platform === "win32"
          ? spawn(step.command, [], {
              cwd: projectPath,
              env: preLaunchEnv,
              shell: true,
              stdio: ["ignore", "pipe", "pipe"],
            })
          : spawn(cmd, args, {
              cwd: projectPath,
              env: preLaunchEnv,
              shell: false,
              stdio: ["ignore", "pipe", "pipe"],
            });
      let stderr = "";
      child.stderr?.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code === 0) {
          resolve();
          return;
        }
        const errText =
          stderr.split("\n").find((line) => line.trim()) ??
          `${step.title} failed`;
        if (step.required) reject(new Error(errText));
        else {
          logger.warn("Optional pre-launch step failed", step.id, errText);
          resolve();
        }
      });
    });
  }
  sendProgress("Database ready");
}

export interface RunStepResult {
  success: boolean;
  errorMessage?: string;
  stderr?: string;
}

/** Find dependency step by id in plan. */
function getDependencyStep(
  plan: SetupPlan,
  stepId: string,
): DependencyStep | null {
  const step = plan.steps.find((s) => s.id === stepId);
  return step?.kind === "dependency" ? step : null;
}

function getPrerequisiteStep(
  plan: SetupPlan,
  stepId: string,
): PrerequisiteStep | null {
  const step = plan.steps.find((s) => s.id === stepId);
  return step?.kind === "prerequisite" ? step : null;
}

/** True if all required prerequisites in the plan are passing. */
function allRequiredPrerequisitesPass(plan: SetupPlan): boolean {
  return plan.steps
    .filter((s): s is PrerequisiteStep => s.kind === "prerequisite")
    .every((s) => s.isRequired === false || s.status === "pass");
}

async function verifyDependencyStepReady(
  projectId: string,
  projectPath: string,
  stepId: string,
  installOutput: string,
): Promise<string | null> {
  if (
    stepId === "dep_node" &&
    !rootOrWorkspaceNodeModulesPresent(projectPath)
  ) {
    invalidateByKey(`setup:${projectId}`);
  }
  const refreshedPlan = await analyzeSetup(projectId);
  const refreshedStep = refreshedPlan
    ? getDependencyStep(refreshedPlan, stepId)
    : null;
  if (refreshedStep?.status === "pass") {
    return null;
  }
  if (
    stepId === "dep_node" &&
    !rootOrWorkspaceNodeModulesPresent(projectPath)
  ) {
    return "Install exited successfully, but node_modules was not detected afterwards.";
  }
  const detail = refreshedStep?.description?.trim();
  if (detail) return detail;
  const firstOutputLine = firstMeaningfulLine(installOutput);
  if (firstOutputLine) {
    return `Install finished, but the project is still not ready. ${firstOutputLine}`;
  }
  return "Install finished, but the project is still not ready.";
}

/** Run a prerequisite install (e.g. corepack enable for Yarn/pnpm). Falls back to npm install -g when needed. */
export async function runPrerequisiteInstall(
  projectId: string,
  stepId: string,
  onProgress?: (message: string) => void,
): Promise<RunStepResult> {
  const project = getProject(projectId);
  if (!project?.path) {
    return Promise.resolve({
      success: false,
      errorMessage: "Project not found",
    });
  }
  const plan = await analyzeSetup(projectId);
  if (!plan) {
    return Promise.resolve({
      success: false,
      errorMessage: "Could not analyze setup",
    });
  }
  const step = getPrerequisiteStep(plan, stepId);
  if (!step?.installCommand) {
    return Promise.resolve({
      success: false,
      errorMessage: "Step not found or not auto-installable",
    });
  }

  const sendProgress = (message: string) => {
    onProgress?.(message);
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send("setup:stepProgress", {
        projectId,
        stepId,
        message,
      });
    }
  };

  const runSync = (
    command: string,
    cwd?: string,
  ): { success: boolean; stderr?: string } => {
    const dir = cwd ?? project.path;
    try {
      execSync(command, {
        encoding: "utf8",
        timeout: 60000,
        shell: process.platform === "win32",
        cwd: dir,
        env: buildShellEnv(dir),
      });
      return { success: true };
    } catch (e) {
      const err = e as { stderr?: string; message?: string };
      return { success: false, stderr: err.stderr ?? err.message };
    }
  };

  if (stepId === "prereq_yarn") {
    sendProgress("Installing Yarn…");
    let ok = runSync("corepack install").success;
    if (!ok) ok = runSync("corepack enable").success;
    if (!ok) {
      sendProgress("Trying npm install -g yarn…");
      ok = runSync("npm install -g yarn").success;
    }
    if (!ok) {
      return Promise.resolve({
        success: false,
        errorMessage:
          'Could not install Yarn. Try "View instructions" to install manually.',
      });
    }
    const verify = runSync("yarn --version");
    if (!verify.success) {
      return Promise.resolve({
        success: false,
        errorMessage:
          'Yarn installed but not in PATH. Restart the terminal or use "View instructions".',
      });
    }
    sendProgress("Yarn installed");
    return Promise.resolve({ success: true });
  }

  if (stepId === "prereq_pnpm") {
    sendProgress("Installing pnpm…");
    let ok = runSync("corepack enable", undefined, 60_000).success;
    if (ok) ok = runSync("corepack install", undefined, 120_000).success;
    if (!ok) {
      sendProgress("Trying npm install -g pnpm…");
      ok = runSync("npm install -g pnpm").success;
    }
    if (!ok) {
      return Promise.resolve({
        success: false,
        errorMessage:
          'Could not install pnpm. Try "View instructions" to install manually.',
      });
    }
    const verify = runSync("pnpm --version");
    if (!verify.success) {
      return Promise.resolve({
        success: false,
        errorMessage:
          'pnpm installed but not in PATH. Restart the terminal or use "View instructions".',
      });
    }
    sendProgress("pnpm installed");
    return Promise.resolve({ success: true });
  }

  if (step.installCommand) {
    sendProgress(`Running ${step.installCommand}…`);
    const result = runSync(step.installCommand);
    if (result.success) {
      sendProgress("Done");
      return Promise.resolve({ success: true });
    }
    return Promise.resolve({
      success: false,
      errorMessage:
        result.stderr ??
        'Install failed. Try "View instructions" to install manually.',
    });
  }

  return Promise.resolve({
    success: false,
    errorMessage: "Unknown prerequisite step",
  });
}

/** Run one automated step and send progress to renderer. Blocks dependency steps until required prerequisites pass. */
export async function runAutomatedStep(
  projectId: string,
  stepId: string,
  onProgress?: (message: string) => void,
): Promise<RunStepResult> {
  logger.debug("[STEP] runAutomatedStep called:", projectId, stepId);
  const project = getProject(projectId);
  if (!project?.path) {
    logger.debug("[STEP] Project not found:", projectId);
    return Promise.resolve({
      success: false,
      errorMessage: "Project not found",
    });
  }
  logger.debug("[STEP] Analyzing setup for:", project.path);
  if (stepId.startsWith("dep_")) {
    invalidateByKey(`setup:${projectId}`);
  }
  const plan = await analyzeSetup(projectId);
  if (!plan) {
    logger.debug("[STEP] analyzeSetup returned null");
    return Promise.resolve({
      success: false,
      errorMessage: "Could not analyze setup",
    });
  }
  logger.debug("[STEP] analyzeSetup complete, steps:", plan.steps.length);
  const prerequisiteStep = getPrerequisiteStep(plan, stepId);
  if (prerequisiteStep) {
    if (
      prerequisiteStep.actionType === "guide" &&
      prerequisiteStep.status === "fail" &&
      (prerequisiteStep.id === "prereq_pnpm" ||
        prerequisiteStep.id === "prereq_yarn")
    ) {
      return runPrerequisiteInstall(projectId, stepId, onProgress);
    }
    return Promise.resolve({
      success: false,
      errorMessage: "Prerequisite step is not auto-runnable",
    });
  }
  const step = getDependencyStep(plan, stepId);
  if (!step) {
    return Promise.resolve({ success: false, errorMessage: "Step not found" });
  }

  if (step.status === "waiting") {
    if (allRequiredPrerequisitesPass(plan)) {
      logger.debug(
        '[STEP] Step was "waiting" but all prerequisites now pass — proceeding',
      );
      step.status = "fail";
    } else {
      const waitingPrereq = plan.steps.find(
        (s) =>
          s.kind === "prerequisite" &&
          s.isRequired !== false &&
          s.status !== "pass",
      ) as PrerequisiteStep | undefined;
      const name = waitingPrereq?.title ?? "prerequisites";
      const detail = waitingPrereq?.description?.trim();
      logger.debug("[STEP] Step waiting on prerequisite:", name);
      return Promise.resolve({
        success: false,
        errorMessage: detail
          ? `Waiting for ${name} to be installed. ${detail}`
          : `Waiting for ${name} to be installed`,
      });
    }
  }

  if (!allRequiredPrerequisitesPass(plan)) {
    const firstFailing = plan.steps.find(
      (s) =>
        s.kind === "prerequisite" &&
        s.isRequired !== false &&
        s.status !== "pass",
    ) as PrerequisiteStep | undefined;
    const name = firstFailing?.title ?? "prerequisites";
    const detail = firstFailing?.description?.trim();
    logger.debug("[STEP] Prerequisites not met:", name);
    return Promise.resolve({
      success: false,
      errorMessage: detail
        ? `Install ${name} to continue. ${detail}`
        : `Install ${name} to continue`,
    });
  }
  logger.debug("[STEP] Prerequisites pass");

  const cwd = path.resolve(project.path, step.workingDirectory || ".");
  if (!fs.existsSync(cwd)) {
    return Promise.resolve({
      success: false,
      errorMessage: `Directory not found: ${step.workingDirectory}`,
    });
  }

  setInstallInProgress(projectId, true);

  if (stepId === "dep_node") {
    const envResult = await ensureEnvFile(
      project.path,
      project.detectedPort ?? 3000,
    );
    if (envResult.created) {
      const manualPart =
        envResult.manualKeys > 0
          ? ` ${envResult.manualKeys} keys need manual configuration.`
          : "";
      const message =
        `Created .env from .env.example. ${envResult.generatedSecrets} secrets auto-generated.${manualPart}`.trim();
      onProgress?.(message);
      const win = getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send("setup:stepProgress", {
          projectId,
          stepId,
          message,
        });
      }
    }
  }

  if (
    stepId === "dep_node" &&
    (step.packageManager === "pnpm" || step.packageManager === "yarn")
  ) {
    const packageManager = step.packageManager;
    const progress = (message: string) => {
      onProgress?.(message);
      const win = getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send("setup:stepProgress", {
          projectId,
          stepId,
          message,
        });
      }
    };
    logger.debug("[STEP] Ensuring package manager:", packageManager);
    progress(`This project uses ${packageManager}. Enabling via corepack...`);
    const pmReady = ensurePackageManagerAvailable(
      packageManager,
      cwd,
      project.path,
    );
    logger.debug(
      "[STEP] ensurePackageManagerAvailable result:",
      pmReady.ok,
      pmReady.message,
    );
    if (!pmReady.ok) {
      setInstallInProgress(projectId, false);
      const msg =
        pmReady.message ??
        `${packageManager} is required but not available.`;
      progress(msg);
      appendLog(projectId, "stderr", `${msg}\n`);
      return Promise.resolve({
        success: false,
        errorMessage: msg,
      });
    }
    progress(`${packageManager} ready`);
  }

  // Python: ensure .venv exists before pip install
  if (stepId === "dep_python") {
    const venvPath = path.join(project.path, ".venv");
    if (!fs.existsSync(venvPath)) {
      try {
        const py = process.platform === "win32" ? "python" : "python3";
        execSync(`${py} -m venv .venv`, {
          cwd: project.path,
          shell: process.platform === "win32",
          timeout: 60000,
          env: { ...process.env, PWD: project.path },
        });
      } catch (e) {
        const err = e as Error;
        return Promise.resolve({
          success: false,
          errorMessage: `Failed to create .venv: ${err.message}`,
        });
      }
    }
  }

  return new Promise((resolve) => {
    void (async () => {
      const logInstanceId = projectId;
      clearLog(logInstanceId);
      let installCommand = step.installCommand;
      const usePmInstallPath =
        stepId === "dep_node" &&
        (step.packageManager === "pnpm" || step.packageManager === "yarn");
      const env = buildShellEnv(
        cwd,
        usePmInstallPath ? { pmToolProjectRoot: project.path } : undefined,
      );
      env.CI = "1";
      env.FORCE_COLOR = "0";
      env.NO_COLOR = "1";
      env.npm_config_yes = "true";
      // Skip Husky/git-hooks during catalog installs — hooks run from subpackages without .git (yarn workspaces).
      if (stepId === "dep_node") {
        env.HUSKY = "0";
      }
      if (step.packageManager === "pnpm" && stepId === "dep_node") {
        env.npm_config_auto_install_peers = "true";
        const pnpmVersion = getPnpmVersionInfo(cwd, project.path);
        ensurePnpmNpmrc(cwd, pnpmVersion);
        if (!/--config\.confirmModulesPurge=false/.test(installCommand)) {
          installCommand = `${installCommand} --config.confirmModulesPurge=false`;
        }
      }
      const parts = installCommand.split(/\s+/);
      const cmd = parts[0];
      const args = parts.slice(1);
      const shell = process.platform === "win32";
      if (stepId === "dep_python") {
        const venvBin = path.join(
          project.path,
          ".venv",
          process.platform === "win32" ? "Scripts" : "bin",
        );
        const venvPath = path.join(venvBin, "pip");
        if (fs.existsSync(venvPath) || fs.existsSync(venvPath + ".exe")) {
          env.PATH = venvBin + path.delimiter + (env.PATH ?? "");
        }
      }
      const totalPackages = step.packageCount ?? 0;
      const sendProgress = (message: string, count?: number) => {
        onProgress?.(message);
        const win = getMainWindow();
        if (win && !win.isDestroyed()) {
          win.webContents.send("setup:stepProgress", {
            projectId,
            stepId,
            message,
            ...(count !== undefined && { count }),
            ...(totalPackages > 0 && { total: totalPackages }),
          });
        }
      };
      const emitLiveProgressLine = (
        line: string,
        stream: "stdout" | "stderr",
      ) => {
        const text = line.trim();
        if (!text) return;
        if (/HUSKY=0 skip install/i.test(text)) return;
        if (stream === "stderr") {
          if (/ERR_/i.test(text)) {
            sendProgress(`Error: ${text.replace(/^\[stderr\]\s*/i, "")}`);
            return;
          }
          if (/error|failed|exception/i.test(text)) {
            sendProgress(`Error: ${text}`);
            return;
          }
          return;
        }
        if (
          /resolving|resolved|download|added|packages?|progress|building|rebuilding|install/i.test(
            text,
          ) ||
          /\bYN\d{4}\b/.test(text)
        ) {
          sendProgress(text.length > 140 ? `${text.slice(0, 140)}…` : text);
        }
      };
      if (
        step.packageManager === "pnpm" &&
        stepId === "dep_node" &&
        runCommandCheck("corepack --version", cwd, project.path)
      ) {
        sendProgress("Preparing pnpm via corepack (enable + install)…");
        const corepackRoot = project.path;
        const enablePrep = await runPnpmCommand(
          "corepack enable",
          corepackRoot,
          env,
          logInstanceId,
        );
        if (enablePrep.code !== 0) {
          appendLog(
            logInstanceId,
            "stderr",
            enablePrep.stderr || "corepack enable exited non-zero; continuing",
          );
        }
        const corepackPrep = await runPnpmCommand(
          "corepack install",
          corepackRoot,
          env,
          logInstanceId,
        );
        if (corepackPrep.code !== 0) {
          appendLog(
            logInstanceId,
            "stderr",
            corepackPrep.stderr ||
              "corepack install exited non-zero; continuing",
          );
        }
      }
      logger.debug("[INSTALL]", installCommand, "in", cwd);
      sendProgress(
        step.packageCount
          ? `${step.packageCount} packages…`
          : "Preparing packages…",
      );
      let stderr = "";
      let stdout = "";
      const child = shell
        ? spawn(installCommand, [], {
            cwd,
            env,
            shell: true,
            stdio: ["ignore", "pipe", "pipe"],
          })
        : spawn(cmd, args, {
            cwd,
            env,
            shell: false,
            stdio: ["ignore", "pipe", "pipe"],
          });

      logger.debug("[INSTALL] Spawned pid", child.pid, "shell:", shell);
      const key = `${projectId}:${stepId}`;
      activeStepProcesses.set(key, { child });

      const isNodeInstall = stepId === "dep_node";
      const installIdleMs = isNodeInstall
        ? INSTALL_IDLE_TIMEOUT_NODE_MS
        : INSTALL_IDLE_TIMEOUT_MS;
      const installHardMs = isNodeInstall
        ? INSTALL_HARD_TIMEOUT_NODE_MS
        : INSTALL_HARD_TIMEOUT_MS;

      let installedCount = 0;
      let lastOutputAt = Date.now();
      let timedOut = false;
      const markActivity = () => {
        lastOutputAt = Date.now();
      };
      const killInstallProcess = () => {
        try {
          if (process.platform === "win32" && child.pid) {
            execSync(`taskkill /T /F /PID ${child.pid}`, { stdio: "ignore" });
          } else {
            child.kill("SIGTERM");
          }
        } catch {
          // ignore
        }
      };
      const hardTimeout = setTimeout(() => {
        timedOut = true;
        const msg = `Install timed out after ${Math.round(installHardMs / 60000)} minutes.`;
        appendLog(logInstanceId, "stderr", msg);
        sendProgress(msg);
        killInstallProcess();
      }, installHardMs);
      const idleTimeout = setInterval(() => {
        const silenceMs = Date.now() - lastOutputAt;
        if (silenceMs > installIdleMs) {
          timedOut = true;
          const msg = `Install appears stuck (no output for ${Math.round(installIdleMs / 1000)}s).`;
          logger.debug("[INSTALL] IDLE TIMEOUT — killing pid", child.pid);
          appendLog(logInstanceId, "stderr", msg);
          sendProgress(msg);
          killInstallProcess();
        } else if (silenceMs > 30_000) {
          logger.debug(
            "[INSTALL] Waiting…",
            Math.round(silenceMs / 1000),
            "s since last output, pid",
            child.pid,
          );
        }
      }, 10_000);
      const clearTimers = () => {
        clearTimeout(hardTimeout);
        clearInterval(idleTimeout);
      };
      child.stdout?.on("data", (chunk) => {
        const text = chunk.toString();
        markActivity();
        stdout += text;
        appendLog(logInstanceId, "stdout", text);
        const lines = text.split(/\r?\n/);
        for (const line of lines) {
          const t = line.trim();
          if (!t) continue;
          emitLiveProgressLine(t, "stdout");
          // npm: "added X packages" or "added X packages in Ys"
          const addedMatch = t.match(/added\s+(\d+)\s+packages?/i);
          if (addedMatch) {
            installedCount = parseInt(addedMatch[1], 10);
            const inMatch = t.match(/in\s+([\d.]+s?)/i);
            sendProgress(
              inMatch
                ? `${installedCount} packages installed in ${inMatch[1]}`
                : `${installedCount} packages installed`,
              installedCount,
            );
            continue;
          }
          // npm with --progress: registry URL contains package name
          const fetchMatch = t.match(/registry\.npmjs\.org\/([^\s/]+)/);
          if (fetchMatch) {
            const pkgName = fetchMatch[1];
            sendProgress(pkgName, installedCount);
            continue;
          }
          // pnpm: "Progress: resolved X, reused Y, downloaded Z, added W" or "Packages: +N"
          const pnpmProgressMatch =
            t.match(/Progress:.*added\s+(\d+)/i) ||
            t.match(/Packages:\s*\+\s*(\d+)/i);
          if (pnpmProgressMatch) {
            installedCount = parseInt(pnpmProgressMatch[1], 10);
            sendProgress(`${installedCount} packages`, installedCount);
            continue;
          }
          // pnpm: "+ package@version" per-package line
          const pnpmPkgMatch = t.match(/\+\s*([^\s@]+)(?:@|$)/);
          if (pnpmPkgMatch) {
            const pkgName = pnpmPkgMatch[1].trim();
            if (pkgName && !/^\d+$/.test(pkgName)) {
              sendProgress(pkgName, installedCount);
            }
            continue;
          }
          // yarn: "[2/4] Fetching packages..."
          const yarnPhaseMatch = t.match(/\[(\d)\/4\]\s+(.+)/);
          if (yarnPhaseMatch) {
            sendProgress(yarnPhaseMatch[2].trim());
            continue;
          }
          // Fallback: bracket progress or generic package line
          const bracketMatch = t.match(/\[\s*(\d+)\s*\/\s*(\d+)\s*\]/);
          if (bracketMatch) {
            const n = parseInt(bracketMatch[1], 10);
            installedCount = n;
            sendProgress(
              totalPackages
                ? `${n} of ${totalPackages} packages`
                : `${n}/${bracketMatch[2]}`,
              n,
            );
          } else if (/added|packages?|Installing|\d+\/\d+/.test(t)) {
            sendProgress(t.slice(0, 120));
          }
        }
      });
      child.stderr?.on("data", (chunk) => {
        const text = chunk.toString();
        markActivity();
        stderr += text;
        appendLog(logInstanceId, "stderr", text);
        for (const line of text.split(/\r?\n/)) {
          emitLiveProgressLine(line, "stderr");
        }
      });
      child.on("error", (err) => {
        clearTimers();
        activeStepProcesses.delete(key);
        setInstallInProgress(projectId, false);
        logger.warn("Setup step error", stepId, err);
        appendLog(logInstanceId, "stderr", `Setup step error: ${err.message}`);
        resolve({ success: false, errorMessage: err.message, stderr });
      });
      child.on("exit", (code) => {
        clearTimers();
        activeStepProcesses.delete(key);
        setInstallInProgress(projectId, false);
        if (timedOut) {
          appendLog(
            logInstanceId,
            "stderr",
            "Dependency install timed out. Check logs for prompts/errors and retry.\n",
          );
          resolve({
            success: false,
            errorMessage:
              "Dependency install timed out. Check logs for prompts/errors and retry.",
            stderr,
          });
          return;
        }
        const finalizeSuccess = async () => {
          if (step.packageManager === "pnpm" && stepId === "dep_node") {
            const ignoredBuildScriptsDetected =
              /Ignored build scripts/i.test(stderr) ||
              /Ignored build scripts/i.test(stdout);
            if (ignoredBuildScriptsDetected) {
              const pnpmVersion = getPnpmVersionInfo(cwd, project.path);
              const supportsApproveAll =
                pnpmVersion != null &&
                (pnpmVersion.major > 10 ||
                  (pnpmVersion.major === 10 && pnpmVersion.minor >= 32));
              if (supportsApproveAll) {
                sendProgress("Approving pnpm build scripts...");
                const approve = await runPnpmCommand(
                  "pnpm approve-builds --all",
                  cwd,
                  env,
                  logInstanceId,
                );
                if (approve.code === 0) {
                  sendProgress("Running pnpm rebuild for native modules...");
                  const rebuild = await runPnpmCommand(
                    "pnpm rebuild",
                    cwd,
                    env,
                    logInstanceId,
                  );
                  if (rebuild.code !== 0) {
                    sendProgress(
                      "pnpm rebuild failed; native modules may be incomplete",
                    );
                  }
                } else {
                  sendProgress(
                    "Could not auto-approve build scripts. Run: pnpm approve-builds",
                  );
                }
              } else {
                sendProgress(
                  "pnpm version does not support --all. Run: pnpm approve-builds",
                );
              }
            }
          }
          if (stepId === "dep_node") {
            try {
              await runPreLaunchDatabaseSteps(project.path, sendProgress);
            } catch (e) {
              logger.warn("Pre-launch database setup failed", e);
              sendProgress("Database setup failed (app may still work)");
            }
          }
          const installOutput = [stderr, stdout].filter(Boolean).join("\n");
          invalidateByKey(`setup:${projectId}`);
          const readinessError = await verifyDependencyStepReady(
            projectId,
            project.path,
            stepId,
            installOutput,
          );
          if (readinessError) {
            appendLog(
              logInstanceId,
              "stderr",
              `Install verification failed: ${readinessError}\n`,
            );
            sendProgress(`Install failed: ${readinessError}`);
            resolve({
              success: false,
              errorMessage: readinessError,
              stderr: installOutput || stderr,
            });
            return;
          }
          addCompletedStep(projectId, stepId);
          sendProgress("Install complete");
          resolve({ success: true });
        };
        if (code === 0) {
          void finalizeSuccess();
        } else {
          void (async () => {
            const combinedFailureOutput = [stderr, stdout]
              .filter(Boolean)
              .join("\n")
              .trim();
            const badPmVersion =
              /ERR_PNPM_BAD_PM_VERSION/i.test(stderr) ||
              /ERR_PNPM_BAD_PM_VERSION/i.test(stdout);
            if (stepId === "dep_dotnet") {
              const dotnetHelp = explainDotnetRestoreFailure(
                combinedFailureOutput,
              );
              if (dotnetHelp) {
                sendProgress(`Install failed: ${dotnetHelp.headline}`);
                resolve({
                  success: false,
                  errorMessage: `${dotnetHelp.headline}\n\n${dotnetHelp.detail}`,
                  stderr: combinedFailureOutput || stderr,
                });
                return;
              }
            }
            if (
              step.packageManager === "pnpm" &&
              stepId === "dep_node" &&
              badPmVersion
            ) {
              sendProgress(
                "pnpm version mismatch detected. Running corepack enable + install...",
              );
              const corepackRoot = project.path;
              await runPnpmCommand(
                "corepack enable",
                corepackRoot,
                env,
                logInstanceId,
              );
              const corepackResult = await runPnpmCommand(
                "corepack install",
                corepackRoot,
                env,
                logInstanceId,
              );
              if (corepackResult.code === 0) {
                sendProgress("Retrying pnpm install with project version...");
                const retryInstall = await runPnpmCommand(
                  installCommand,
                  cwd,
                  env,
                  logInstanceId,
                );
                if (retryInstall.code === 0) {
                  stderr = "";
                  stdout = "";
                  await finalizeSuccess();
                  return;
                }
                const retryFirstLine =
                  retryInstall.stderr
                    .split("\n")
                    .find((l) => l.trim())
                    ?.trim() ?? "pnpm install failed after corepack install";
                sendProgress(`Install failed: ${retryFirstLine}`);
                resolve({
                  success: false,
                  errorMessage: retryFirstLine,
                  stderr: retryInstall.stderr,
                });
                return;
              }
              const corepackFirstLine =
                corepackResult.stderr
                  .split("\n")
                  .find((l) => l.trim())
                  ?.trim() ?? "corepack install failed";
              sendProgress(`Install failed: ${corepackFirstLine}`);
              resolve({
                success: false,
                errorMessage: corepackFirstLine,
                stderr: corepackResult.stderr,
              });
              return;
            }
            if (
              step.packageManager === "pnpm" &&
              stepId === "dep_node" &&
              isPnpmFrozenLockfileMismatch(combinedFailureOutput)
            ) {
              sendProgress(
                "pnpm lockfile format is older than this pnpm version. Retrying without frozen lockfile...",
              );
              const retryCommand = ensurePnpmFlag(
                installCommand,
                "--no-frozen-lockfile",
              );
              const retryInstall = await runPnpmCommand(
                retryCommand,
                cwd,
                env,
                logInstanceId,
              );
              if (retryInstall.code === 0) {
                stdout = retryInstall.stdout;
                stderr = retryInstall.stderr;
                await finalizeSuccess();
                return;
              }
              const retryFirstLine =
                firstMeaningfulLine(retryInstall.stderr) ??
                firstMeaningfulLine(retryInstall.stdout) ??
                "pnpm install failed after retrying without frozen lockfile";
              sendProgress(`Install failed: ${retryFirstLine}`);
              resolve({
                success: false,
                errorMessage: retryFirstLine,
                stderr:
                  [retryInstall.stderr, retryInstall.stdout]
                    .filter(Boolean)
                    .join("\n") || combinedFailureOutput ||
                  stderr,
              });
              return;
            }
            // Only show permission-specific failure when the project directory is not writable.
            if (stepId === "dep_node" && !canWriteToDirectory(cwd)) {
              const message = `No write permission for ${cwd}. Move this project to a writable folder or run install in an elevated terminal.`;
              sendProgress(`Install failed: ${message}`);
              resolve({
                success: false,
                errorMessage: message,
                stderr: combinedFailureOutput || stderr,
              });
              return;
            }
            const firstLine =
              firstMeaningfulLine(stderr) ??
              firstMeaningfulLine(stdout) ??
              `Exit code ${code}`;
            if (!stderr.trim() && !stdout.trim()) {
              appendLog(
                logInstanceId,
                "stderr",
                `Install failed (exit ${code}): ${firstLine}\n`,
              );
            } else {
              appendLog(
                logInstanceId,
                "stderr",
                `--- Install exited with code ${code} (summary: ${firstLine}) ---\n`,
              );
            }
            sendProgress(`Install failed: ${firstLine}`);
            const combined = combinedFailureOutput;
            resolve({
              success: false,
              errorMessage: firstLine,
              stderr: combined || stderr,
            });
          })();
        }
      });
    })();
  });
}

/** Cancel an in-progress automated step (e.g. npm install). Kills the process tree on Windows. */
export function cancelSetupStep(projectId: string, stepId: string): void {
  const key = `${projectId}:${stepId}`;
  const entry = activeStepProcesses.get(key);
  if (!entry?.child?.pid) return;
  const pid = entry.child.pid;
  try {
    if (process.platform === "win32") {
      execSync(`taskkill /T /F /PID ${pid}`, {
        windowsHide: true,
        timeout: 5000,
      });
    } else {
      entry.child.kill("SIGTERM");
    }
  } catch (e) {
    logger.warn("cancelSetupStep: kill failed", key, e);
  }
}
