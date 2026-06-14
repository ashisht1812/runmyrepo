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
import { processService, type StartResult } from "./process-service.js";
import { logger } from "../infra/logger.js";

const SAMPLE_DIR = "runmyrepo-sample-video";
const SAMPLE_PROFILE_NAME = "HyperFrames sample preview";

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

function runInitCommand(cwd: string): Promise<void> {
  const command = process.platform === "win32" ? "npx.cmd" : "npx";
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
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const collect = (chunk: Buffer) => {
      output = `${output}${chunk.toString()}`.slice(-4000);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("error", (err) => reject(err));
    child.once("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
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
