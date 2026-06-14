import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { LaunchProfile } from "@devlauncher/shared";
import {
  getProject,
  listLaunchProfiles,
  saveLaunchProfiles,
  type LaunchProfileInsert,
} from "./inventory-service.js";
import { augmentPathWithWinLoginPath } from "./setup-analysis-service.js";
import { getRealNodeBinDir } from "./node-bin.js";
import { killChildProcessTree } from "../infra/process-tree-kill.js";
import { processService, type StartResult } from "./process-service.js";
import { logger } from "../infra/logger.js";

const SAMPLE_DIR = "runmyrepo-sample-video";
const SAMPLE_PROFILE_NAME = "HyperFrames sample preview";
const INIT_TIMEOUT_MS = 120_000;

function toInsert(profile: LaunchProfile): LaunchProfileInsert {
  return {
    projectId: profile.projectId,
    name: profile.name,
    kind: profile.kind,
    command: profile.command,
    args: profile.args ?? [],
    exePath: profile.exePath,
    workingDirectory: profile.workingDirectory ?? ".",
    env: profile.env ?? {},
    expectedPorts: profile.expectedPorts ?? [],
    expectedUrls: profile.expectedUrls ?? [],
    isDefault: profile.isDefault,
    source: profile.source,
  };
}

function resolveNpxCommand(cwd: string): string {
  const npxName = process.platform === "win32" ? "npx.cmd" : "npx";
  const binDir = getRealNodeBinDir(cwd);
  if (binDir) {
    const full = path.join(binDir, npxName);
    if (fs.existsSync(full)) return full;
  }
  return npxName;
}

function buildInitSpawnEnv(cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PWD: cwd, CI: "1" };
  const nodeBinDir = getRealNodeBinDir(cwd);
  if (
    nodeBinDir &&
    !(env.PATH ?? "").toLowerCase().includes(nodeBinDir.toLowerCase())
  ) {
    env.PATH = nodeBinDir + path.delimiter + (env.PATH || "");
  }
  if (process.platform === "win32") {
    const aug = augmentPathWithWinLoginPath(env.PATH ?? env.Path ?? "");
    env.PATH = aug;
    if (env.Path != null) env.Path = aug;
  }
  return env;
}

function runInitCommand(cwd: string): Promise<void> {
  const command = resolveNpxCommand(cwd);
  const args = [
    "--yes",
    "hyperframes",
    "init",
    SAMPLE_DIR,
    "--non-interactive",
    "--skip-skills",
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: buildInitSpawnEnv(cwd),
      shell: process.platform === "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let settled = false;
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };
    const collect = (chunk: Buffer) => {
      output = `${output}${chunk.toString()}`.slice(-4000);
    };
    const timer = setTimeout(() => {
      killChildProcessTree(child);
      finish(
        new Error(
          `HyperFrames init timed out after ${INIT_TIMEOUT_MS / 1000}s. Check your network connection and try again.`,
        ),
      );
    }, INIT_TIMEOUT_MS);
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("error", (err) => finish(err));
    child.once("close", (code) => {
      if (code === 0) {
        finish(null);
        return;
      }
      finish(
        new Error(
          output.trim() ||
            `HyperFrames init exited with code ${String(code ?? "unknown")}`,
        ),
      );
    });
  });
}

function ensurePreviewProfile(projectId: string): string | null {
  const profiles = listLaunchProfiles(projectId);
  const existing = profiles.find(
    (profile) =>
      profile.workingDirectory === SAMPLE_DIR &&
      profile.command?.toLowerCase() === "npx" &&
      profile.args.join(" ").toLowerCase().includes("hyperframes preview"),
  );
  if (existing) return existing.id;

  const inserts = profiles.map((profile) => ({
    ...toInsert(profile),
    isDefault: false,
  }));
  inserts.push({
    projectId,
    name: SAMPLE_PROFILE_NAME,
    kind: "command",
    command: "npx",
    args: ["--yes", "hyperframes", "preview", "--no-open"],
    exePath: null,
    workingDirectory: SAMPLE_DIR,
    env: {},
    expectedPorts: [3002],
    expectedUrls: ["http://localhost:3002"],
    isDefault: true,
    source: "manual",
  });

  saveLaunchProfiles(projectId, inserts);
  const saved = listLaunchProfiles(projectId).find(
    (profile) =>
      profile.name === SAMPLE_PROFILE_NAME &&
      profile.workingDirectory === SAMPLE_DIR,
  );
  return saved?.id ?? null;
}

export async function startHyperframesSampleWorkflow(
  projectId: string,
): Promise<StartResult> {
  const project = getProject(projectId);
  if (!project) return { error: "Could not find this project." };

  const samplePath = path.join(project.path, SAMPLE_DIR);
  const samplePackageJson = path.join(samplePath, "package.json");
  if (fs.existsSync(samplePath) && !fs.existsSync(samplePackageJson)) {
    return {
      error:
        `A folder named ${SAMPLE_DIR} already exists, but it does not look like a HyperFrames project. Rename or remove it, then try again.`,
    };
  }

  if (!fs.existsSync(samplePackageJson)) {
    try {
      await runInitCommand(project.path);
    } catch (err) {
      logger.warn("HyperFrames sample init failed", err);
      return {
        error:
          err instanceof Error
            ? err.message
            : "Could not create the HyperFrames sample project.",
      };
    }
  }

  const launchProfileId = ensurePreviewProfile(projectId);
  if (!launchProfileId) {
    return { error: "Could not create the HyperFrames preview launch profile." };
  }
  return processService.start(projectId, launchProfileId, {});
}
