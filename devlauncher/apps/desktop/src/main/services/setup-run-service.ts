/**
 * Run a single automated setup step (npm install, pip install, etc.) with progress.
 * Also supports installing package manager prerequisites (Yarn, pnpm) via corepack or npm.
 */

import { spawn, execSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { getProject } from "./inventory-service.js";
import { getMainWindow } from "../window.js";
import { logger } from "../infra/logger.js";
import { rewriteWin32UvInstallCommandLine } from "../infra/resolve-uv-win32.js";
import {
  explainDotnetRestoreFailure,
  type DependencyStep,
  type PrerequisiteStep,
  type SetupPlan,
} from "@devlauncher/shared";
import {
  analyzeSetup,
  augmentPathWithWinLoginPath,
  buildPmToolPathEnv,
  invalidatePackageManagerVersionCaches,
  nodeModulesPresentForProject,
  prependRustToolBinsToPath,
  invalidateCargoResolverCache,
  isCargoVersionCheckPassing,
  projectTreeHasCargoTomlWithinDepth,
  resolveCargoExe,
  resolveCargoExeForInstallEnv,
} from "./setup-analysis-service.js";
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

/**
 * Cross-process file lock for corepack operations.
 *
 * Corepack has no internal mutex: concurrent `corepack enable` /
 * `corepack install` races corrupt the shared corepack home (e.g. multiple
 * workers rewriting the same `yarn.cmd` shim at once), which surfaces as
 * "pnpm is not ready" or a spurious YN0070 migration notice followed by a
 * non-zero exit. Serializing corepack calls at a filesystem granularity
 * eliminates the race for the validation runner and for any end-user who
 * happens to have two launch flows in flight at once.
 */
const COREPACK_LOCK_PATH = path.join(os.tmpdir(), "runmyrepo-corepack.lock");
const COREPACK_LOCK_TIMEOUT_MS = 120_000;
const COREPACK_LOCK_STALE_MS = 180_000;

/** CPU-friendly sync sleep. `Atomics.wait` on a private zero-valued Int32Array
 *  blocks the calling thread without spinning. */
function sleepSync(ms: number): void {
  if (ms <= 0) return;
  try {
    const buf = new SharedArrayBuffer(4);
    const view = new Int32Array(buf);
    Atomics.wait(view, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* fallback busy-sleep if Atomics.wait is unavailable */
    }
  }
}

function acquireCorepackLockSync(timeoutMs = COREPACK_LOCK_TIMEOUT_MS): boolean {
  const deadline = Date.now() + timeoutMs;
  const pollMs = 120;
  while (true) {
    try {
      const fd = fs.openSync(COREPACK_LOCK_PATH, "wx");
      try {
        fs.writeSync(fd, `${process.pid}\n${Date.now()}`);
      } finally {
        fs.closeSync(fd);
      }
      return true;
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err.code !== "EEXIST") return false;
      try {
        const st = fs.statSync(COREPACK_LOCK_PATH);
        if (Date.now() - st.mtimeMs > COREPACK_LOCK_STALE_MS) {
          try {
            fs.unlinkSync(COREPACK_LOCK_PATH);
          } catch {
            /* raced with another unlink */
          }
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > deadline) return false;
      sleepSync(pollMs);
    }
  }
}

function releaseCorepackLock(): void {
  try {
    fs.unlinkSync(COREPACK_LOCK_PATH);
  } catch {
    /* already gone */
  }
}

function withCorepackLockSync<T>(fn: () => T): T {
  const acquired = acquireCorepackLockSync();
  try {
    return fn();
  } finally {
    if (acquired) releaseCorepackLock();
  }
}

async function withCorepackLock<T>(fn: () => Promise<T>): Promise<T> {
  const acquired = acquireCorepackLockSync();
  try {
    return await fn();
  } finally {
    if (acquired) releaseCorepackLock();
  }
}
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
    let mergedPath = pm.PATH ?? pm.Path ?? base.PATH ?? base.Path ?? "";
    mergedPath = prependRustToolBinsToPath(mergedPath);
    const env: NodeJS.ProcessEnv = {
      ...base,
      PATH: mergedPath,
      Path: mergedPath,
    };
    // Corepack walks up ancestor directories looking for a `packageManager`
    // field; when a cloned project does not declare one, corepack will pick up
    // an unrelated ancestor (e.g. the IDE workspace) and refuse to run the
    // project's expected package manager. Disable ancestor-spec lookup in that
    // case so the system PM shim on PATH wins.
    if (!projectDeclaresOwnPackageManager(opts.pmToolProjectRoot)) {
      env.COREPACK_ENABLE_PROJECT_SPEC = "0";
    }
    return env;
  }
  const rawPath = process.env.PATH ?? process.env.Path ?? "";
  const mergedPath = prependRustToolBinsToPath(
    prependNodeBinToPath(
      process.platform === "win32" ? augmentPathWithWinLoginPath(rawPath) : rawPath,
    ),
  );
  return {
    ...base,
    PATH: mergedPath,
    Path: mergedPath,
  };
}

function projectDeclaresOwnPackageManager(projectRoot: string): boolean {
  try {
    const pkgPath = path.join(projectRoot, "package.json");
    const raw = fs.readFileSync(pkgPath, "utf-8");
    const parsed = JSON.parse(raw) as { packageManager?: unknown };
    return typeof parsed.packageManager === "string" && parsed.packageManager.length > 0;
  } catch {
    return false;
  }
}

function getDeclaredPackageManagerVersion(
  projectRoot: string,
  pm: "pnpm" | "yarn",
): string {
  try {
    const raw = fs.readFileSync(path.join(projectRoot, "package.json"), "utf-8");
    const parsed = JSON.parse(raw) as { packageManager?: unknown };
    const value =
      typeof parsed.packageManager === "string" ? parsed.packageManager : "";
    const match = new RegExp(`^${pm}@([^+\\s]+)`, "i").exec(value.trim());
    return match?.[1] && /^[\w.-]+$/.test(match[1]) ? match[1] : "latest";
  } catch {
    return "latest";
  }
}

function packageManagerNpxPrefix(projectRoot: string, pm: "pnpm" | "yarn"): string {
  return `npx --yes ${pm}@${getDeclaredPackageManagerVersion(projectRoot, pm)}`;
}

/**
 * Git for Windows bash — used as npm/pnpm `script-shell` on Windows so lifecycle
 * scripts (postinstall / prepare) run in a POSIX shell. Some tools (e.g. zx in
 * tsup onSuccess hooks, as in the Nextra monorepo) fail with "No quote function
 * is defined" when invoked from cmd.exe.
 */
/** npm postinstall may call cargo; Git Bash as script-shell breaks Windows cargo.cmd resolution. */
function projectLikelyUsesCargo(projectRoot: string): boolean {
  return projectTreeHasCargoTomlWithinDepth(projectRoot, 3);
}

type Win32CargoPathResult = {
  env: NodeJS.ProcessEnv;
  /** Resolved path to cargo.exe when found — used for cmd `set PATH=…` wrapper. */
  cargoExe: string | null;
};

/**
 * Resolve cargo.exe and prepend its directory to PATH. Also returns cargoExe for
 * {@link wrapWin32DepNodeInstallCommand} — npm workspaces sometimes spawn
 * grandchildren that do not inherit Node's env.PATH reliably on Windows.
 */
function ensureWin32CargoOnInstallPath(env: NodeJS.ProcessEnv): Win32CargoPathResult {
  if (process.platform !== "win32") return { env, cargoExe: null };
  const resolved = resolveCargoExe();
  if (!resolved.cargoExe) return { env, cargoExe: null };
  const pathStr = env.PATH ?? env.Path ?? "";
  const dir = path.dirname(resolved.cargoExe);
  const parts = pathStr.split(path.delimiter).filter(Boolean);
  let nextPath = pathStr;
  if (!parts.some((p) => p.toLowerCase() === dir.toLowerCase())) {
    nextPath = `${dir}${path.delimiter}${pathStr}`;
    logger.debug("[INSTALL] Prepended cargo dir from resolver:", dir);
  }
  const outEnv: NodeJS.ProcessEnv = {
    ...env,
    PATH: nextPath,
    Path: nextPath,
  };
  if (resolved.cargoHome) outEnv.CARGO_HOME = resolved.cargoHome;
  if (resolved.rustupHome) outEnv.RUSTUP_HOME = resolved.rustupHome;
  return { env: outEnv, cargoExe: resolved.cargoExe };
}

/**
 * Force PATH for the cmd session so every npm / node / postinstall child sees cargo.
 * Complements env.PATH — some npm workspace spawns drop inherited PATH on Windows.
 */
function wrapWin32DepNodeInstallCommand(
  installCommand: string,
  cargoExe: string | null,
): string {
  if (process.platform !== "win32" || !cargoExe) return installCommand;
  const dir = path.dirname(cargoExe);
  const escapedDir = dir.replace(/"/g, '""');
  const inner = installCommand.trim();
  return `set "PATH=${escapedDir};%PATH%" && ${inner}`;
}

function findGitBashExeWin32(): string | null {
  if (process.platform !== "win32") return null;
  const candidates: string[] = [
    process.env.PROGRAMFILES
      ? path.join(process.env.PROGRAMFILES, "Git", "bin", "bash.exe")
      : "",
    process.env["ProgramFiles(x86)"]
      ? path.join(process.env["ProgramFiles(x86)"], "Git", "bin", "bash.exe")
      : "",
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "Programs", "Git", "bin", "bash.exe")
      : "",
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      /* ignore */
    }
  }
  return null;
}

const SUB_COMMAND_TIMEOUT_MS = 120_000;

function runTrackedShellCommand(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  logInstanceId: string,
  timeoutMs: number,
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
        `Command timed out after ${timeoutMs / 1000}s: ${command}`,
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
      finish(1, `Timed out after ${timeoutMs / 1000}s`);
    }, timeoutMs);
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
    child.on("close", (code) => {
      finish(code ?? 1, stderr);
    });
  });
}

function runPnpmCommand(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  logInstanceId: string,
): Promise<{ code: number; stderr: string; stdout: string }> {
  return runTrackedShellCommand(
    command,
    cwd,
    env,
    logInstanceId,
    SUB_COMMAND_TIMEOUT_MS,
  );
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

/** One-shot pip retry: prefer wheels only (no sdist builds). */
function pipInstallWithOnlyBinaryFallback(installCommand: string): string | null {
  const trimmed = installCommand.trim();
  if (/--only-binary\s*=\s*:all:/i.test(trimmed)) return null;
  if (/^pip(\.exe)?\s+install\b/i.test(trimmed)) {
    return trimmed.replace(
      /^pip(\.exe)?\s+install\b/i,
      "$& --only-binary=:all: --prefer-binary",
    );
  }
  if (
    /^(?:python|py)(?:\.\d+)?(?:\.exe)?\s+-m\s+pip\s+install\b/i.test(trimmed)
  ) {
    return trimmed.replace(
      /^(?:python|py)(?:\.\d+)?(?:\.exe)?\s+-m\s+pip\s+install\b/i,
      "$& --only-binary=:all: --prefer-binary",
    );
  }
  return null;
}

/**
 * Extract package names that pip could not resolve because the pinned
 * `==version` has no matching distribution for the current Python version.
 * Matches messages like:
 *   ERROR: Could not find a version that satisfies the requirement psycopg2-binary==2.9.5 ...
 *   ERROR: No matching distribution found for psycopg2-binary==2.9.5
 */
function extractUnsatisfiablePinnedPackages(output: string): string[] {
  const names = new Set<string>();
  const pinnedReqRe = /([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*==\s*[0-9][^\s,;)]*/g;
  const linePatterns = [
    /Could not find a version that satisfies the requirement\s+([^\n]+)/gi,
    /No matching distribution found for\s+([^\n]+)/gi,
  ];
  for (const re of linePatterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(output)) !== null) {
      const fragment = match[1] ?? "";
      let inner: RegExpExecArray | null;
      pinnedReqRe.lastIndex = 0;
      while ((inner = pinnedReqRe.exec(fragment)) !== null) {
        const name = inner[1];
        if (name) names.add(name.toLowerCase());
      }
    }
  }
  return [...names];
}

/**
 * Rewrite `requirements.txt`-style content, stripping `==version` pins.
 * When `packageNamesToRelax` is non-empty, only those packages are relaxed.
 * When empty, ALL `==version` pins are relaxed (used when at least one pin
 * has no matching distribution, as a single sibling pin is often enough to
 * fail an otherwise-wheel-only install on new Python releases).
 * Preserves extras (e.g. `databases[postgresql]`), comments, and inline
 * comments. Returns `null` when no lines were relaxed.
 */
function relaxPinsInRequirements(
  requirementsContent: string,
  packageNamesToRelax: string[],
): string | null {
  const relaxSet = new Set(packageNamesToRelax.map((n) => n.toLowerCase()));
  const relaxAll = relaxSet.size === 0;
  let changed = false;
  const lines = requirementsContent.split(/\r?\n/).map((rawLine) => {
    const commentIdx = rawLine.indexOf("#");
    const code = commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine;
    const comment = commentIdx >= 0 ? rawLine.slice(commentIdx) : "";
    const nameMatch = code.match(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/);
    if (!nameMatch || !nameMatch[1]) return rawLine;
    const pkgName = nameMatch[1].toLowerCase();
    if (!relaxAll && !relaxSet.has(pkgName)) return rawLine;
    const relaxed = code.replace(/==\s*[0-9][^\s,;)]*/g, "");
    if (relaxed === code) return rawLine;
    changed = true;
    return `${relaxed.trimEnd()}${comment ? " " + comment : ""}`;
  });
  return changed ? lines.join("\n") : null;
}

/**
 * When a pip retry fails because pinned versions have no wheels for the host
 * Python, write a temporary relaxed requirements file in `cwd` and return the
 * pip command that installs from it (wheels-only). Returns `null` if we cannot
 * detect a pin-relaxable cause or the install command is not `-r <file>`.
 */
function buildRelaxedPinRequirementsCommand(
  installCommand: string,
  combinedOutput: string,
  cwd: string,
  mode: "targeted" | "all" = "targeted",
): { command: string; cleanup: () => void } | null {
  const packagesToRelax =
    mode === "all" ? [] : extractUnsatisfiablePinnedPackages(combinedOutput);
  if (mode === "targeted" && packagesToRelax.length === 0) return null;
  const reqFlagMatch = installCommand.match(
    /(?:^|\s)-r\s+(?:"([^"]+)"|'([^']+)'|(\S+))/,
  );
  if (!reqFlagMatch) return null;
  const reqFile =
    reqFlagMatch[1] ?? reqFlagMatch[2] ?? reqFlagMatch[3] ?? "requirements.txt";
  const reqAbs = path.isAbsolute(reqFile) ? reqFile : path.join(cwd, reqFile);
  let original: string;
  try {
    original = fs.readFileSync(reqAbs, "utf-8");
  } catch {
    return null;
  }
  const relaxed = relaxPinsInRequirements(original, packagesToRelax);
  if (!relaxed) return null;
  const tmpName = `.devlauncher-relaxed-requirements-${Date.now()}.txt`;
  const tmpPath = path.join(cwd, tmpName);
  try {
    fs.writeFileSync(tmpPath, relaxed, "utf-8");
  } catch {
    return null;
  }
  const withOnlyBinary =
    pipInstallWithOnlyBinaryFallback(installCommand) ?? installCommand;
  const newReqArg = /\s/.test(tmpName) ? `"${tmpName}"` : tmpName;
  const replaced = withOnlyBinary.replace(
    /(\s-r\s+)(?:"[^"]+"|'[^']+'|\S+)/,
    `$1${newReqArg}`,
  );
  return {
    command: replaced,
    cleanup: () => {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        /* ignore */
      }
    },
  };
}

function relaxVersionPinsInPyMetadata(
  content: string,
  packageNamesToRelax: string[],
): { text: string; changed: boolean } {
  const relaxAll = packageNamesToRelax.length === 0;
  const relaxSet = new Set(packageNamesToRelax.map((n) => n.toLowerCase()));
  let changed = false;
  const pinRe =
    /\b([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?==\s*([0-9][^\s,;)]*)/g;
  const next = content.replace(
    pinRe,
    (full, name: string, extras: string | undefined) => {
      const lower = String(name).toLowerCase();
      if (!relaxAll && !relaxSet.has(lower)) return full;
      changed = true;
      return `${name}${extras ?? ""}`;
    },
  );
  return { text: next, changed };
}

/**
 * Editable installs (`pip install -e .`) often read pins from pyproject.toml /
 * setup.cfg / setup.py. Relax `pkg==version` occurrences when requirements.txt
 * retry does not apply.
 */
function buildRelaxedEditableInstallCommand(
  installCommand: string,
  combinedOutput: string,
  cwd: string,
  mode: "targeted" | "all",
): { command: string; cleanup: () => void } | null {
  const t = installCommand.trim();
  if (!/\s-e\s+\.?\s*$/i.test(t)) return null;
  if (
    !/^pip(\.exe)?\s+install\b/i.test(t) &&
    !/^(?:python|py)(?:\.\d+)?(?:\.exe)?\s+-m\s+pip\s+install\b/i.test(t)
  ) {
    return null;
  }
  const packagesToRelax =
    mode === "all" ? [] : extractUnsatisfiablePinnedPackages(combinedOutput);
  if (mode === "targeted" && packagesToRelax.length === 0) return null;
  const candidates = ["pyproject.toml", "setup.cfg", "setup.py"];
  let metaPath: string | null = null;
  for (const f of candidates) {
    const p = path.join(cwd, f);
    if (fs.existsSync(p)) {
      metaPath = p;
      break;
    }
  }
  if (!metaPath) return null;
  let original: string;
  try {
    original = fs.readFileSync(metaPath, "utf8");
  } catch {
    return null;
  }
  const { text, changed } = relaxVersionPinsInPyMetadata(
    original,
    packagesToRelax,
  );
  if (!changed) return null;
  const backup = `${metaPath}.devlauncher-bak-${Date.now()}`;
  try {
    fs.copyFileSync(metaPath, backup);
    fs.writeFileSync(metaPath, text, "utf8");
  } catch {
    return null;
  }
  const pipCmd = pipInstallWithOnlyBinaryFallback(installCommand) ?? installCommand;
  return {
    command: pipCmd,
    cleanup: () => {
      try {
        if (fs.existsSync(backup)) {
          fs.copyFileSync(backup, metaPath);
          fs.unlinkSync(backup);
        }
      } catch {
        /* ignore */
      }
    },
  };
}

/**
 * Informational / progress markers that should NOT be surfaced as a failure
 * reason when a PM install exits non-zero. Picking e.g. Yarn Berry's
 * `➤ YN0070: Migrating from Yarn 1…` as the "error" is misleading — it is a
 * migration notice, not a failure. The real error is always on a later line
 * (or in the exit code with no stderr at all).
 *
 * Order matters: tests run top→bottom; the first match drops the line.
 */
const INFO_MARKER_PATTERNS: readonly RegExp[] = [
  // Yarn Berry / yarn 2+ progress + info:
  //   ➤ YN0000: · …
  //   ➤ YN0070: Migrating from Yarn 1; …
  //   ➤ YN0085: + lodash@…
  // The ✖ glyph marks actual errors → never drop lines containing it.
  /^\s*➤\s+YN/i,
  /YN0070:\s+Migrating from Yarn 1/i,
  // pnpm progress / warn / info stream (not fatal):
  //   Progress: resolved 123, reused 45, downloaded 0, added 0
  //   WARN  deprecated inflight@…
  //   .ign Ignored build scripts: …
  /^\s*Progress:\s/i,
  /^\s*(?:WARN|INFO|DEBUG|VERB)\b\s/,
  /^\s*\.ign\s/i,
  // npm noise:
  //   npm WARN deprecated …
  //   npm notice …
  /^\s*npm\s+(?:warn|notice|http|verbose|info)\b/i,
  // Bare glyph-only status lines that sometimes land first in stderr.
  /^\s*[·✓⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]+\s*$/,
  // pnpm workspace table output (stderr can surface WARN before a real ERR_* line):
  //   registry-template                        |  WARN  The field …
  /^\S+\s+\|\s+WARN\b/i,
  // pnpm informational scope line, not a failure reason:
  /^Scope:\s+all\s+\d+\s+workspace\s+projects\b/i,
];

function stripAnsi(text: string): string {
  return text.replace(
    // eslint-disable-next-line no-control-regex
    /\u001b\[[0-9;]*[A-Za-z]/g,
    "",
  );
}

function isInformationalMarkerLine(line: string): boolean {
  const plain = stripAnsi(line);
  if (/[✖×]/.test(plain)) return false;
  return INFO_MARKER_PATTERNS.some((re) => re.test(plain));
}

/**
 * Returns the first line of `text` that looks like a real error message.
 * Skips blank lines and informational markers. If the output contains *only*
 * informational lines (e.g. yarn's YN0070 migration notice followed by no
 * real error), returns `null` so callers can fall through to a more honest
 * fallback such as `Exit code ${code}` — surfacing an info line as the
 * "error message" misleads users.
 */
function firstMeaningfulLine(text: string): string | null {
  for (const rawLine of text.split("\n")) {
    const trimmed = stripAnsi(rawLine).trim();
    if (!trimmed) continue;
    if (isInformationalMarkerLine(trimmed)) continue;
    return trimmed;
  }
  return null;
}

/**
 * Prefer skipping Yarn/pnpm/npm progress noise. If *everything* in both
 * streams was informational (e.g. Yarn Berry only printed `➤ YN0070:
 * Migrating from Yarn 1…`) we deliberately return `null` so callers fall
 * through to `Exit code N` — surfacing an info line as the "error message"
 * misleads users into thinking `YN0070` itself is the failure.
 */
function firstMeaningfulInstallLine(stderr: string, stdout: string): string | null {
  return firstMeaningfulLine(stderr) ?? firstMeaningfulLine(stdout) ?? null;
}

function canWriteToDirectory(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Prevent pnpm from attaching to a parent workspace (e.g. validation harness root).
 * If the project already has `pnpm-workspace.yaml`, do **not** add `--ignore-workspace`:
 * pnpm would skip that file too and break catalog-based overrides (ERR_PNPM_CATALOG_IN_OVERRIDES).
 */
function ensurePnpmIgnoresParentWorkspace(
  command: string,
  projectRoot: string,
): string {
  if (!/^pnpm(?:\.cmd)?\b/i.test(command)) return command;
  if (/\s--ignore-workspace\b/i.test(command)) return command;
  const wsYaml = path.join(projectRoot, "pnpm-workspace.yaml");
  const wsYml = path.join(projectRoot, "pnpm-workspace.yml");
  if (fs.existsSync(wsYaml) || fs.existsSync(wsYml)) {
    return command;
  }
  return command.replace(/^pnpm(?:\.cmd)?\b/i, "$& --ignore-workspace");
}

function ensurePnpmFlag(command: string, flag: string): string {
  if (!/^pnpm(?:\.cmd)?\b/i.test(command)) return command;
  const escapedFlag = flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\s${escapedFlag}(?:\\s|$)`, "i").test(command)) {
    return command;
  }
  return command.replace(/^pnpm(?:\.cmd)?\b/i, `$& ${flag}`);
}

function installCommandWithIgnoredLifecycleScripts(
  command: string,
  packageManager?: string | null,
): string | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  if (/\s--ignore-scripts(?:\s|$)/i.test(trimmed)) return null;
  if (packageManager === "yarn") {
    if (/\s--mode=skip-builds(?:\s|$)/i.test(trimmed)) return null;
    return `${trimmed} --mode=skip-builds`;
  }
  return `${trimmed} --ignore-scripts`;
}

function isHuskyInstallFailure(output: string): boolean {
  return (
    /\bhusky(?:\.cmd)?\b/i.test(output) &&
    /(?:husky\s+install|not\s+recognized|command\s+not\s+found|not\s+a\s+git\s+repository|\.git\s+can't\s+be\s+found|failed)/i.test(
      output,
    )
  );
}

function pnpmRunnerCommand(cwd: string, projectRoot: string): string {
  return packageManagerRunnerPrefix("pnpm", cwd, projectRoot);
}

function ensurePnpmIgnoresMissingPnpmfile(
  command: string,
  projectRoot: string,
): string {
  if (!/^pnpm(?:\.cmd)?\b/i.test(command)) return command;
  const hookFiles = [".pnpmfile.cjs", ".pnpmfile.mjs", ".pnpmfile.js"];
  if (hookFiles.some((file) => fs.existsSync(path.join(projectRoot, file)))) {
    return command;
  }
  return ensurePnpmFlag(command, "--ignore-pnpmfile");
}

function isPnpmFrozenLockfileMismatch(output: string): boolean {
  return (
    /ERR_PNPM_FROZEN_LOCKFILE_WITH_OUTDATED_LOCKFILE/i.test(output) ||
    /ERR_PNPM_LOCKFILE_CONFIG_MISMATCH/i.test(output) ||
    /Cannot proceed with the frozen installation.*overrides/i.test(output) ||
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

function tryPmVersionViaWindowsShims(
  tool: "yarn" | "pnpm",
  cwd: string,
  pmToolProjectRoot: string,
): boolean {
  if (process.platform !== "win32") return false;
  const env = buildShellEnv(cwd, { pmToolProjectRoot });
  const candidates: string[] = [];
  const nodeDir = getRealNodeBinDir(pmToolProjectRoot);
  if (nodeDir) {
    candidates.push(path.join(nodeDir, `${tool}.cmd`));
    candidates.push(path.join(nodeDir, tool));
  }
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, "npm", `${tool}.cmd`));
  }
  candidates.push(path.join(os.homedir(), ".corepack", "bin", `${tool}.cmd`));
  for (const exe of candidates) {
    if (!fs.existsSync(exe)) continue;
    try {
      execSync(`"${exe}" --version`, {
        encoding: "utf8",
        timeout: 20_000,
        shell: true,
        cwd,
        env,
        stdio: ["ignore", "pipe", "ignore"],
      });
      return true;
    } catch {
      /* try next */
    }
  }
  return false;
}

function looksLikeYarnClassicLockfile(projectRoot: string): boolean {
  const lockPath = path.join(projectRoot, "yarn.lock");
  if (!fs.existsSync(lockPath)) return false;
  try {
    const head = fs.readFileSync(lockPath, "utf8").slice(0, 4000);
    if (/yarn lockfile v1/i.test(head)) return true;
    if (/^__metadata:\s*$/m.test(head)) return false;
    return !/__metadata:/m.test(head);
  } catch {
    return false;
  }
}

/**
 * Yarn v1 lockfiles + Corepack defaulting to Berry causes noisy migrations;
 * pin Yarn Classic before `yarn install`.
 */
function maybeActivateYarnClassic(projectRoot: string, cwd: string): void {
  if (!looksLikeYarnClassicLockfile(projectRoot)) return;
  try {
    withCorepackLockSync(() => {
      execSync("corepack prepare yarn@1.22.22 --activate", {
        encoding: "utf8",
        timeout: 120_000,
        shell: process.platform === "win32",
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: buildShellEnv(cwd, { pmToolProjectRoot: projectRoot }),
      });
    });
  } catch {
    /* best-effort */
  }
}

/**
 * Poll `pm --version` briefly after a corepack install. Corepack on Windows
 * writes shim files outside the lock we just released, and `fs.openSync(wx)`
 * only guards the lockfile itself — we still need to wait for the shims to
 * become executable before declaring success.
 */
function pollForPmAvailability(
  pm: "pnpm" | "yarn",
  cwd: string,
  pmToolProjectRoot: string,
  attempts = 12,
  intervalMs = 180,
): boolean {
  const checkCmd = `${pm} --version`;
  for (let i = 0; i < attempts; i++) {
    if (runCommandCheck(checkCmd, cwd, pmToolProjectRoot)) return true;
    if (tryPmVersionViaWindowsShims(pm, cwd, pmToolProjectRoot)) return true;
    if (i === attempts - 1) break;
    sleepSync(intervalMs);
  }
  return false;
}

function ensurePackageManagerAvailable(
  pm: "pnpm" | "yarn" | "bun",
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
  if (tryPmVersionViaWindowsShims(pm, cwd, envRoot)) {
    return { ok: true };
  }
  if (pm !== "bun" && runCommandCheck(`corepack ${pm} --version`, cwd, envRoot)) {
    return { ok: true };
  }
  if (
    pm !== "bun" &&
    runCommandCheck(
      `${packageManagerNpxPrefix(envRoot, pm)} --version`,
      cwd,
      envRoot,
      120_000,
    )
  ) {
    return { ok: true };
  }
  if (pm === "bun") {
    return {
      ok: false,
      message:
        "Please install Bun manually from https://bun.sh/docs/installation and restart your terminal.",
    };
  }
  if (runCommandCheck("corepack --version", cwd, envRoot)) {
    withCorepackLockSync(() => {
      // Re-check inside the lock: a sibling worker may have provisioned it
      // while we were waiting, making further corepack calls redundant.
      if (runCommandCheck(checkCmd, cwd, envRoot)) return;
      if (tryPmVersionViaWindowsShims(pm, cwd, envRoot)) return;
      runCommandCheck("corepack enable", envRoot, envRoot, 60_000);
      runCommandCheck("corepack install", envRoot, envRoot, 120_000);
      if (!runCommandCheck(checkCmd, cwd, envRoot)) {
        runCommandCheck(
          `corepack prepare ${pm}@latest --activate`,
          envRoot,
          envRoot,
          120_000,
        );
      }
    });
    // Corepack finishes writing shims asynchronously on some filesystems;
    // give them a short grace period before declaring failure. `bun` already
    // returned above, so `pm` here is narrowed to the corepack-managed set.
    if (pollForPmAvailability(pm as "pnpm" | "yarn", cwd, envRoot)) {
      return { ok: true };
    }
    if (runCommandCheck(`corepack ${pm} --version`, cwd, envRoot)) {
      return { ok: true };
    }
    if (
      runCommandCheck(
        `${packageManagerNpxPrefix(envRoot, pm)} --version`,
        cwd,
        envRoot,
        120_000,
      )
    ) {
      return { ok: true };
    }
    // Last automatic fallback: global npm install when corepack shims are
    // present but still not executable (common in parallel bootstrap windows).
    const globalInstallCmd =
      pm === "pnpm" ? "npm install -g pnpm" : "npm install -g yarn";
    if (
      runCommandCheck(globalInstallCmd, envRoot, envRoot, 120_000) &&
      (runCommandCheck(checkCmd, cwd, envRoot) ||
        tryPmVersionViaWindowsShims(pm as "pnpm" | "yarn", cwd, envRoot))
    ) {
      return { ok: true };
    }
    if (
      runCommandCheck("corepack --version", cwd, envRoot) ||
      runCommandCheck("npm --version", cwd, envRoot)
    ) {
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
    ok: runCommandCheck("npm --version", cwd, envRoot),
    message: runCommandCheck("npm --version", cwd, envRoot)
      ? undefined
      : pm === "pnpm"
        ? "Please install pnpm manually: npm i -g pnpm"
        : "Please install yarn manually: npm i -g yarn",
  };
}

function packageManagerRunnerPrefix(
  pm: "pnpm" | "yarn",
  cwd: string,
  pmToolProjectRoot: string,
): string {
  if (runCommandCheck(`${pm} --version`, cwd, pmToolProjectRoot)) return pm;
  if (runCommandCheck(`corepack ${pm} --version`, cwd, pmToolProjectRoot)) {
    return `corepack ${pm}`;
  }
  return packageManagerNpxPrefix(pmToolProjectRoot, pm);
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
  sendProgress: (
    message: string,
    extra?: { count?: number; total?: number | null },
  ) => void,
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
  errorCode?: "rust_cargo_missing";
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

function isBlockingRequiredPrerequisite(
  step: PrerequisiteStep,
  dependencyStepId?: string,
): boolean {
  if (step.isRequired === false) return false;
  if (step.status === "pass" || step.status === "warning") return false;
  // After clone succeeded, Git is not required for dependency installation.
  if (dependencyStepId === "dep_node" && step.id === "prereq_git") return false;
  // Node dependency installs can resolve pnpm/yarn through Corepack or an npx fallback.
  // Do not block the installable dependency step just because the PM shim is absent.
  if (
    dependencyStepId === "dep_node" &&
    (step.id === "prereq_pnpm" || step.id === "prereq_yarn")
  ) {
    return false;
  }
  return true;
}

/** True if all required prerequisites in the plan are passing. */
function allRequiredPrerequisitesPass(
  plan: SetupPlan,
  dependencyStepId?: string,
): boolean {
  return plan.steps
    .filter((s): s is PrerequisiteStep => s.kind === "prerequisite")
    .every((s) => !isBlockingRequiredPrerequisite(s, dependencyStepId));
}

async function verifyDependencyStepReady(
  projectId: string,
  projectPath: string,
  stepId: string,
  installOutput: string,
): Promise<string | null> {
  if (stepId === "dep_node") {
    await new Promise((r) => setTimeout(r, 800));
  }
  if (stepId === "dep_node" && !nodeModulesPresentForProject(projectPath)) {
    invalidateByKey(`setup:${projectId}`);
  }
  const refreshedPlan = await analyzeSetup(projectId);
  const refreshedStep = refreshedPlan
    ? getDependencyStep(refreshedPlan, stepId)
    : null;
  if (refreshedStep?.status === "pass") {
    return null;
  }
  if (stepId === "dep_node" && nodeModulesPresentForProject(projectPath)) {
    return null;
  }
  if (stepId === "dep_node" && !nodeModulesPresentForProject(projectPath)) {
    return "Install exited successfully, but node_modules was not detected afterwards.";
  }
  const detail = refreshedStep?.description?.trim();
  if (detail) return detail;
  const firstOutputLine = firstMeaningfulInstallLine(installOutput, "");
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
  if (stepId !== "prereq_flutter" && !step?.installCommand) {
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
        env: buildShellEnv(dir, { pmToolProjectRoot: project.path }),
      });
      return { success: true };
    } catch (e) {
      const err = e as { stderr?: string; message?: string };
      return { success: false, stderr: err.stderr ?? err.message };
    }
  };

  if (stepId === "prereq_flutter") {
    sendProgress("Checking Flutter SDK…");
    if (runSync("flutter --version").success) {
      return Promise.resolve({ success: true });
    }
    return Promise.resolve({
      success: false,
      errorMessage:
        "Flutter SDK not found. Install from https://docs.flutter.dev/get-started/install and ensure `flutter` is on PATH.",
    });
  }

  const verifyPmByDirectShims = (tool: "yarn" | "pnpm"): boolean => {
    if (process.platform !== "win32") return false;
    const env = buildShellEnv(project.path, {
      pmToolProjectRoot: project.path,
    });
    const candidates: string[] = [];
    const nodeDir = getRealNodeBinDir(project.path);
    if (nodeDir) {
      candidates.push(path.join(nodeDir, `${tool}.cmd`));
      candidates.push(path.join(nodeDir, tool));
    }
    if (process.env.APPDATA) {
      candidates.push(path.join(process.env.APPDATA, "npm", `${tool}.cmd`));
    }
    candidates.push(path.join(os.homedir(), ".corepack", "bin", `${tool}.cmd`));
    for (const exe of candidates) {
      if (!fs.existsSync(exe)) continue;
      try {
        execSync(`"${exe}" --version`, {
          encoding: "utf8",
          timeout: 20000,
          shell: true,
          cwd: project.path,
          env,
          stdio: ["ignore", "pipe", "ignore"],
        });
        return true;
      } catch {
        /* try next candidate */
      }
    }
    return false;
  };

  const verifyYarnOnPath = (): boolean => {
    void runSync("corepack enable");
    if (verifyPmByDirectShims("yarn")) return true;
    if (runSync("corepack yarn --version").success) return true;
    if (runSync("yarn --version").success) return true;
    if (process.platform === "win32" && runSync("yarn.cmd --version").success) {
      return true;
    }
    return false;
  };

  const verifyPnpmOnPath = (): boolean => {
    void runSync("corepack enable");
    if (verifyPmByDirectShims("pnpm")) return true;
    if (runSync("corepack pnpm --version").success) return true;
    if (runSync("pnpm --version").success) return true;
    if (process.platform === "win32" && runSync("pnpm.cmd --version").success) {
      return true;
    }
    return false;
  };

  if (stepId === "prereq_yarn") {
    sendProgress("Installing Yarn…");
    let ok = withCorepackLockSync(() => {
      if (verifyYarnOnPath()) return true;
      const enabled = runSync("corepack enable").success;
      if (!enabled) return false;
      return runSync("corepack install").success;
    });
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
    if (!verifyYarnOnPath()) {
      return Promise.resolve({
        success: false,
        errorMessage:
          'Yarn installed but not in PATH. Restart the terminal or use "View instructions".',
      });
    }
    invalidatePackageManagerVersionCaches();
    sendProgress("Yarn installed");
    return Promise.resolve({ success: true });
  }

  if (stepId === "prereq_pnpm") {
    sendProgress("Installing pnpm…");
    let ok = withCorepackLockSync(() => {
      if (verifyPnpmOnPath()) return true;
      const enabled = runSync("corepack enable").success;
      if (!enabled) return false;
      return runSync("corepack install").success;
    });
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
    if (!verifyPnpmOnPath()) {
      return Promise.resolve({
        success: false,
        errorMessage:
          'pnpm installed but not in PATH. Restart the terminal or use "View instructions".',
      });
    }
    invalidatePackageManagerVersionCaches();
    sendProgress("pnpm installed");
    return Promise.resolve({ success: true });
  }

  if (stepId === "prereq_bun") {
    sendProgress("Checking Bun…");
    let ok = runSync("bun --version").success;
    if (!ok) {
      ok = withCorepackLockSync(() => {
        if (runSync("bun --version").success) return true;
        const enabled = runSync("corepack enable").success;
        if (!enabled) return false;
        if (!runSync("corepack install").success) return false;
        return runSync("bun --version").success;
      });
    }
    if (!ok) {
      return Promise.resolve({
        success: false,
        errorMessage:
          'Could not detect Bun on PATH. Install Bun from https://bun.sh/docs/installation, then restart the terminal.',
      });
    }
    sendProgress("Bun detected");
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
        prerequisiteStep.id === "prereq_yarn" ||
        prerequisiteStep.id === "prereq_bun")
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
    if (allRequiredPrerequisitesPass(plan, stepId)) {
      logger.debug(
        '[STEP] Step was "waiting" but all prerequisites now pass — proceeding',
      );
      step.status = "fail";
    } else {
      const waitingPrereq = plan.steps.find(
        (s): s is PrerequisiteStep =>
          s.kind === "prerequisite" &&
          isBlockingRequiredPrerequisite(s, stepId),
      );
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

  if (!allRequiredPrerequisitesPass(plan, stepId)) {
    const firstFailing = plan.steps.find(
      (s): s is PrerequisiteStep =>
        s.kind === "prerequisite" &&
        isBlockingRequiredPrerequisite(s, stepId),
    );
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

  const cwd = resolveContainedWorkingDirectory(
    project.path,
    step.workingDirectory,
  );
  if (!cwd) {
    return Promise.resolve({
      success: false,
      errorMessage: `Working directory escapes project folder: ${step.workingDirectory}`,
    });
  }
  if (!fs.existsSync(cwd)) {
    return Promise.resolve({
      success: false,
      errorMessage: `Directory not found: ${step.workingDirectory}`,
    });
  }

  if (
    stepId === "dep_node" &&
    process.platform === "win32" &&
    projectTreeHasCargoTomlWithinDepth(project.path, 3)
  ) {
    // User may install Rust after a failed attempt; do not reuse a cached "not found" result.
    invalidateCargoResolverCache();
    if (!isCargoVersionCheckPassing(project.path)) {
      return Promise.resolve({
        success: false,
        errorCode: "rust_cargo_missing",
        errorMessage:
          "This project uses Rust (Cargo.toml found under the repo) but cargo could not be found on PATH. Install Rust (e.g. winget install Rustlang.Rustup), visit https://rustup.rs/, or set the Rust / cargo bin directory in Settings.",
      });
    }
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
    (step.packageManager === "pnpm" ||
      step.packageManager === "yarn" ||
      step.packageManager === "bun")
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
    // Pin Yarn Classic before `yarn --version` checks — otherwise Corepack may
    // still be on Berry during parallel workers and `ensurePackageManagerAvailable`
    // fails with "install yarn globally".
    if (packageManager === "yarn") {
      progress("Pinning Yarn Classic for lockfile v1 (before availability check)…");
      maybeActivateYarnClassic(project.path, cwd);
    }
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
        pmReady.message ?? `${packageManager} is required but not available.`;
      progress(msg);
      appendLog(projectId, "stderr", `${msg}\n`);
      return Promise.resolve({
        success: false,
        errorMessage: msg,
      });
    }
    if (packageManager === "yarn") {
      progress("Re-checking Yarn Classic pin…");
      maybeActivateYarnClassic(project.path, cwd);
    }
    progress(`${packageManager} ready`);
  }

  // Python: ensure .venv exists before pip install
  if (stepId === "dep_python") {
    const usesUv =
      step.packageManager === "uv" ||
      /^\s*uv\s+/.test(step.installCommand ?? "");
    const venvPath = path.join(project.path, ".venv");
    logger.info(
      "[SETUP-PY] project=%s cwd=%s usesUv=%s venvExists=%s pm=%s cmd=%s",
      projectId,
      project.path,
      usesUv,
      fs.existsSync(venvPath),
      step.packageManager ?? "(none)",
      step.installCommand ?? "(none)",
    );
    // `uv sync` creates and manages `.venv` itself — don't pre-create it with
    // system Python (which may also be missing on the user's PATH).
    if (!usesUv && !fs.existsSync(venvPath)) {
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
      let cargoExeForCmdWrap: string | null = null;
      // Always use the same PATH layout as PM version checks (node/corepack + ~/.cargo/bin + CARGO_HOME/bin).
      // npm-only installs previously skipped this and could miss cargo for postinstall scripts.
      const env = buildShellEnv(
        cwd,
        stepId === "dep_node" ? { pmToolProjectRoot: project.path } : undefined,
      );
      env.CI = "1";
      env.FORCE_COLOR = "0";
      env.NO_COLOR = "1";
      env.npm_config_yes = "true";
      if (stepId === "dep_node") {
        env.npm_config_cache = path.join(project.path, ".runmyrepo", "npm-cache");
      }
      // Skip Husky/git-hooks during catalog installs — hooks run from subpackages without .git (yarn workspaces).
      if (stepId === "dep_node") {
        env.HUSKY = "0";
        env.HUSKY_SKIP_INSTALL = "1";
        if (process.platform === "win32") {
          const cargoProject = projectLikelyUsesCargo(project.path);
          if (cargoProject) {
            logger.debug(
              "[INSTALL] Skipping Git Bash as npm script-shell (Cargo/Rust in tree — use cmd so cargo resolves)",
            );
          } else {
            const bashExe = findGitBashExeWin32();
            if (bashExe) {
              env.npm_config_script_shell = bashExe;
              logger.debug(
                "[INSTALL] Using Git Bash as script-shell for lifecycle scripts:",
                bashExe,
              );
            }
          }
        }
      }
      if (step.packageManager === "npm" && stepId === "dep_node") {
        env.npm_config_legacy_peer_deps = "true";
      }
      if (step.packageManager === "pnpm" && stepId === "dep_node") {
        installCommand = ensurePnpmIgnoresParentWorkspace(
          installCommand,
          project.path,
        );
        installCommand = ensurePnpmIgnoresMissingPnpmfile(
          installCommand,
          project.path,
        );
        env.npm_config_auto_install_peers = "true";
        const pnpmVersion = getPnpmVersionInfo(cwd, project.path);
        ensurePnpmNpmrc(cwd, pnpmVersion);
        if (!/--config\.confirmModulesPurge=false/.test(installCommand)) {
          installCommand = `${installCommand} --config.confirmModulesPurge=false`;
        }
      }
      if (
        stepId === "dep_node" &&
        (step.packageManager === "pnpm" || step.packageManager === "yarn") &&
        new RegExp(`^${step.packageManager}(?:\\.cmd)?\\b`, "i").test(
          installCommand,
        )
      ) {
        const runnerPrefix = packageManagerRunnerPrefix(
          step.packageManager,
          cwd,
          project.path,
        );
        installCommand = installCommand.replace(
          new RegExp(`^${step.packageManager}(?:\\.cmd)?\\b`, "i"),
          runnerPrefix,
        );
      }
      if (stepId === "dep_node" && process.platform === "win32") {
        const cargoResolved = ensureWin32CargoOnInstallPath(
          env as NodeJS.ProcessEnv,
        );
        Object.assign(env, cargoResolved.env);
        cargoExeForCmdWrap = cargoResolved.cargoExe;
        if (!cargoResolved.cargoExe && projectLikelyUsesCargo(project.path)) {
          logger.warn(
            "[INSTALL] Cargo.toml present but cargo.exe was not found (where.exe + rustup dirs). Install Rust from https://rustup.rs/ or fix PATH.",
          );
        }
      }
      if (
        stepId === "dep_python" &&
        process.platform === "win32" &&
        /^\s*uv\s/i.test(installCommand.trim())
      ) {
        installCommand = rewriteWin32UvInstallCommandLine(
          installCommand,
          project.path,
          env as NodeJS.ProcessEnv,
        );
      }
      let spawnCommand = installCommand;
      if (
        stepId === "dep_node" &&
        process.platform === "win32" &&
        cargoExeForCmdWrap
      ) {
        spawnCommand = wrapWin32DepNodeInstallCommand(
          installCommand,
          cargoExeForCmdWrap,
        );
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
      /** Only send `total` when it matches `count` (same unit). Never pair pnpm/npm cumulative "added" with `packageCount` (direct deps). */
      const sendProgress = (
        message: string,
        extra?: { count?: number; total?: number | null },
      ) => {
        onProgress?.(message);
        const win = getMainWindow();
        if (win && !win.isDestroyed()) {
          const payload: {
            projectId: string;
            stepId: string;
            message: string;
            count?: number;
            total?: number | null;
          } = { projectId, stepId, message };
          if (extra) {
            if (extra.count !== undefined) payload.count = extra.count;
            if ("total" in extra) payload.total = extra.total;
          }
          win.webContents.send("setup:stepProgress", payload);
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
      logger.debug("[INSTALL]", spawnCommand, "in", cwd);
      sendProgress(
        step.packageCount
          ? `${step.packageCount} packages…`
          : "Preparing packages…",
      );
      let stderr = "";
      let stdout = "";
      const child = shell
        ? spawn(spawnCommand, [], {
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
              {
                count: installedCount,
                total: installedCount,
              },
            );
            continue;
          }
          // npm with --progress: registry URL contains package name
          const fetchMatch = t.match(/registry\.npmjs\.org\/([^\s/]+)/);
          if (fetchMatch) {
            const pkgName = fetchMatch[1];
            sendProgress(pkgName, { count: installedCount, total: null });
            continue;
          }
          // pnpm: "Progress: resolved X, reused Y, downloaded Z, added W" or "Packages: +N"
          const pnpmProgressMatch =
            t.match(/Progress:.*added\s+(\d+)/i) ||
            t.match(/Packages:\s*\+\s*(\d+)/i);
          if (pnpmProgressMatch) {
            installedCount = parseInt(pnpmProgressMatch[1], 10);
            sendProgress(`${installedCount} packages`, {
              count: installedCount,
              total: null,
            });
            continue;
          }
          // pnpm: "+ package@version" per-package line
          const pnpmPkgMatch = t.match(/\+\s*([^\s@]+)(?:@|$)/);
          if (pnpmPkgMatch) {
            const pkgName = pnpmPkgMatch[1].trim();
            if (pkgName && !/^\d+$/.test(pkgName)) {
              sendProgress(pkgName, { count: installedCount, total: null });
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
            const denom = parseInt(bracketMatch[2], 10);
            installedCount = n;
            sendProgress(`${n}/${denom}`, { count: n, total: denom });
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
      child.on("close", (code) => {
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
                const pnpmRunner = pnpmRunnerCommand(cwd, project.path);
                const approve = await runPnpmCommand(
                  `${pnpmRunner} --config.ignore-pnpmfile=true approve-builds --all`,
                  cwd,
                  env,
                  logInstanceId,
                );
                if (approve.code === 0) {
                  sendProgress("Running pnpm rebuild for native modules...");
                  const rebuild = await runPnpmCommand(
                    `${pnpmRunner} --config.ignore-pnpmfile=true rebuild`,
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
        const exitCode = code ?? 1;
        if (exitCode === 0) {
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
            const ignoredBuildScriptsDetected =
              /ERR_PNPM_IGNORED_BUILDS/i.test(combinedFailureOutput) ||
              /Ignored build scripts/i.test(combinedFailureOutput);
            if (
              step.packageManager === "pnpm" &&
              stepId === "dep_node" &&
              ignoredBuildScriptsDetected
            ) {
              sendProgress("Approving pnpm build scripts...");
              const pnpmRunner = pnpmRunnerCommand(cwd, project.path);
              const approve = await runPnpmCommand(
                `${pnpmRunner} --config.ignore-pnpmfile=true approve-builds --all`,
                cwd,
                env,
                logInstanceId,
              );
              if (approve.code === 0) {
                sendProgress("Running pnpm rebuild for native modules...");
                const rebuild = await runPnpmCommand(
                  `${pnpmRunner} --config.ignore-pnpmfile=true rebuild`,
                  cwd,
                  env,
                  logInstanceId,
                );
                if (rebuild.code === 0) {
                  stderr = rebuild.stderr;
                  stdout = rebuild.stdout;
                  await finalizeSuccess();
                  return;
                }
                stderr = [stderr, rebuild.stderr].filter(Boolean).join("\n");
                stdout = [stdout, rebuild.stdout].filter(Boolean).join("\n");
              } else {
                stderr = [stderr, approve.stderr].filter(Boolean).join("\n");
                stdout = [stdout, approve.stdout].filter(Boolean).join("\n");
              }
            }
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
              const corepackResult = await withCorepackLock(async () => {
                await runPnpmCommand(
                  "corepack enable",
                  corepackRoot,
                  env,
                  logInstanceId,
                );
                return runPnpmCommand(
                  "corepack install",
                  corepackRoot,
                  env,
                  logInstanceId,
                );
              });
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
                  firstMeaningfulInstallLine(
                    retryInstall.stderr,
                    retryInstall.stdout,
                  ) ?? "pnpm install failed after corepack install";
                sendProgress(`Install failed: ${retryFirstLine}`);
                resolve({
                  success: false,
                  errorMessage: retryFirstLine,
                  stderr: retryInstall.stderr,
                });
                return;
              }
              const corepackFirstLine =
                firstMeaningfulInstallLine(
                  corepackResult.stderr,
                  corepackResult.stdout,
                ) ?? "corepack install failed";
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
                "pnpm frozen install rejected (lockfile/config mismatch). Retrying with --no-frozen-lockfile...",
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
                firstMeaningfulInstallLine(
                  retryInstall.stderr,
                  retryInstall.stdout,
                ) ??
                "pnpm install failed after retrying without frozen lockfile";
              sendProgress(`Install failed: ${retryFirstLine}`);
              resolve({
                success: false,
                errorMessage: retryFirstLine,
                stderr:
                  [retryInstall.stderr, retryInstall.stdout]
                    .filter(Boolean)
                    .join("\n") ||
                  combinedFailureOutput ||
                  stderr,
              });
              return;
            }
            if (stepId === "dep_node" && isHuskyInstallFailure(combinedFailureOutput)) {
              const retryCommand = installCommandWithIgnoredLifecycleScripts(
                installCommand,
                step.packageManager,
              );
              if (retryCommand) {
                sendProgress(
                  "Git hook setup failed; retrying dependency install without lifecycle scripts...",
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
                stderr = [stderr, retryInstall.stderr].filter(Boolean).join("\n");
                stdout = [stdout, retryInstall.stdout].filter(Boolean).join("\n");
              }
            }
            if (stepId === "dep_python") {
              const pipRetryCmd = pipInstallWithOnlyBinaryFallback(
                installCommand,
              );
              const pipOutputSuggestsWheelOrBuildFailure =
                /subprocess-exited-with-error|Failed to build wheel|Getting requirements to build wheel|metadata-generation-failed|Could not build wheels for|failed-wheel-build|No matching distribution found|Could not find a version that satisfies/i.test(
                  combinedFailureOutput,
                );
              if (pipRetryCmd && pipOutputSuggestsWheelOrBuildFailure) {
                sendProgress(
                  "pip build failed; retrying once with --only-binary=:all: (wheels only)…",
                );
                const retry = await runTrackedShellCommand(
                  pipRetryCmd,
                  cwd,
                  env,
                  logInstanceId,
                  INSTALL_HARD_TIMEOUT_MS,
                );
                if (retry.code === 0) {
                  stderr = retry.stderr;
                  stdout = retry.stdout;
                  await finalizeSuccess();
                  return;
                }
                stderr = [stderr, retry.stderr].filter(Boolean).join("\n");
                stdout = [stdout, retry.stdout].filter(Boolean).join("\n");
                const postRetryOutput = [retry.stderr, retry.stdout, stderr, stdout]
                  .filter(Boolean)
                  .join("\n");
                const relaxed =
                  buildRelaxedPinRequirementsCommand(
                    installCommand,
                    postRetryOutput,
                    cwd,
                    "targeted",
                  ) ??
                  buildRelaxedEditableInstallCommand(
                    installCommand,
                    postRetryOutput,
                    cwd,
                    "targeted",
                  );
                let lastOutput = postRetryOutput;
                if (relaxed) {
                  sendProgress(
                    "pinned versions unavailable for this Python; retrying with relaxed pins…",
                  );
                  try {
                    const relaxRetry = await runTrackedShellCommand(
                      relaxed.command,
                      cwd,
                      env,
                      logInstanceId,
                      INSTALL_HARD_TIMEOUT_MS,
                    );
                    if (relaxRetry.code === 0) {
                      stderr = relaxRetry.stderr;
                      stdout = relaxRetry.stdout;
                      relaxed.cleanup();
                      await finalizeSuccess();
                      return;
                    }
                    stderr = [stderr, relaxRetry.stderr].filter(Boolean).join("\n");
                    stdout = [stdout, relaxRetry.stdout].filter(Boolean).join("\n");
                    lastOutput = [relaxRetry.stderr, relaxRetry.stdout]
                      .filter(Boolean)
                      .join("\n");
                  } finally {
                    relaxed.cleanup();
                  }
                }
                // Final escalation: strip every `==version` pin. Fixes requirements.txt where
                // multiple sibling packages are pinned to versions with no wheels on the
                // current Python (e.g. Flask/FastAPI starter pinning SQLAlchemy + psycopg2).
                if (/No matching distribution found|Could not find a version that satisfies/i.test(lastOutput)) {
                  const relaxedAll =
                    buildRelaxedPinRequirementsCommand(
                      installCommand,
                      lastOutput,
                      cwd,
                      "all",
                    ) ??
                    buildRelaxedEditableInstallCommand(
                      installCommand,
                      lastOutput,
                      cwd,
                      "all",
                    );
                  if (relaxedAll) {
                    sendProgress(
                      "pinned versions still unresolved; retrying with all version pins relaxed…",
                    );
                    try {
                      const relaxAllRetry = await runTrackedShellCommand(
                        relaxedAll.command,
                        cwd,
                        env,
                        logInstanceId,
                        INSTALL_HARD_TIMEOUT_MS,
                      );
                      if (relaxAllRetry.code === 0) {
                        stderr = relaxAllRetry.stderr;
                        stdout = relaxAllRetry.stdout;
                        relaxedAll.cleanup();
                        await finalizeSuccess();
                        return;
                      }
                      stderr = [stderr, relaxAllRetry.stderr]
                        .filter(Boolean)
                        .join("\n");
                      stdout = [stdout, relaxAllRetry.stdout]
                        .filter(Boolean)
                        .join("\n");
                    } finally {
                      relaxedAll.cleanup();
                    }
                  }
                }
              }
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
              firstMeaningfulInstallLine(stderr, stdout) ??
              `Exit code ${exitCode}`;
            if (!stderr.trim() && !stdout.trim()) {
              appendLog(
                logInstanceId,
                "stderr",
                `Install failed (exit ${exitCode}): ${firstLine}\n`,
              );
            } else {
              appendLog(
                logInstanceId,
                "stderr",
                `--- Install exited with code ${exitCode} (summary: ${firstLine}) ---\n`,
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

/** Cancel every in-progress automated step for a project (e.g. before resetting setup). */
export function cancelAllSetupStepsForProject(projectId: string): void {
  const prefix = `${projectId}:`;
  for (const key of [...activeStepProcesses.keys()]) {
    if (!key.startsWith(prefix)) continue;
    const stepId = key.slice(prefix.length);
    cancelSetupStep(projectId, stepId);
  }
}
