/**
 * Process service: start/stop child processes, assign port, track running state, capture logs.
 */

import fs from "node:fs";
import {
  spawn,
  exec,
  execFile,
  execFileSync,
  execSync,
  type ChildProcess,
} from "node:child_process";
import { promisify } from "node:util";
import net from "node:net";
import path from "node:path";

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

/** Returns true once `port` is free on the host stack (same semantics as `isPortInUse`). */
async function waitUntilPortFree(
  port: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortInUse(port))) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
import { getProject } from "./inventory-service.js";
import {
  analyzeSetup,
  augmentPathWithWinLoginPath,
} from "./setup-analysis-service.js";
import { listLaunchProfiles } from "./inventory-service.js";
import type { LaunchProfile, RunningInstance } from "@devlauncher/shared";
import {
  diagnosticsFromMessage,
  getLaunchBlockedReason,
  inferLaunchRuntimeMode,
} from "@devlauncher/shared";
import { BrowserWindow, Notification, app } from "electron";
import { getMainWindow } from "../window.js";
import { HOST_APP_RENDERER_DEV_PORT } from "../host-app-ports.js";
import { logger } from "../infra/logger.js";
import {
  killChildProcessTree,
  killUnixProcessTree,
} from "../infra/process-tree-kill.js";
import {
  rewriteWin32UvIfNeeded,
  rewriteWin32UvModuleSpawnArgs,
} from "../infra/resolve-uv-win32.js";
import { appendLog, clearLog, logService } from "./log-service.js";
import { upsertSession } from "./session-service.js";
import { detectPortFromProcessOutput, DEFAULT_PORTS } from "./port-detector.js";
import { getRealNodeBinDir } from "./node-bin.js";
import { patchCalcomApiProxyListenIfNeeded } from "./calcom-api-proxy-shim.js";
import {
  CRASH_PATTERNS,
  NOT_CRASH_PATTERNS,
  DEFAULT_PROBE_CONFIG,
  mergeProbeConfig,
  progressiveProbe,
  progressiveProbePorts,
  detectPlaceholderPage,
  detectPlaceholderText,
  type LaunchProbeConfig,
} from "./launch-probe.js";
import {
  detectRootCause,
  enrichCrashWithRootCause,
  enrichGenericUnknownError,
  enrichLaunchProbeTimeoutMessage,
  enrichProcessExitedMessage,
  enrichProjectLaunchConfigError,
  enrichProjectPathMissingError,
  enrichSetupBlockedLaunchError,
  enrichSpawnLaunchFailureMessage,
} from "@devlauncher/shared";

const SESSION_ERROR_LOG_MAX_CHARS = 2000;
const BLOCKED_ENV_FILE_KEYS = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "APPDATA",
  "USERPROFILE",
  "HOME",
  "SHELL",
  "NODE_PATH",
  "LD_PRELOAD",
  "DYLD_INSERT_LIBRARIES",
  "COMSPEC",
]);

/** Map process spawn/runtime errors to user-facing messages. */
function toFriendlyLaunchError(err: NodeJS.ErrnoException): string {
  const code = err?.code;
  const msg = err?.message ?? "";
  if (code === "ENOENT")
    return "Failed to start the project. The launch command or working directory was not found. Check the project path and launch command.";
  if (code === "EACCES" || code === "EPERM")
    return "Permission denied when starting the project. Check folder and executable permissions.";
  if (code === "UNKNOWN" || /spawn\s+.*\s+UNKNOWN/i.test(msg))
    return "Failed to start the project. Check that the launch command is correct and the program is installed.";
  if (msg.length > 0 && msg.length < 120) return msg;
  return "Failed to start the project. Check the launch command and logs.";
}

const RUNNING = new Map<string, RunningInstance>();
const PROCESSES = new Map<string, ChildProcess>();
const PROCESS_CREATION_TIMES = new Map<number, string>();
const PID_FILE = path.join(app.getPath("userData"), "running-pids.json");

function instanceId(): string {
  return `inst_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Probe whether TCP port is occupied on this host (IPv4/IPv6).
 * We intentionally avoid host pinning ("127.0.0.1"), because many dev servers bind "::"
 * and Windows can still reject a later listen with EADDRINUSE even when IPv4 probe looked free.
 */
function isPortInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    let settled = false;
    const finish = (inUse: boolean) => {
      if (settled) return;
      settled = true;
      try {
        s.close();
      } catch {
        // no-op
      }
      resolve(inUse);
    };
    s.once("error", () => finish(true));
    s.once("listening", () => finish(false));
    // No host => OS checks default stack (IPv6/dual-stack on Windows), reducing false-frees.
    s.listen({ port, exclusive: true });
  });
}

/** Ports already assigned to our running/starting instances (avoid double-assign). */
function getAssignedPorts(): Set<number> {
  const ports = new Set<number>();
  for (const inst of RUNNING.values()) {
    if (
      (inst.status === "running" || inst.status === "starting") &&
      inst.detectedPorts?.length
    ) {
      inst.detectedPorts.forEach((p) => ports.add(p));
    }
  }
  return ports;
}

const MIN_ASSIGNABLE_PORT = 3000;
const MAX_ASSIGNABLE_PORT = 64999;
/** After EADDRINUSE / port-unavailable logs, restart with a new assigned PORT (and expanded portsToAvoid). */
const MAX_PORT_BIND_RETRIES = 10;

/** Set by `tests/validation/runner.ts` so parallel matrix workers do not race on the same `findAvailablePort` scan. */
function parseValidationMatrixHttpPort(): number | null {
  const raw = process.env.RUNMYREPO_VALIDATION_HTTP_PORT?.trim();
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return null;
  if (n < MIN_ASSIGNABLE_PORT || n > MAX_ASSIGNABLE_PORT) return null;
  return n;
}

/**
 * First free TCP port in [MIN_ASSIGNABLE_PORT, MAX_ASSIGNABLE_PORT].
 * Skips ports reserved for other RunMyRepo instances, ports in `extraSkip`, and ports already in use.
 */
export async function findAvailablePort(
  reserved: Set<number>,
  extraSkip: Set<number> = new Set(),
): Promise<number | null> {
  const skip = (p: number) =>
    reserved.has(p) ||
    extraSkip.has(p) ||
    p < MIN_ASSIGNABLE_PORT ||
    p > MAX_ASSIGNABLE_PORT;
  for (let p = MIN_ASSIGNABLE_PORT; p <= MAX_ASSIGNABLE_PORT; p++) {
    if (skip(p)) continue;
    if (!(await isPortInUse(p))) return p;
  }
  return null;
}

export type StartResult =
  | { instanceId: string }
  | { portConflict: { port: number; pid: number | null } }
  | { error: string }
  | null;

function parseFirstPid(stdout: string): number | null {
  const pid = stdout
    .split(/\r?\n/)
    .map((line) => parseInt(line.trim(), 10))
    .find((n) => Number.isFinite(n) && n > 0);
  return pid ?? null;
}

/** Get PID of process listening on port. */
export async function getPidUsingPort(port: number): Promise<number | null> {
  if (process.platform !== "win32") {
    try {
      const { stdout } = await execFileAsync(
        "lsof",
        ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
        { encoding: "utf8", timeout: 3000, windowsHide: true },
      );
      return parseFirstPid(stdout);
    } catch {
      return null;
    }
  }
  try {
    const { stdout } = await execAsync(`netstat -ano | findstr ":${port}"`, {
      windowsHide: true,
    });
    const line = stdout
      .split("\n")
      .find(
        (l) => l.includes("LISTENING") && new RegExp(`:${port}\\s`).test(l),
      );
    if (!line) return null;
    const parts = line.trim().split(/\s+/);
    const pid = parseInt(parts[parts.length - 1]!, 10);
    return Number.isNaN(pid) || pid <= 0 ? null : pid;
  } catch {
    return null;
  }
}

function getPidUsingPortSync(port: number): number | null {
  if (process.platform !== "win32") {
    try {
      const stdout = execFileSync(
        "lsof",
        ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
        { encoding: "utf8", timeout: 3000, windowsHide: true },
      );
      return parseFirstPid(stdout);
    } catch {
      return null;
    }
  }
  try {
    const stdout = execSync(`netstat -ano | findstr ":${port}"`, {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3000,
    });
    const line = stdout
      .split("\n")
      .find(
        (l) => l.includes("LISTENING") && new RegExp(`:${port}\\s`).test(l),
      );
    if (!line) return null;
    const parts = line.trim().split(/\s+/);
    const pid = parseInt(parts[parts.length - 1]!, 10);
    return Number.isNaN(pid) || pid <= 0 ? null : pid;
  } catch {
    return null;
  }
}

function getWindowsProcessCreationTimeSync(pid: number): string | null {
  if (process.platform !== "win32" || pid <= 0) return null;
  try {
    const command = [
      "$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ",
      String(pid),
      "';",
      "if ($p -and $p.CreationDate) { $p.CreationDate.ToUniversalTime().ToString('o') }",
    ].join("");
    const stdout = execSync(`powershell.exe -NoProfile -Command "${command}"`, {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3000,
    });
    const value = stdout.trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

async function getWindowsProcessCreationTime(pid: number): Promise<string | null> {
  if (process.platform !== "win32" || pid <= 0) return null;
  try {
    const command = [
      "$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ",
      String(pid),
      "';",
      "if ($p -and $p.CreationDate) { $p.CreationDate.ToUniversalTime().ToString('o') }",
    ].join("");
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-Command", command],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 3000,
      },
    );
    const value = stdout.trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function captureProcessCreationTime(instanceId: string, pid: number): void {
  void getWindowsProcessCreationTime(pid).then((creationTime) => {
    const inst = RUNNING.get(instanceId);
    if (!creationTime || !inst || inst.pid !== pid) return;
    if (inst.status !== "starting" && inst.status !== "running") return;
    PROCESS_CREATION_TIMES.set(pid, creationTime);
    savePids();
  });
}

/** Kill process by PID. */
export async function killProcess(pid: number): Promise<void> {
  try {
    if (process.platform === "win32") {
      await execAsync(`taskkill /F /PID ${pid}`, { windowsHide: true });
    } else {
      await killUnixProcessTree(pid);
    }
  } catch (e) {
    logger.warn("killProcess failed", pid, e);
    throw e;
  }
}

function notifyRunningState(): void {
  const list = Array.from(RUNNING.values());
  const win = getMainWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send("launch:state", list);
  }
}

async function detectRenderedPlaceholderPage(
  port: number,
  probePath: string,
  timeoutMs: number,
): Promise<string | null> {
  if (!app.isReady()) return null;
  let win: BrowserWindow | null = null;
  const normalizedPath = probePath.startsWith("/") ? probePath : `/${probePath}`;
  try {
    win = new BrowserWindow({
      show: false,
      width: 900,
      height: 700,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    await Promise.race([
      win.loadURL(`http://localhost:${port}${normalizedPath}`),
      new Promise<never>((_, reject) => {
        setTimeout(
          () => reject(new Error("rendered readiness timeout")),
          timeoutMs,
        );
      }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (win.isDestroyed()) return null;
    const text = await win.webContents.executeJavaScript(
      "document.body ? document.body.innerText : ''",
      true,
    );
    return typeof text === "string" ? detectPlaceholderText(text) : null;
  } catch {
    return null;
  } finally {
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
  }
}

/**
 * After a launch is marked running, check (in the background) whether the served
 * page is a dead-end (e.g. "Cannot GET /", a maintenance page, a client-rendered
 * waiting splash).
 * If so, attach a readiness warning so the UI tells the user instead of claiming
 * the app works. Non-blocking: never delays the running state.
 */
function scheduleReadinessCheck(
  instanceId: string,
  port: number,
  probePath: string,
): void {
  void detectPlaceholderPage(port, probePath, 3000)
    .then((serverReason) =>
      serverReason ?? detectRenderedPlaceholderPage(port, probePath, 6000),
    )
    .then((reason) => {
      if (!reason) return;
      const cur = RUNNING.get(instanceId);
      if (
        cur &&
        cur.status === "running" &&
        !cur.lastError &&
        !cur.readinessWarning
      ) {
        cur.readinessWarning = reason;
        notifyRunningState();
      }
    })
    .catch(() => {
      // best-effort hint; never fail the launch over it
    });
}

/** HTTP probe saw repeated 5xx while the process stayed up — stop "starting" spinner without waiting for full probe window. */
function applyRunningDespitePersistent5xx(
  inst: RunningInstance,
  port: number,
  statusCode: number | undefined,
  projectId: string,
): void {
  inst.status = "running";
  inst.lastError = `HTTP ${String(statusCode ?? "5xx")}: server is up but the page errors (often a compile failure). Check Logs or open the app URL.`;
  inst.readyUrls = [`http://localhost:${port}`];
  inst.detectedPorts = [port];
  upsertSession({ projectId, lastPort: port });
  notifyRunningState();
}

function sendLaunchProcessExited(payload: {
  projectId: string;
  projectName: string;
  exitCode: number;
  instanceId: string;
  rootCause: ReturnType<typeof detectRootCause>;
}): void {
  const win = getMainWindow();
  if (!win || win.isDestroyed()) return;
  win.webContents.send("launch:processExited", {
    projectId: payload.projectId,
    projectName: payload.projectName,
    exitCode: payload.exitCode,
    instanceId: payload.instanceId,
    ...(payload.rootCause ? { rootCauseHint: payload.rootCause } : {}),
  });
  try {
    if (Notification.isSupported()) {
      const body = payload.rootCause
        ? `${payload.projectName}: ${payload.rootCause.headline}`
        : `${payload.projectName} stopped unexpectedly (exit code ${payload.exitCode})`;
      new Notification({ title: "runmyrepo", body }).show();
    }
  } catch {
    // ignore
  }
}

function finalizeFailedExit(params: {
  projectId: string;
  instanceId: string;
  exitedAt: string;
  tail: string;
  code: number;
  lastErrorFallback: string;
}): void {
  const rootCause = detectRootCause(params.tail);
  logger.info(
    "[LAUNCH-EXIT] project=%s instance=%s code=%s rootCause=%s tailBytes=%s tailPreview=%s",
    params.projectId,
    params.instanceId,
    params.code,
    rootCause ? `${rootCause.category}:${rootCause.service ?? "-"}` : "none",
    params.tail.length,
    JSON.stringify(params.tail.slice(-240)),
  );
  const truncated =
    params.tail.length > SESSION_ERROR_LOG_MAX_CHARS
      ? params.tail.slice(-SESSION_ERROR_LOG_MAX_CHARS)
      : params.tail || params.lastErrorFallback;
  const lastErrorForSession = rootCause
    ? enrichCrashWithRootCause(rootCause)
    : truncated;
  const inst = RUNNING.get(params.instanceId);
  if (inst && rootCause) {
    inst.lastError = lastErrorForSession;
    notifyRunningState();
  }
  upsertSession({
    projectId: params.projectId,
    lastStoppedAt: params.exitedAt,
    lastStatus: "error",
    lastError: lastErrorForSession,
  });
  const proj = getProject(params.projectId);
  sendLaunchProcessExited({
    projectId: params.projectId,
    projectName: proj?.name ?? params.projectId,
    exitCode: params.code,
    instanceId: params.instanceId,
    rootCause,
  });
}

/** All instances (including stopped) for UI to show log and status. */
function listAllInstances(): RunningInstance[] {
  return Array.from(RUNNING.values());
}

function getProfile(
  projectId: string,
  launchProfileId: string,
): LaunchProfile | null {
  const profiles = listLaunchProfiles(projectId);
  return profiles.find((p) => p.id === launchProfileId) ?? null;
}

/** Read scripts from package.json if present. Returns null if no package.json or invalid. */
async function getPackageJsonScripts(
  cwd: string,
): Promise<Record<string, string> | null> {
  const pkgPath = path.join(cwd, "package.json");
  try {
    await fs.promises.access(pkgPath);
    const raw = await fs.promises.readFile(pkgPath, "utf8");
    const pkg = JSON.parse(raw) as { scripts?: Record<string, string> };
    return pkg?.scripts && typeof pkg.scripts === "object" ? pkg.scripts : null;
  } catch {
    return null;
  }
}

function savePids(): void {
  try {
    const pids = Array.from(RUNNING.values())
      .filter(
        (i) => (i.status === "running" || i.status === "starting") && i.pid > 0,
      )
      .map((i) => ({
        pid: i.pid,
        port: i.detectedPorts[0] ?? null,
        creationTime: PROCESS_CREATION_TIMES.get(i.pid) ?? null,
        projectId: i.projectId,
      }));
    fs.writeFileSync(PID_FILE, JSON.stringify(pids), "utf-8");
  } catch (e) {
    logger.warn("savePids failed", e);
  }
}

export function cleanOrphans(): void {
  if (!fs.existsSync(PID_FILE)) return;
  try {
    const raw = fs.readFileSync(PID_FILE, "utf-8");
    const pids = JSON.parse(raw) as Array<{
      pid?: number;
      port?: number | null;
      creationTime?: string | null;
    }>;
    for (const item of pids) {
      const pid = item?.pid;
      if (!pid || pid <= 0) continue;
      const port = item?.port;
      try {
        process.kill(pid, 0);
        if (process.platform === "win32") {
          const ownsRecordedPort = Boolean(port && getPidUsingPortSync(port) === pid);
          const creationTimeMatches = Boolean(
            item.creationTime &&
              getWindowsProcessCreationTimeSync(pid) === item.creationTime,
          );
          if (!ownsRecordedPort && !creationTimeMatches) {
            logger.warn("Skipping stale orphan PID; process identity no longer matches", {
              pid,
              port,
              hasCreationTime: Boolean(item.creationTime),
            });
            continue;
          }
          execSync(`taskkill /T /F /PID ${pid}`, {
            windowsHide: true,
            timeout: 5000,
          });
        } else {
          const ownsRecordedPort = Boolean(
            port && getPidUsingPortSync(port) === pid,
          );
          if (!ownsRecordedPort) {
            logger.warn(
              "Skipping stale orphan PID; process no longer owns recorded port",
              { pid, port },
            );
            continue;
          }
          try {
            process.kill(-pid, "SIGTERM");
          } catch {
            try {
              process.kill(pid, "SIGTERM");
            } catch {
              /* already dead or inaccessible */
            }
          }
        }
        logger.info("Killed orphan process", pid);
      } catch {
        // Already dead or inaccessible.
      }
    }
    fs.unlinkSync(PID_FILE);
  } catch {
    // Ignore corrupted file.
  }
}

/**
 * Prefer a project's Java build-tool wrapper (mvnw / gradlew) over a globally-installed
 * `mvn`/`gradle`. The wrapper bootstraps its own toolchain, so a user without a global Maven
 * (or the wrong version) can still launch. Returns the absolute wrapper path, or null when no
 * wrapper exists in `cwd` (caller then falls back to the original command).
 *
 * Covers README-derived profiles that hardcode `mvn spring-boot:run`; the detector already
 * prefers the wrapper itself, but README extraction does not.
 */
function resolveJavaWrapperCommand(cmdRaw: string, cwd: string): string | null {
  const base = path
    .basename(cmdRaw)
    .replace(/^\.[\\/]/, "")
    .replace(/\.(cmd|bat)$/i, "")
    .toLowerCase();
  const isWin = process.platform === "win32";
  if (base === "mvn" || base === "mvnw") {
    const wrapper = path.join(cwd, isWin ? "mvnw.cmd" : "mvnw");
    return fs.existsSync(wrapper) ? wrapper : null;
  }
  if (base === "gradle" || base === "gradlew") {
    const wrapper = path.join(cwd, isWin ? "gradlew.bat" : "gradlew");
    return fs.existsSync(wrapper) ? wrapper : null;
  }
  return null;
}

/**
 * Resolve the executable for spawn().
 * For npm/pnpm/yarn, prefer the lockfile’s package manager and a project-local binary.
 * For mvn/gradle, prefer the project's mvnw/gradlew wrapper when present.
 * For anything else (python, dotnet, go, …), return the profile command unchanged — never substitute npm.
 */
function resolveCommand(profile: LaunchProfile, cwd: string): string {
  const cmdRaw = profile.command ?? "npm";
  const cmd = cmdRaw.toLowerCase();

  if (!["pnpm", "npm", "yarn", "npx"].includes(cmd)) {
    return resolveJavaWrapperCommand(cmdRaw, cwd) ?? cmdRaw;
  }

  let name = cmdRaw;
  if (cmd === "npm" || cmd === "pnpm" || cmd === "yarn") {
    const hasPnpm = fs.existsSync(path.join(cwd, "pnpm-lock.yaml"));
    const hasYarn = fs.existsSync(path.join(cwd, "yarn.lock"));
    name = hasPnpm ? "pnpm" : hasYarn ? "yarn" : "npm";
  }

  const binDir = path.join(cwd, "node_modules", ".bin");
  if (name === "pnpm") {
    const local = path.join(
      binDir,
      process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    );
    if (fs.existsSync(local)) return local;
  }
  if (name === "yarn") {
    const local = path.join(
      binDir,
      process.platform === "win32" ? "yarn.cmd" : "yarn",
    );
    if (fs.existsSync(local)) return local;
  }
  return name;
}

function projectDeclaresOwnPackageManager(projectRoot: string): boolean {
  try {
    const raw = fs.readFileSync(path.join(projectRoot, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { packageManager?: unknown };
    return (
      typeof parsed.packageManager === "string" &&
      parsed.packageManager.trim().length > 0
    );
  } catch {
    return false;
  }
}

function getDeclaredPackageManagerVersion(
  projectRoot: string,
  pm: "pnpm" | "yarn",
): string {
  try {
    const raw = fs.readFileSync(path.join(projectRoot, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { packageManager?: unknown };
    const value =
      typeof parsed.packageManager === "string" ? parsed.packageManager : "";
    const match = new RegExp(`^${pm}@([^+\\s]+)`, "i").exec(value.trim());
    return match?.[1] && /^[\w.-]+$/.test(match[1]) ? match[1] : "latest";
  } catch {
    return "latest";
  }
}

function upsertFlag(args: string[], flag: string, value: string): string[] {
  const idx = args.findIndex((a) => a === flag);
  if (idx >= 0) {
    const next = args[idx + 1];
    if (next != null) {
      const copy = [...args];
      copy[idx + 1] = value;
      return copy;
    }
    return [...args, value];
  }
  return [...args, flag, value];
}

function ensurePnpmIgnoresParentWorkspace(
  args: string[],
  projectRoot: string,
): string[] {
  if (args.includes("--ignore-workspace")) return args;
  const wsYaml = path.join(projectRoot, "pnpm-workspace.yaml");
  const wsYml = path.join(projectRoot, "pnpm-workspace.yml");
  if (fs.existsSync(wsYaml) || fs.existsSync(wsYml)) {
    return args;
  }
  return ["--ignore-workspace", ...args];
}

function applyPythonPortArgs(args: string[], port: number): string[] {
  // Django: manage.py runserver [addr:port]
  const manageIdx = args.findIndex((a) => a.endsWith("manage.py"));
  const runserverIdx = args.findIndex((a) => a === "runserver");
  if (manageIdx >= 0 && runserverIdx >= 0) {
    const addrIdx = runserverIdx + 1;
    const addr = args[addrIdx];
    const target = `0.0.0.0:${port}`;
    if (addr && addr.includes(":")) {
      const copy = [...args];
      copy[addrIdx] = target;
      return copy;
    }
    return [...args, target];
  }

  // Uvicorn: python -m uvicorn ... --port N
  if (args.includes("uvicorn")) {
    let out = args;
    out = upsertFlag(out, "--port", String(port));
    out = upsertFlag(out, "--host", "127.0.0.1");
    return out;
  }

  // Flask CLI: python -m flask ... run --host ... --port ...
  const flaskRunIdx = args.findIndex((a) => a === "run");
  if (args.includes("flask") && flaskRunIdx >= 0) {
    let out = args;
    out = upsertFlag(out, "--port", String(port));
    out = upsertFlag(out, "--host", "127.0.0.1");
    return out;
  }

  // Fallback: PORT env may work for some frameworks
  return args;
}

function normalizeFrameworkKey(
  framework: string | null | undefined,
): string | null {
  if (!framework) return null;
  const k = framework.toLowerCase();
  if (k.includes("next")) return "next";
  if (k.includes("nuxt")) return "nuxt";
  if (k.includes("remix")) return "remix";
  if (k.includes("vite")) return "vite";
  if (k.includes("astro")) return "astro";
  if (k.includes("storybook")) return "storybook";
  if (k.includes("react")) return "react";
  if (k.includes("svelte")) return "svelte";
  if (k.includes("vue")) return "vue";
  if (k.includes("express")) return "express";
  if (k.includes("fastify")) return "fastify";
  if (k.includes("fastapi")) return "fastapi";
  if (k.includes("flask")) return "flask";
  if (k.includes("django")) return "django";
  if (k.includes("streamlit")) return "streamlit";
  if (k.includes("gradio")) return "gradio";
  if (k.includes("spring")) return "spring";
  if (k.includes("quarkus")) return "quarkus";
  if (k.includes("micronaut")) return "micronaut";
  if (k.includes("jakarta")) return "jakarta";
  if (k.includes("ktor")) return "ktor";
  if (k.includes("rails")) return "rails";
  if (k.includes("sinatra")) return "sinatra";
  if (k.includes("hanami")) return "hanami";
  if (k.includes("ruby")) return "ruby";
  if (k.includes("gatsby")) return "react";
  if (k.includes("turborepo") || k === "turbo") return "turborepo";
  if (k === "nx") return "nx";
  return k || null;
}

function getFallbackPortsForFramework(frameworkKey: string | null): number[] {
  const orderedUnknown = [3000, 8080, 5173, 8000, 4200, 5000, 8501, 4000, 7860];
  if (frameworkKey && DEFAULT_PORTS[frameworkKey])
    return DEFAULT_PORTS[frameworkKey] ?? orderedUnknown;
  return orderedUnknown;
}

/**
 * bun installs to `~/.bun/bin` (Windows: `%USERPROFILE%\.bun\bin`) and adds it
 * to the *user* PATH — but a packaged Electron app spawns children with the PATH
 * snapshot it inherited at launch, which often predates that entry. Result:
 * `bun run dev` (or any script that shells out to `bun`) fails with
 * "'bun' is not recognized". Mirror the cargo/uv resolvers: return bun's bin dir
 * so the launch path can prepend it.
 */
function bunBinDirIfPresent(): string | null {
  const home = process.env.USERPROFILE || process.env.HOME;
  if (!home) return null;
  const binDir = path.join(home, ".bun", "bin");
  const exe = path.join(binDir, process.platform === "win32" ? "bun.exe" : "bun");
  return fs.existsSync(exe) ? binDir : null;
}

/** A bun project is one with a bun lockfile committed at its root. */
function isBunProject(cwd: string): boolean {
  return (
    fs.existsSync(path.join(cwd, "bun.lock")) ||
    fs.existsSync(path.join(cwd, "bun.lockb"))
  );
}

/** Windows spawn uses ComSpec from env — never trust .env/profile overrides; resolve cmd.exe from SystemRoot. */
function ensureWindowsSpawnEnv(env: NodeJS.ProcessEnv): void {
  if (process.platform !== "win32") return;
  const systemRoot =
    process.env.SystemRoot || process.env.windir || "C:\\Windows";
  const sys32 = path.join(systemRoot, "System32");
  const cmdPath = path.join(sys32, "cmd.exe");
  if (fs.existsSync(cmdPath)) {
    env.ComSpec = cmdPath;
    env.COMSPEC = cmdPath;
  } else {
    const sysnative = path.join(systemRoot, "Sysnative", "cmd.exe");
    if (fs.existsSync(sysnative)) {
      env.ComSpec = sysnative;
      env.COMSPEC = sysnative;
    }
  }
  const pathLower = (env.PATH ?? "").toLowerCase();
  if (!pathLower.includes("system32") && fs.existsSync(sys32)) {
    env.PATH = `${sys32};${env.PATH ?? ""}`;
  }
}

/**
 * On Windows, `python` is often missing from PATH while the `py` launcher works, or only a
 * WindowsApps store shim exists. Resolve a real interpreter before spawn.
 */
function rewriteWin32SystemPythonIfNeeded(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): { command: string; args: string[] } {
  if (process.platform !== "win32") return { command, args };
  const base = path
    .basename(command)
    .replace(/\.(exe|cmd)$/i, "")
    .toLowerCase();
  if (!["python", "python3"].includes(base)) return { command, args };

  const merged: NodeJS.ProcessEnv = { ...process.env, ...env };
  if (
    args.length >= 2 &&
    args[0] === "-m" &&
    args[1].toLowerCase() === "uv"
  ) {
    return rewriteWin32UvModuleSpawnArgs(args.slice(2), cwd, merged);
  }

  if (path.isAbsolute(command) && fs.existsSync(command)) {
    return { command, args };
  }

  try {
    const out = execSync("where.exe python", {
      encoding: "utf8",
      cwd,
      env: merged,
      windowsHide: true,
      timeout: 8000,
    });
    const lines = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((l) => l.length > 0 && !/^INFO:/i.test(l));
    for (const candidate of lines) {
      if (
        fs.existsSync(candidate) &&
        !candidate.toLowerCase().includes("windowsapps")
      ) {
        return { command: candidate, args };
      }
    }
  } catch {
    /* no python on PATH */
  }

  try {
    execSync("py -3 --version", {
      encoding: "utf8",
      cwd,
      env: merged,
      windowsHide: true,
      timeout: 8000,
    });
    const pyLauncher = path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "py.exe",
    );
    if (fs.existsSync(pyLauncher)) {
      return { command: pyLauncher, args: ["-3", ...args] };
    }
    return { command: "py", args: ["-3", ...args] };
  } catch {
    /* py launcher missing */
  }

  return { command, args };
}

/** Strip one layer of wrapping quotes from spawn args (avoids cmd seeing literal `"--"` tokens). */
function normalizeSpawnArg(arg: string): string {
  const t = arg.trim();
  if (t.length >= 2) {
    if (
      (t.startsWith('"') && t.endsWith('"')) ||
      (t.startsWith("'") && t.endsWith("'"))
    ) {
      return t.slice(1, -1);
    }
  }
  return arg;
}

function commandSucceeds(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): boolean {
  try {
    execSync(command, {
      cwd,
      env,
      encoding: "utf8",
      timeout: 15_000,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function looksLikeCrash(text: string): boolean {
  const hasCrash = CRASH_PATTERNS.some((rx) => rx.test(text));
  if (!hasCrash) return false;
  const hasNoCrash = NOT_CRASH_PATTERNS.some((rx) => rx.test(text));
  return hasNoCrash ? false : true;
}

function isYarnV1At(cwd: string): boolean {
  try {
    const v = execSync("yarn --version", {
      cwd,
      encoding: "utf8",
      timeout: 8000,
      shell:
        process.platform === "win32"
          ? (process.env.ComSpec ?? "cmd.exe")
          : "/bin/sh",
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, PWD: cwd },
    }).trim();
    const major = parseInt((v.split(".")[0] ?? "").trim(), 10);
    return major === 0 || major === 1;
  } catch {
    return false;
  }
}

export interface StartOptions {
  portConflictResolution?: "kill_process" | "next_port";
  /** Internal: number of times we've restarted after bind / port-unavailable failures (capped). */
  portBindRetryCount?: number;
  /** Internal: at most one alternate launch profile retry per user start. */
  alreadyTriedProfileFallback?: boolean;
  /** Internal: prior instance id — append a fallback note to its log before clearing the new attempt log. */
  fallbackFromInstanceId?: string;
  /** Do not assign these ports (e.g. user picked "next port" after a conflict, or retry after bind failure). */
  portsToAvoid?: number[];
}

function profileCommandKey(p: LaunchProfile): string {
  return `${p.command ?? ""}\0${(p.args ?? []).join("\0")}\0${p.workingDirectory ?? "."}\0${JSON.stringify(p.env ?? {})}`;
}

function isDockerLaunchProfile(p: LaunchProfile): boolean {
  const cmd = path
    .basename(p.command ?? "")
    .replace(/\.exe$/i, "")
    .replace(/\.cmd$/i, "")
    .toLowerCase();
  return cmd === "docker";
}

function isDockerAvailable(cwd: string, env: NodeJS.ProcessEnv): boolean {
  return (
    commandSucceeds("docker --version", cwd, env) &&
    commandSucceeds("docker compose version", cwd, env)
  );
}

function pickNextLaunchProfile(
  projectId: string,
  currentId: string,
): LaunchProfile | null {
  const all = listLaunchProfiles(projectId);
  if (all.length < 2) return null;
  const current = all.find((p) => p.id === currentId);
  if (!current) return null;
  const curKey = profileCommandKey(current);
  const project = getProject(projectId);
  const projectPath = project?.path ?? process.cwd();
  const dockerAvailable = isDockerAvailable(projectPath, {
    ...process.env,
    PWD: projectPath,
  });
  const canUseProfile = (p: LaunchProfile) =>
    !isDockerLaunchProfile(p) || dockerAvailable;

  const readmeNext = all.find(
    (p) =>
      p.id !== currentId &&
      p.source === "readme" &&
      canUseProfile(p) &&
      profileCommandKey(p) !== curKey,
  );
  if (readmeNext) return readmeNext;

  const ordered = [...all].sort((a, b) => {
    if (a.isDefault && !b.isDefault) return -1;
    if (!a.isDefault && b.isDefault) return 1;
    return (a.name ?? "").localeCompare(b.name ?? "");
  });
  for (const p of ordered) {
    if (p.id === currentId) continue;
    if (!canUseProfile(p)) continue;
    if (profileCommandKey(p) !== curKey) return p;
  }
  return null;
}

function shouldTryAlternateLaunchProfile(logTail: string): boolean {
  const t = logTail.toLowerCase();
  if (/missing script:/i.test(logTail)) return true;
  if (/unknown command:/i.test(logTail)) return true;
  if (/to see a list of supported npm commands/i.test(t)) return true;
  if (/no module named ['"]?uvicorn['"]?/i.test(t)) return true;
  if (/could not import module/i.test(t)) return true;
  if (/err_pnpm_/i.test(logTail)) return true;
  if (/cannot find module/i.test(logTail)) return true;
  if (/no such file or directory/i.test(t)) return true;
  if (
    /npm err!/i.test(logTail) &&
    /enoent|not found|missing script|did not match any/i.test(t)
  )
    return true;
  return false;
}

/** Detect if log output indicates the app failed because the requested port was not available. */
function isPortUnavailableError(logText: string): boolean {
  const t = logText.toLowerCase();
  return (
    /port\s+\d+\s+(?:is\s+)?not\s+available/i.test(logText) ||
    /port\s+.*\s+not\s+available/i.test(logText) ||
    /eaddrinuse/i.test(t) ||
    /address already in use/i.test(t) ||
    /listen\s+eaddrinuse/i.test(t)
  );
}

/** Extract the port the child tried to bind when Node reports EADDRINUSE (e.g. :::3002). */
function parseInUsePortFromLog(logText: string): number | null {
  const t = logText;
  const nodeListen =
    /eaddrinuse:?\s*address already in use\s+[0-9.:a-f]*:(\d{2,5})/i.exec(t);
  if (nodeListen) {
    const n = parseInt(nodeListen[1]!, 10);
    if (n >= MIN_ASSIGNABLE_PORT && n <= MAX_ASSIGNABLE_PORT) return n;
  }
  const trail = /(?:^|[\s:])(?:::)?(\d{2,5})\s*$/m.exec(t);
  if (trail && /eaddrinuse/i.test(t)) {
    const n = parseInt(trail[1]!, 10);
    if (n >= MIN_ASSIGNABLE_PORT && n <= MAX_ASSIGNABLE_PORT) return n;
  }
  const npmStyle = /port\s+(\d{2,5})\s+(?:is\s+)?not\s+available/i.exec(t);
  if (npmStyle) {
    const n = parseInt(npmStyle[1]!, 10);
    if (n >= MIN_ASSIGNABLE_PORT && n <= MAX_ASSIGNABLE_PORT) return n;
  }
  return null;
}

function resolveContainedWorkingDirectory(
  projectPath: string,
  workingDirectory: string | null | undefined,
): string | null {
  const base = path.resolve(projectPath);
  const requested = workingDirectory?.trim() || ".";
  if (path.isAbsolute(requested)) return null;
  const resolved = path.resolve(base, requested);
  const relative = path.relative(base, resolved);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    return resolved;
  }
  return null;
}

export const processService = {
  async start(
    projectId: string,
    launchProfileId: string,
    options: StartOptions = {},
  ): Promise<StartResult> {
    const project = getProject(projectId);
    const profile = getProfile(projectId, launchProfileId);
    if (!project || !profile) {
      logger.warn(
        "Process start: project or profile not found",
        projectId,
        launchProfileId,
      );
      return {
        error: enrichProjectLaunchConfigError(
          "Could not start: this project or its launch profile was not found. Try selecting the project again or pick a different launch command.",
        ),
      };
    }
    if (project.status === "missing") {
      logger.warn("Process start: project path missing", projectId);
      return {
        error: enrichProjectLaunchConfigError(
          "Could not start: the project folder is missing on disk (it may have been moved or deleted).",
        ),
      };
    }
    const cwd = resolveContainedWorkingDirectory(
      project.path,
      profile.workingDirectory,
    );
    if (!cwd) {
      return {
        error: enrichProjectLaunchConfigError(
          "Could not start: the launch profile working directory must stay inside the project folder.",
        ),
      };
    }
    if (!fs.existsSync(cwd)) {
      logger.warn("Process start: project directory missing", cwd);
      return {
        error: enrichProjectPathMissingError(cwd),
      };
    }
    for (const [id, inst] of RUNNING) {
      if (
        inst.projectId === projectId &&
        (inst.status === "stopped" || inst.status === "failed")
      ) {
        RUNNING.delete(id);
        break;
      }
    }
    const activeForProject = [...RUNNING.values()].find(
      (i) =>
        i.projectId === projectId &&
        (i.status === "starting" || i.status === "running"),
    );
    if (activeForProject) {
      return { instanceId: activeForProject.id };
    }
    const launchRuntimeMode = inferLaunchRuntimeMode(project.type, profile);
    const reservedPorts = getAssignedPorts();
    const avoid = new Set(
      (options.portsToAvoid ?? []).filter(
        (p) => p >= MIN_ASSIGNABLE_PORT && p <= MAX_ASSIGNABLE_PORT,
      ),
    );
    avoid.add(HOST_APP_RENDERER_DEV_PORT);
    const rendererUrl = process.env.ELECTRON_RENDERER_URL?.trim();
    if (rendererUrl) {
      try {
        const n = parseInt(new URL(rendererUrl).port, 10);
        if (n >= MIN_ASSIGNABLE_PORT && n <= MAX_ASSIGNABLE_PORT) avoid.add(n);
      } catch {
        // ignore invalid URL
      }
    }

    try {
      let calcomApiProxyPort: number | null = null;
      const repoRoot = path.resolve(project.rootPath || project.path);
      if (launchRuntimeMode === "http") {
        const { usesEnvPort } = patchCalcomApiProxyListenIfNeeded(repoRoot);
        if (usesEnvPort) {
          // Cal.com api-proxy forwards to localhost:3003 and localhost:3004.
          // Never bind the proxy listener to one of its own upstream targets; that causes proxy loops (ENOBUFS).
          avoid.add(3003);
          avoid.add(3004);
          calcomApiProxyPort = await findAvailablePort(reservedPorts, avoid);
          if (calcomApiProxyPort == null) {
            return {
              error: enrichGenericUnknownError(
                "No free TCP port available for the API proxy listener.",
              ),
            };
          }
          reservedPorts.add(calcomApiProxyPort);
          avoid.add(calcomApiProxyPort);
        }
      }

      const setupPlan = await analyzeSetup(projectId);
      if (setupPlan) {
        const setupBlockReason = getLaunchBlockedReason(setupPlan);
        if (setupBlockReason) {
          logger.warn(
            "Process start blocked by setup plan",
            projectId,
            setupBlockReason,
          );
          return { error: enrichSetupBlockedLaunchError(setupBlockReason) };
        }
      }

      const validationMatrixPort = parseValidationMatrixHttpPort();
      let port: number | null = null;
      if (launchRuntimeMode === "http") {
        if (validationMatrixPort != null) {
          if (!(await isPortInUse(validationMatrixPort))) {
            port = validationMatrixPort;
            reservedPorts.add(port);
          } else {
            port = await findAvailablePort(
              reservedPorts,
              new Set([...avoid, validationMatrixPort]),
            );
          }
        } else {
          port = await findAvailablePort(reservedPorts, avoid);
        }
        if (port == null) {
          return {
            error: enrichGenericUnknownError(
              "No free TCP port available in range 3000-64999.",
            ),
          };
        }
      }
      const effectiveHttpPort =
        launchRuntimeMode === "http" ? (calcomApiProxyPort ?? port) : null;
      const id = instanceId();
      const env: NodeJS.ProcessEnv = { ...process.env };
      if (port != null) env.PORT = String(port);
      Object.assign(env, profile.env || {});
      env.PWD = cwd;
      const envFilePath = path.join(cwd, ".env");
      if (fs.existsSync(envFilePath)) {
        try {
          const envRaw = fs.readFileSync(envFilePath, "utf8");
          const parsedEnv: Record<string, string> = {};
          for (const rawLine of envRaw.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith("#")) continue;
            const eqIdx = line.indexOf("=");
            if (eqIdx <= 0) continue;
            const key = line.slice(0, eqIdx).trim();
            if (BLOCKED_ENV_FILE_KEYS.has(key.toUpperCase())) continue;
            let value = line.slice(eqIdx + 1).trim();
            if (
              (value.startsWith('"') && value.endsWith('"')) ||
              (value.startsWith("'") && value.endsWith("'"))
            ) {
              value = value.slice(1, -1);
            }
            parsedEnv[key] = value;
          }
          Object.assign(env, parsedEnv);
        } catch {
          // ignore .env parse failures
        }
      }

      const nodeBinDir = getRealNodeBinDir(cwd);
      if (
        nodeBinDir &&
        !(env.PATH ?? "").toLowerCase().includes(nodeBinDir.toLowerCase())
      ) {
        env.PATH = nodeBinDir + path.delimiter + (env.PATH || "");
      }
      // bun projects: ensure bun's bin dir is on PATH so `bun run dev` — and any
      // npm/pnpm script that internally shells out to `bun` — resolves it.
      if (isBunProject(cwd)) {
        const bunBin = bunBinDirIfPresent();
        if (
          bunBin &&
          !(env.PATH ?? "").toLowerCase().includes(bunBin.toLowerCase())
        ) {
          env.PATH = bunBin + path.delimiter + (env.PATH || "");
        }
        // Belt-and-suspenders for bun installed outside ~/.bun (scoop, npm -g):
        // pull in the persisted user login PATH, same as the python launch path.
        const aug = augmentPathWithWinLoginPath(env.PATH ?? env.Path ?? "");
        env.PATH = aug;
        if (env.Path != null) env.Path = aug;
      }
      if (!projectDeclaresOwnPackageManager(cwd)) {
        env.COREPACK_ENABLE_PROJECT_SPEC = "0";
      }
      env.npm_config_cache = path.join(cwd, ".runmyrepo", "npm-cache");

      const frameworkKey = normalizeFrameworkKey(project.framework ?? null);

      // npm/pnpm/yarn require "run" before script names (e.g. "pnpm run dev", not "pnpm dev")
      let args = profile.args ?? ["run", "dev"];
      const resolvedCommand = resolveCommand(profile, cwd);
      const cmdName = path
        .basename(resolvedCommand)
        .replace(/\.exe$/i, "")
        .replace(/\.cmd$/i, "")
        .toLowerCase();
      if (
        cmdName === "docker" &&
        !isDockerAvailable(cwd, { ...env, PWD: cwd })
      ) {
        return {
          error:
            "Docker is required for this launch profile, but `docker compose` is not available.",
        };
      }
      const isPackageManager = ["npm", "pnpm", "yarn", "bun"].includes(cmdName);
      if (cmdName === "pnpm") {
        args = ensurePnpmIgnoresParentWorkspace(args, cwd);
      }
      if (
        isPackageManager &&
        args[0] !== "run" &&
        (args[0] === "dev" || args[0] === "start")
      ) {
        args = ["run", ...args];
      }
      // If profile says "run start" but project has no "start" script, try alternatives silently (do not block launch)
      if (isPackageManager && args[0] === "run" && args[1]) {
        const scriptName = args[1];
        const scripts = await getPackageJsonScripts(cwd);
        if (scripts && !(scriptName in scripts)) {
          if (scriptName === "start" && scripts.dev) {
            args = ["run", "dev", ...args.slice(2)];
            logger.info(
              'Script "start" not found, using "dev" instead for',
              projectId,
            );
          } else if (scriptName === "start" && scripts.serve) {
            args = ["run", "serve", ...args.slice(2)];
            logger.info(
              'Script "start" not found, using "serve" instead for',
              projectId,
            );
          } else if (scriptName === "start" && scripts.develop) {
            args = ["run", "develop", ...args.slice(2)];
            logger.info(
              'Script "start" not found, using "develop" instead for',
              projectId,
            );
          }
          // If no alternative found, let npm/pnpm/yarn try anyway; they produce clear errors in stdout/stderr.
          // Do NOT return { error } here — that causes silent failures.
        }
      }
      // Pass --port through to the child dev server only when the bundler expects it on the CLI.
      // Next.js (incl. Turbopack) treats `next dev --turbopack -- --port N` as a directory path, not a port.
      // Remix and Nuxt honor PORT; unknown frameworks default to PORT-only to avoid breaking passthrough args.
      // Vite, Astro, and SvelteKit need `-- --port` after npm/pnpm/yarn so the flag reaches the dev server.
      const injectCliPortAfterPm =
        frameworkKey === "vite" ||
        frameworkKey === "astro" ||
        frameworkKey === "svelte";
      if (
        port != null &&
        injectCliPortAfterPm &&
        isPackageManager &&
        (args.includes("dev") ||
          args.includes("start") ||
          args.includes("serve") ||
          args.includes("develop"))
      ) {
        const portForward =
          cmdName === "yarn" && isYarnV1At(cwd)
            ? (["--port", String(port)] as const)
            : (["--", "--port", String(port)] as const);
        args = [...args, ...portForward];
      }

      // Python frameworks: ensure port flag is passed correctly
      const resolvedBase = path
        .basename(resolvedCommand)
        .replace(/\.exe$/i, "")
        .replace(/\.cmd$/i, "")
        .toLowerCase();
      if (resolvedBase === "python" || resolvedBase === "python3") {
        const aug = augmentPathWithWinLoginPath(env.PATH ?? env.Path ?? "");
        env.PATH = aug;
        env.Path = aug;
      }
      if (
        port != null &&
        (resolvedBase === "python" || resolvedBase === "python3")
      ) {
        args = applyPythonPortArgs(args, port);
      }

      // .NET web: bind Kestrel to our chosen http port
      if (resolvedBase === "dotnet") {
        // If the profile expects web ports, assume web app
        if (port != null && profile.expectedPorts?.length) {
          env.ASPNETCORE_URLS = `http://localhost:${port}`;
        }
      }

      // Python: activate .venv / venv if present.
      // Prefer an explicit interpreter path: on Unix libuv resolves the command before child PATH;
      // on Windows many installs only expose `py`, not `python`, so we also rewrite below.
      let spawnCommand = resolvedCommand;
      if (resolvedBase === "python" || resolvedBase === "python3") {
        const isWin = process.platform === "win32";
        for (const vDir of [".venv", "venv"]) {
          const binDir = path.join(cwd, vDir, isWin ? "Scripts" : "bin");
          if (fs.existsSync(binDir)) {
            env.VIRTUAL_ENV = path.join(cwd, vDir);
            env.PATH = binDir + path.delimiter + (env.PATH || "");
            if (isWin) {
              const pyExe = path.join(binDir, "python.exe");
              if (fs.existsSync(pyExe)) spawnCommand = pyExe;
            } else {
              const py3 = path.join(binDir, "python3");
              const py = path.join(binDir, "python");
              if (fs.existsSync(py3)) spawnCommand = py3;
              else if (fs.existsSync(py)) spawnCommand = py;
            }
            break;
          }
        }
        if (isWin) {
          const rw = rewriteWin32SystemPythonIfNeeded(
            spawnCommand,
            args,
            cwd,
            env,
          );
          spawnCommand = rw.command;
          args = rw.args;
        }
      }

      if (resolvedBase === "uv") {
        const isWin = process.platform === "win32";
        // So `uv run python …` (legacy saved profiles) finds `.venv\Scripts\python.exe`.
        for (const vDir of [".venv", "venv"]) {
          const binDir = path.join(cwd, vDir, isWin ? "Scripts" : "bin");
          if (fs.existsSync(binDir)) {
            env.PATH = binDir + path.delimiter + (env.PATH ?? "");
            break;
          }
        }
        if (isWin) {
          const merged: NodeJS.ProcessEnv = { ...process.env, ...env };
          const uvRw = rewriteWin32UvIfNeeded(spawnCommand, args, cwd, merged);
          spawnCommand = uvRw.command;
          args = uvRw.args;
        }
      }

      if (
        (cmdName === "pnpm" || cmdName === "yarn") &&
        !commandSucceeds(`${cmdName} --version`, cwd, env) &&
        commandSucceeds(`corepack ${cmdName} --version`, cwd, env)
      ) {
        args = [cmdName, ...args];
        spawnCommand = "corepack";
      } else if (
        (cmdName === "pnpm" || cmdName === "yarn") &&
        !commandSucceeds(`${cmdName} --version`, cwd, env)
      ) {
        args = [
          "--yes",
          `${cmdName}@${getDeclaredPackageManagerVersion(cwd, cmdName)}`,
          ...args,
        ];
        spawnCommand = "npx";
      }

      if (calcomApiProxyPort != null) {
        env.CALCOM_API_PROXY_PORT = String(calcomApiProxyPort);
      }

      // `.env` / profile env often set PORT; re-assert ours so the child binds a free port (retry may pick another).
      if (port != null && launchRuntimeMode === "http") {
        env.PORT = String(port);
      }

      const now = new Date().toISOString();
      const fullCommand = [spawnCommand, ...args].join(" ");

      upsertSession({
        projectId,
        lastStartedAt: now,
        lastStoppedAt: null,
        lastStatus: "running",
        lastPort: effectiveHttpPort,
        lastCommand: fullCommand,
        lastLaunchProfileId: launchProfileId,
        lastError: null,
        lastOpenedAt: now,
        lastPortConflictResolution: options.portConflictResolution ?? null,
      });

      if (
        options.fallbackFromInstanceId &&
        options.alreadyTriedProfileFallback
      ) {
        const cmd = [profile.command, ...(profile.args ?? [])]
          .filter(Boolean)
          .join(" ");
        appendLog(
          options.fallbackFromInstanceId,
          "stderr",
          `[runmyrepo] Previous launch profile exited; this log is from the prior attempt. Retrying with: ${cmd} (cwd ${profile.workingDirectory ?? "."})\n`,
        );
      }

      clearLog(id);
      const instance: RunningInstance = {
        id,
        projectId,
        launchProfileId,
        pid: 0,
        status: "starting",
        startedAt: now,
        exitedAt: null,
        exitCode: null,
        detectedPorts: effectiveHttpPort != null ? [effectiveHttpPort] : [],
        readyUrls:
          launchRuntimeMode === "http" && effectiveHttpPort != null
            ? [`http://localhost:${effectiveHttpPort}`]
            : [],
        runtimeMode: launchRuntimeMode,
        logFilePath: null,
        lastError: null,
      };
      RUNNING.set(id, instance);
      savePids();
      notifyRunningState();

      const spawnArgs = args.map((a) => normalizeSpawnArg(String(a)));
      logger.info(
        "[LAUNCH-SPAWN] project=%s profile=%s runtime=%s cwd=%s cmd=%s args=%s",
        projectId,
        profile.name ?? "(unnamed)",
        launchRuntimeMode,
        cwd,
        spawnCommand,
        JSON.stringify(spawnArgs),
      );
      logger.debug(
        "[LAUNCH-SPAWN] env PATH head=%s",
        (env.PATH ?? env.Path ?? "").slice(0, 400),
      );
      ensureWindowsSpawnEnv(env);
      if (
        launchRuntimeMode === "http" &&
        effectiveHttpPort != null &&
        options.portConflictResolution !== "next_port"
      ) {
        const occupant = await getPidUsingPort(effectiveHttpPort);
        if (occupant != null) {
          return { portConflict: { port: effectiveHttpPort, pid: occupant } };
        }
      }
      // Dev servers must not inherit Electron/validation NODE_OPTIONS (e.g. `--import` tsx loader);
      // that breaks Remix/Vite subprocess module resolution (ERR tsx register).
      if (
        !(
          profile.env != null &&
          Object.prototype.hasOwnProperty.call(profile.env, "NODE_OPTIONS")
        )
      ) {
        delete env.NODE_OPTIONS;
      }
      // Windows: shell must be true so pnpm/npm/yarn .cmd shims run (never use shell:false here).
      const child = spawn(spawnCommand, spawnArgs, {
        cwd,
        env,
        detached: process.platform !== "win32",
        shell: process.platform === "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
      PROCESSES.set(id, child);
      instance.pid = child.pid ?? 0;
      if (instance.pid > 0) {
        captureProcessCreationTime(id, instance.pid);
      }
      savePids();
      const portBindRetriesSoFar = options.portBindRetryCount ?? 0;

      child.stdout?.on("data", (chunk) => {
        const raw = chunk.toString();
        appendLog(id, "stdout", raw);
        logger.debug("[process stdout]", id, raw.slice(0, 200));
        const inst = RUNNING.get(id);
        if (inst && inst.status === "starting" && looksLikeCrash(raw)) {
          const errMsg =
            raw.trim().slice(-400) || "Process crashed during startup.";
          inst.lastError = errMsg;
          inst.diagnostics = diagnosticsFromMessage({
            stage: "launch",
            taxonomyCode: "PROCESS_START_FAILURE",
            message: errMsg,
            attempts: [fullCommand],
            nextAction:
              "Check logs or try another launch profile from the project menu.",
          });
          inst.status = "failed";
          inst.exitedAt = new Date().toISOString();
          upsertSession({
            projectId,
            lastStoppedAt: inst.exitedAt,
            lastStatus: "error",
            lastError: inst.lastError,
          });
          notifyRunningState();
          try {
            killChildProcessTree(child);
          } catch {
            // ignore
          }
        }
      });
      child.stderr?.on("data", (chunk) => {
        const raw = chunk.toString();
        appendLog(id, "stderr", raw);
        logger.debug("[process stderr]", id, raw.slice(0, 200));
        const inst = RUNNING.get(id);
        if (inst && inst.status === "starting" && looksLikeCrash(raw)) {
          const errMsg =
            raw.trim().slice(-400) || "Process crashed during startup.";
          inst.lastError = errMsg;
          inst.diagnostics = diagnosticsFromMessage({
            stage: "launch",
            taxonomyCode: "PROCESS_START_FAILURE",
            message: errMsg,
            attempts: [fullCommand],
            nextAction:
              "Check logs or try another launch profile from the project menu.",
          });
          inst.status = "failed";
          inst.exitedAt = new Date().toISOString();
          upsertSession({
            projectId,
            lastStoppedAt: inst.exitedAt,
            lastStatus: "error",
            lastError: inst.lastError,
          });
          notifyRunningState();
          try {
            killChildProcessTree(child);
          } catch {
            // ignore
          }
        }
      });

      if (launchRuntimeMode === "http" && effectiveHttpPort != null) {
        const probeStartAt = Date.now();
        const mergedProbe = mergeProbeConfig(
          frameworkKey,
          DEFAULT_PROBE_CONFIG,
        );
        const useStrictAssignedPortOnly = calcomApiProxyPort != null;
        const profileExpectedPorts = (profile.expectedPorts ?? []).filter(
          (p) =>
            p >= MIN_ASSIGNABLE_PORT &&
            p <= MAX_ASSIGNABLE_PORT &&
            p !== effectiveHttpPort,
        );
        const candidatePorts = [
          effectiveHttpPort,
          ...profileExpectedPorts,
          ...(useStrictAssignedPortOnly
            ? []
            : getFallbackPortsForFramework(frameworkKey).filter(
                (p) =>
                  p !== effectiveHttpPort && !profileExpectedPorts.includes(p),
              )),
        ];

        void (async () => {
          try {
            const inst = RUNNING.get(id);
            if (!inst || inst.status !== "starting") return;

            const stdoutDetected = await detectPortFromProcessOutput(child, {
              timeoutMs: 15_000,
            });
            // Cal.com api-proxy logs upstream targets (:3003/:3004) that are NOT its own listen port.
            // For this special flow, trust the assigned env-driven proxy port instead of stdout parse.
            if (stdoutDetected?.port && calcomApiProxyPort == null) {
              const detectedPort = stdoutDetected.port;
              logger.info(
                "Port detected from stdout parse:",
                detectedPort,
                "for",
                projectId,
              );
              inst.readyUrls = [`http://localhost:${detectedPort}`];
              inst.detectedPorts = [detectedPort];
              notifyRunningState();
              upsertSession({ projectId, lastPort: detectedPort });

              const remaining = Math.max(
                0,
                mergedProbe.maxWait - (Date.now() - probeStartAt),
              );
              const cfg: LaunchProbeConfig = {
                ...mergedProbe,
                port: detectedPort,
                probeSchedule: mergedProbe.probeSchedule,
                maxWait: remaining > 0 ? remaining : 0,
              };

              const probeRes = await progressiveProbe(cfg, child, {
                startAt: probeStartAt,
                maxWaitMs: remaining,
              });
              const ok = probeRes.success && probeRes.statusCode != null;
              if (ok) {
                inst.status = "running";
                inst.lastError = null;
                inst.readyUrls = [`http://localhost:${detectedPort}`];
                inst.detectedPorts = [detectedPort];
                upsertSession({ projectId, lastPort: detectedPort });
                notifyRunningState();
                scheduleReadinessCheck(id, detectedPort, mergedProbe.probePath);
                return;
              }
              if (probeRes.persistent5xx) {
                const cur = RUNNING.get(id);
                if (cur && cur.status === "starting") {
                  applyRunningDespitePersistent5xx(
                    cur,
                    detectedPort,
                    probeRes.statusCode,
                    projectId,
                  );
                }
                return;
              }
            }

            const elapsed = Date.now() - probeStartAt;
            const remaining = Math.max(0, mergedProbe.maxWait - elapsed);
            const cfg: LaunchProbeConfig = {
              ...mergedProbe,
              probeSchedule: mergedProbe.probeSchedule,
              maxWait: remaining,
            };

            const probeRes =
              useStrictAssignedPortOnly || candidatePorts.length <= 1
                ? await progressiveProbe(
                    { ...cfg, port: effectiveHttpPort },
                    child,
                    {
                      startAt: probeStartAt,
                      maxWaitMs: remaining,
                    },
                  )
                : await progressiveProbePorts(cfg, child, candidatePorts, {
                    startAt: probeStartAt,
                    maxWaitMs: remaining,
                    httpTimeoutMs: 2000,
                  });

            if (
              probeRes.success &&
              (useStrictAssignedPortOnly ||
                ("port" in probeRes && probeRes.port))
            ) {
              const detectedPort = useStrictAssignedPortOnly
                ? effectiveHttpPort
                : probeRes.port!;
              logger.info(
                "Port detected from progressive port probing:",
                detectedPort,
                "for",
                projectId,
              );
              inst.status = "running";
              inst.lastError = null;
              inst.readyUrls = [`http://localhost:${detectedPort}`];
              inst.detectedPorts = [detectedPort];
              upsertSession({ projectId, lastPort: detectedPort });
              notifyRunningState();
              scheduleReadinessCheck(id, detectedPort, mergedProbe.probePath);
              return;
            }

            if (probeRes.persistent5xx) {
              const cur = RUNNING.get(id);
              if (cur && cur.status === "starting") {
                const p =
                  "port" in probeRes && probeRes.port != null
                    ? probeRes.port
                    : effectiveHttpPort;
                applyRunningDespitePersistent5xx(
                  cur,
                  p,
                  probeRes.statusCode,
                  projectId,
                );
              }
              return;
            }

            const instFinal = RUNNING.get(id);
            if (instFinal && instFinal.status === "starting") {
              try {
                killChildProcessTree(child);
              } catch {
                // ignore
              }
              const probeSeconds = Math.round(mergedProbe.maxWait / 1000);
              instFinal.lastError =
                enrichLaunchProbeTimeoutMessage(probeSeconds);
              instFinal.diagnostics = diagnosticsFromMessage({
                stage: "runtime",
                taxonomyCode: "RUNTIME_READY_NOT_DETECTED",
                message: instFinal.lastError,
                attempts: [fullCommand],
                nextAction:
                  "Confirm the app bound to a port; try another launch profile or check firewall.",
              });
              instFinal.status = "failed";
              instFinal.exitedAt = new Date().toISOString();
              logService
                .getTail(id, 100)
                .then((tail) => {
                  const truncated =
                    tail.length > SESSION_ERROR_LOG_MAX_CHARS
                      ? tail.slice(-SESSION_ERROR_LOG_MAX_CHARS)
                      : tail || (instFinal.lastError ?? "");
                  upsertSession({
                    projectId,
                    lastStoppedAt: instFinal.exitedAt,
                    lastStatus: "error",
                    lastError: truncated,
                  });
                })
                .catch((e) => {
                  logger.warn("Failed to persist session error log", e);
                });
              notifyRunningState();
            }
          } catch (e) {
            logger.warn("Probe task failed", e);
          }
        })();
      } else {
        const readyDelayMs = launchRuntimeMode === "task" ? 1200 : 3000;
        setTimeout(() => {
          const inst = RUNNING.get(id);
          if (!inst || inst.status !== "starting") return;
          inst.status = "running";
          inst.lastError = null;
          notifyRunningState();
        }, readyDelayMs);
      }

      child.on("error", (err: NodeJS.ErrnoException) => {
        const friendly = enrichSpawnLaunchFailureMessage(
          toFriendlyLaunchError(err),
        );
        instance.status = "failed";
        instance.lastError = friendly;
        instance.diagnostics = diagnosticsFromMessage({
          stage: "launch",
          taxonomyCode: "PROCESS_START_FAILURE",
          message: friendly,
          attempts: [fullCommand],
          nextAction:
            "Verify the command is installed and the working directory exists.",
        });
        instance.exitedAt = new Date().toISOString();
        appendLog(id, "stderr", `Process error: ${err.message}`);
        PROCESSES.delete(id);
        if (instance.pid > 0) PROCESS_CREATION_TIMES.delete(instance.pid);
        savePids();
        notifyRunningState();
        const proj = getProject(projectId);
        const projectName = proj?.name ?? projectId;
        const win = getMainWindow();
        if (win && !win.isDestroyed()) {
          win.webContents.send("launch:processExited", {
            projectId,
            projectName,
            exitCode: -1,
            instanceId: id,
          });
        }
        try {
          if (Notification.isSupported()) {
            new Notification({
              title: "runmyrepo",
              body: `${projectName} stopped unexpectedly. ${friendly}`,
            }).show();
          }
        } catch {
          // ignore
        }
        // 4. On error: save truncated log into session
        logService
          .getTail(id, 100)
          .then((tail) => {
            const truncated =
              tail.length > SESSION_ERROR_LOG_MAX_CHARS
                ? tail.slice(-SESSION_ERROR_LOG_MAX_CHARS)
                : tail || err.message;
            upsertSession({
              projectId,
              lastStoppedAt: instance.exitedAt,
              lastStatus: "error",
              lastError: truncated,
            });
          })
          .catch((e) => {
            logger.warn("Failed to persist session error log", e);
          });
      });
      child.on("exit", (code, _signal) => {
        instance.status = instance.status === "failed" ? "failed" : "stopped";
        instance.exitedAt = new Date().toISOString();
        instance.exitCode = code;
        if (code !== 0 && code != null && !instance.lastError) {
          instance.lastError = enrichProcessExitedMessage(code);
        }
        const exitNote =
          code != null
            ? `Process exited with code ${code}.`
            : "Process exited.";
        appendLog(id, "stderr", exitNote);
        PROCESSES.delete(id);
        if (instance.pid > 0) PROCESS_CREATION_TIMES.delete(instance.pid);
        savePids();
        notifyRunningState();

        // If app failed because port was not available, retry with the next free PORT (see env.PORT re-assertion above).
        if (
          launchRuntimeMode === "http" &&
          code !== 0 &&
          code != null &&
          portBindRetriesSoFar < MAX_PORT_BIND_RETRIES
        ) {
          logService.getTail(id, 160).then((tail) => {
            if (tail && isPortUnavailableError(tail)) {
              const conflictPort = parseInUsePortFromLog(tail);
              const avoidList = [
                ...new Set<number>([
                  ...(options.portsToAvoid ?? []),
                  ...(effectiveHttpPort != null ? [effectiveHttpPort] : []),
                  ...(conflictPort != null ? [conflictPort] : []),
                ]),
              ];
              logger.info(
                "Port unavailable in logs; retrying with next assigned port",
                projectId,
                "avoid",
                avoidList,
                "attempt",
                portBindRetriesSoFar + 1,
              );
              setTimeout(() => {
                void processService.start(projectId, launchProfileId, {
                  portBindRetryCount: portBindRetriesSoFar + 1,
                  portsToAvoid: avoidList,
                  alreadyTriedProfileFallback:
                    options.alreadyTriedProfileFallback === true,
                });
              }, 400);
              return;
            }
            const currentProf = getProfile(projectId, launchProfileId);
            const nextProf = pickNextLaunchProfile(projectId, launchProfileId);
            const canTryProfileFallback =
              nextProf &&
              currentProf &&
              profileCommandKey(nextProf) !== profileCommandKey(currentProf) &&
              options.alreadyTriedProfileFallback !== true &&
              ((tail && shouldTryAlternateLaunchProfile(tail)) ||
                (nextProf.source === "readme" && code !== 0 && code != null));

            if (canTryProfileFallback && nextProf) {
              logger.info(
                nextProf.source === "readme"
                  ? "Launch profile fallback (README command)"
                  : "Launch profile fallback after log signature",
                nextProf.id,
              );
              if (nextProf.source === "readme") {
                const win = getMainWindow();
                if (win && !win.isDestroyed()) {
                  const cmd = [nextProf.command, ...(nextProf.args ?? [])]
                    .filter(Boolean)
                    .join(" ");
                  win.webContents.send("launch:readmeFallback", {
                    projectId,
                    message: `Default launch failed. Trying command from README.md: ${cmd}`,
                    profileName: nextProf.name,
                  });
                }
              }
              setTimeout(() => {
                void processService.start(projectId, nextProf.id, {
                  portBindRetryCount: 0,
                  portConflictResolution: options.portConflictResolution,
                  portsToAvoid: options.portsToAvoid,
                  alreadyTriedProfileFallback: true,
                  fallbackFromInstanceId: id,
                });
              }, 500);
              return;
            }
            finalizeFailedExit({
              projectId,
              instanceId: id,
              exitedAt: instance.exitedAt,
              tail: tail || "",
              code,
              lastErrorFallback: instance.lastError ?? "",
            });
          }).catch((e) => {
            logger.warn("Failed to read log tail after exit", e);
          });
        } else if (code !== 0 && code != null) {
          logService.getTail(id, 100).then((tail) => {
            finalizeFailedExit({
              projectId,
              instanceId: id,
              exitedAt: instance.exitedAt,
              tail: tail || "",
              code,
              lastErrorFallback: instance.lastError ?? "",
            });
          }).catch((e) => {
            logger.warn("Failed to read log tail after exit", e);
          });
        } else {
          // code === 0, or null (signal / no code). Null skips the branches above, so we would
          // otherwise never run log-based root-cause (e.g. Cal.com HPM ECONNREFUSED then exit).
          logService.getTail(id, 100).then((tail) => {
            const rootCause = detectRootCause(tail || "");
            const surfaceLogHint =
              rootCause != null && (code == null || code !== 0);
            if (surfaceLogHint) {
              finalizeFailedExit({
                projectId,
                instanceId: id,
                exitedAt: instance.exitedAt,
                tail: tail || "",
                code: code ?? -1,
                lastErrorFallback: instance.lastError ?? "",
              });
              return;
            }
            const lastStatus =
              instance.status === "failed" ? "error" : "stopped";
            upsertSession({
              projectId,
              lastStoppedAt: instance.exitedAt,
              lastStatus,
              lastError:
                instance.status === "failed"
                  ? (instance.lastError ?? null)
                  : null,
            });
          }).catch((e) => {
            logger.warn("Failed to read log tail after exit", e);
          });
        }
      });

      return { instanceId: id };
    } catch (e) {
      logger.warn("Process start failed", e);
      const msg = e instanceof Error ? e.message : String(e);
      return { error: enrichGenericUnknownError(msg) };
    }
  },

  async startWithResolution(
    projectId: string,
    launchProfileId: string,
    resolution: "kill" | "nextPort",
    portConflict: { port: number; pid: number | null },
  ): Promise<StartResult> {
    if (
      !Number.isInteger(portConflict.port) ||
      portConflict.port < MIN_ASSIGNABLE_PORT ||
      portConflict.port > MAX_ASSIGNABLE_PORT
    ) {
      return { error: "Invalid port in conflict resolution." };
    }
    if (resolution === "kill" && portConflict.pid != null) {
      if (!Number.isInteger(portConflict.pid) || portConflict.pid <= 0) {
        return { error: "Invalid process id in conflict resolution." };
      }
      const currentPid = await getPidUsingPort(portConflict.port);
      if (currentPid !== portConflict.pid) {
        return {
          error:
            "That port conflict changed. Try Run again or pick the next port.",
        };
      }
      await killProcess(portConflict.pid);
      await new Promise((r) => setTimeout(r, 500));
      return processService.start(projectId, launchProfileId, {
        portConflictResolution: "kill_process",
      });
    }
    return processService.start(projectId, launchProfileId, {
      portConflictResolution: "next_port",
      portsToAvoid: [portConflict.port],
    });
  },

  async stop(instanceId: string): Promise<void> {
    const child = PROCESSES.get(instanceId);
    const inst = RUNNING.get(instanceId);

    if (inst) {
      inst.status = "stopping";
      notifyRunningState();
    }

    const pid = child?.pid ?? inst?.pid;

    // Kill the entire process tree.
    if (pid && pid > 0 && process.platform === "win32") {
      try {
        // /T = kill entire process tree (cmd + npm + node + vite)
        // /F = force (no graceful shutdown prompt)
        await execAsync(`taskkill /T /F /PID ${pid}`, {
          windowsHide: true,
          timeout: 5000,
        });
      } catch {
        // Process may already be dead — that's fine
      }
    } else if (pid && pid > 0) {
      await killUnixProcessTree(pid);
    }

    PROCESSES.delete(instanceId);
    if (pid && pid > 0) PROCESS_CREATION_TIMES.delete(pid);
    savePids();

    // Wait up to 3 seconds for process to actually die
    if (pid && pid > 0) {
      for (let i = 0; i < 15; i++) {
        try {
          process.kill(pid, 0); // Check if still alive
          await new Promise((r) => setTimeout(r, 200));
        } catch {
          break; // Dead — good
        }
      }
    }

    const portsToRelease = inst?.detectedPorts?.filter(
      (p) => typeof p === "number" && p > 0 && p < 65536,
    );
    if (portsToRelease?.length) {
      for (const p of portsToRelease) {
        const freed = await waitUntilPortFree(p, 8_000);
        if (!freed && pid && pid > 0) {
          try {
            if (process.platform === "win32") {
              await execAsync(`taskkill /T /F /PID ${pid}`, {
                windowsHide: true,
                timeout: 5000,
              });
            } else {
              await killUnixProcessTree(pid);
            }
          } catch {
            /* ignore */
          }
          await waitUntilPortFree(p, 2_000);
        }
      }
    }

    // Ensure status is updated even if exit handler didn't fire
    if (inst && inst.status !== "stopped" && inst.status !== "failed") {
      inst.status = "stopped";
      inst.exitedAt = new Date().toISOString();
      savePids();
      notifyRunningState();
      upsertSession({
        projectId: inst.projectId,
        lastStoppedAt: inst.exitedAt,
        lastStatus: "stopped",
        lastError: null,
      });
    }
  },

  async stopAll(): Promise<void> {
    const ids = [...RUNNING.keys()];
    for (const id of ids) {
      try {
        await this.stop(id);
      } catch {
        // ignore
      }
    }
  },

  listRunning(): RunningInstance[] {
    return Array.from(RUNNING.values()).filter(
      (i) => i.status === "running" || i.status === "starting",
    );
  },

  listAll(): RunningInstance[] {
    return listAllInstances();
  },
};
