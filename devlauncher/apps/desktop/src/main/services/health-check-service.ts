/**
 * Post-setup health checks: path, deps, .env, config changed, last run failed, port.
 * Returns detailed HealthCheckIssue[] for the project detail UI. Not persisted.
 */

import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { getProject, recordProjectOpened } from "./inventory-service.js";
import { getLastSession } from "./session-service.js";
import { getFileSignature } from "./detector-service.js";
import { rootOrWorkspaceNodeModulesPresent } from "@devlauncher/shared/node-modules-presence";
import { ensureEnvFromExample } from "./setup-env-service.js";
import type { HealthCheckIssue } from "@devlauncher/shared";
import type { Project } from "@devlauncher/shared";

const now = () => new Date().toISOString();

function isPortInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(true));
    s.once("listening", () => {
      s.close();
      resolve(false);
    });
    s.listen(port, "127.0.0.1", () => {});
  });
}

/** Check 1: Project folder exists */
function checkPath(project: Project): HealthCheckIssue | null {
  if (fs.existsSync(project.path)) return null;
  return {
    type: "path_missing",
    severity: "error",
    title: "Project folder not found",
    detail: `The folder at ${project.path} no longer exists or is not accessible.`,
    fixAction: "update_path",
    fixLabel: "Update path",
    detectedAt: now(),
  };
}

/** Check 2: Dependencies installed */
function checkDeps(project: Project): HealthCheckIssue | null {
  const sig = getFileSignature(project.path);
  if (sig.hasPackageJson) {
    if (!rootOrWorkspaceNodeModulesPresent(project.path)) {
      const lock = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock"].find(
        (f) => fs.existsSync(path.join(project.path, f)),
      );
      const pm = sig.hasPnpmLock ? "pnpm" : sig.hasYarnLock ? "yarn" : "npm";
      return {
        type: "deps_missing",
        severity: "warning",
        title: "node_modules missing",
        detail: lock
          ? "package.json was modified since last install."
          : "Run install to continue.",
        fixAction: "install_deps",
        fixLabel: `Run ${pm} install`,
        detectedAt: now(),
      };
    }
  }
  if (sig.hasRequirementsTxt || sig.hasPyprojectToml) {
    const venv = path.join(project.path, ".venv");
    if (!fs.existsSync(venv)) {
      return {
        type: "deps_missing",
        severity: "warning",
        title: "Python venv missing",
        detail: "Create .venv and install requirements.",
        fixAction: "install_deps",
        fixLabel: "Run pip install -r requirements.txt",
        detectedAt: now(),
      };
    }
  }
  return null;
}

/** Check 3: Environment file exists */
function checkEnv(project: Project): HealthCheckIssue | null {
  const envPath = path.join(project.path, ".env");
  const examplePath = [".env.example", ".env.sample"].find((f) =>
    fs.existsSync(path.join(project.path, f)),
  );
  if (!examplePath) return null;
  if (!fs.existsSync(envPath)) {
    return {
      type: "env_missing",
      severity: "warning",
      title: ".env file missing",
      detail: "A .env.example is available.",
      fixAction: "recreate_env",
      fixLabel: "Recreate from example",
      detectedAt: now(),
    };
  }
  return null;
}

/** Check 4: Config changed since last open */
function checkConfigChanged(project: Project): HealthCheckIssue | null {
  if (!project.changedSinceLastOpened) return null;
  return {
    type: "config_changed",
    severity: "info",
    title: "Configuration changed since last opened",
    detail: "Key config files were modified.",
    fixAction: "acknowledge",
    fixLabel: "Mark as seen",
    detectedAt: now(),
  };
}

/** Check 5: Last run failed */
function checkLastRunFailed(projectId: string): HealthCheckIssue | null {
  const session = getLastSession(projectId);
  if (!session || session.lastStatus !== "error") return null;
  const detail = session.lastError
    ? session.lastError.slice(0, 80) +
      (session.lastError.length > 80 ? "…" : "")
    : "Exited with an error.";
  return {
    type: "last_run_failed",
    severity: "warning",
    title: "Last run exited with an error",
    detail,
    fixAction: "view_logs",
    fixLabel: "View logs",
    detectedAt: now(),
  };
}

/** Check 6: Port conflict (only when project has a last port) */
async function checkPortConflict(
  projectId: string,
): Promise<HealthCheckIssue | null> {
  const session = getLastSession(projectId);
  const port = session?.lastPort ?? null;
  if (port == null || port <= 0) return null;
  const inUse = await isPortInUse(port);
  if (!inUse) return null;
  return {
    type: "port_conflict",
    severity: "error",
    title: `Port :${port} is already in use`,
    detail: "Another process is using this port.",
    fixAction: "resolve_port",
    fixLabel: "Resolve",
    detectedAt: now(),
  };
}

const HEALTH_CACHE = new Map<string, HealthCheckIssue[]>();

export async function runHealthCheck(
  projectId: string,
): Promise<HealthCheckIssue[]> {
  const project = getProject(projectId);
  if (!project) return [];
  if (project.archived) return [];

  const issues: HealthCheckIssue[] = [];

  const pathIssue = checkPath(project);
  if (pathIssue) {
    issues.push(pathIssue);
    HEALTH_CACHE.set(projectId, issues);
    return issues;
  }

  const depsIssue = checkDeps(project);
  if (depsIssue) issues.push(depsIssue);

  const envIssue = checkEnv(project);
  if (envIssue) issues.push(envIssue);

  const configIssue = checkConfigChanged(project);
  if (configIssue) issues.push(configIssue);

  const runIssue = checkLastRunFailed(projectId);
  if (runIssue) issues.push(runIssue);

  const portIssue = await checkPortConflict(projectId);
  if (portIssue) issues.push(portIssue);

  HEALTH_CACHE.set(projectId, issues);
  return issues;
}

export function getCachedHealthIssues(
  projectId: string,
): HealthCheckIssue[] | undefined {
  return HEALTH_CACHE.get(projectId);
}

export function getCachedHealthIssuesForDashboard(): Array<{
  projectId: string;
  issues: HealthCheckIssue[];
}> {
  const result: Array<{ projectId: string; issues: HealthCheckIssue[] }> = [];
  for (const [projectId, issues] of HEALTH_CACHE.entries()) {
    const filtered = issues.filter(
      (i) => i.severity === "error" || i.severity === "warning",
    );
    if (filtered.length > 0) result.push({ projectId, issues: filtered });
  }
  return result;
}

export async function runHealthFix(
  projectId: string,
  fixAction: string,
): Promise<{ success: boolean; error?: string }> {
  const project = getProject(projectId);
  if (!project) return { success: false, error: "Project not found" };

  switch (fixAction) {
    case "update_path":
      return { success: false, error: "Use folder picker in UI" };
    case "install_deps": {
      const sig = getFileSignature(project.path);
      const hasBunLock =
        fs.existsSync(path.join(project.path, "bun.lock")) ||
        fs.existsSync(path.join(project.path, "bun.lockb"));
      const pm = hasBunLock
        ? "bun"
        : sig.hasPnpmLock
          ? "pnpm"
          : sig.hasYarnLock
            ? "yarn"
            : "npm";
      const cmd =
        pm === "bun"
          ? "bun install"
          : pm === "pnpm"
          ? "pnpm install"
          : pm === "yarn"
            ? "yarn install"
            : "npm install";
      return {
        success: false,
        error: `Run "${cmd}" in terminal or use Setup panel`,
      };
    }
    case "recreate_env": {
      ensureEnvFromExample(project.path);
      await runHealthCheck(projectId);
      return { success: true };
    }
    case "acknowledge": {
      recordProjectOpened(projectId);
      await runHealthCheck(projectId);
      return { success: true };
    }
    case "view_logs":
      return { success: true };
    case "resolve_port":
      return { success: false, error: "Use port conflict dialog in UI" };
    default:
      return { success: false, error: "Unknown fix action" };
  }
}
