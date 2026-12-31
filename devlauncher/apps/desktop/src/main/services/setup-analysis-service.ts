/**
 * Setup analysis pipeline: Tier 1 (static files) + Tier 2 (README parsing).
 * Produces a SetupPlan with prerequisites, project dependencies, and .env needs.
 */

import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import os from "node:os";
import { execSync } from "node:child_process";
import { getProject, listLaunchProfiles } from "./inventory-service.js";
import { parseReadmeShellCommand } from "./readme-launch-merge.js";
import { getFileSignature } from "./detector-service.js";
import {
  hasNoNodeDependencies,
  rootOrWorkspaceNodeModulesPresent,
} from "@devlauncher/shared/node-modules-presence";
import { resolveNodeToolingRoot } from "@devlauncher/shared/node-tooling-root";
import { getCached, setCache, invalidateByType } from "./cache-service.js";
import { contentHashProject } from "../infra/hash-project.js";
import { getSetupState } from "./setup-state-service.js";

/** Bump when setup detection logic changes so cached plans are recomputed after app updates. */
const SETUP_PLAN_LOGIC_REVISION = "2026-12-install-state-v6";

/**
 * Gems, Go modules and Rust crates are stored outside the project folder, so a
 * finished install may leave nothing here to detect. For these steps we trust the
 * exit code and remember that the install succeeded.
 */
export const INSTALLS_OUTSIDE_PROJECT = new Set(["dep_ruby", "dep_go", "dep_rust"]);
import {
  diagnosticsFromMessage,
  getLaunchBlockedReason,
  type SetupPlan,
  type PrerequisiteStep,
  type DependencyStep,
  type EnvConfigStep,
  type BlockerStep,
  type SetupChecklistItem,
  type ReadmeInstructions,
  type EnvVarInfo,
  type EnvVarStatus,
  type ProjectType,
  type SetupStepStatus,
  type ReadmeRunCandidateInput,
  rankReadmeRunCommandLines,
  stripShellPrompt,
  joinContinuationLines,
  readmeSectionHeadingProximityScore,
  README_SETUP_RUN_HEADING_LINE_RE,
  extractReadmePortsFromText,
  isReadmeRunCommand,
  readmeLineMatchesRunPattern,
} from "@devlauncher/shared";
import {
  analyzeReadmeNodeLibraryCrosscheck,
  type ReadmeNodeLibraryCrosscheck,
} from "@devlauncher/detectors";
import {
  detectServiceRequirements,
  buildSetupPlanCostSummary,
} from "./setup-services-detection.js";
import { classifyProject } from "./project-classifier.js";
import { logger } from "../infra/logger.js";
import { getRealNodeBinDir } from "./node-bin.js";
import { getSettings } from "./config-service.js";
import { analyzeAgentSetup } from "./agent-setup-service.js";

const README_NAMES = ["README.md", "Readme.md", "readme.md"];

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  try {
    const buf = new SharedArrayBuffer(4);
    const view = new Int32Array(buf);
    Atomics.wait(view, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* busy-wait fallback when Atomics.wait is unavailable */
    }
  }
}
const ENV_EXAMPLE_NAMES = [
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.development",
];
const AUTO_GENERATE_PATTERNS = [
  /^SECRET_KEY$/i,
  /^JWT_SECRET$/i,
  /^SESSION_SECRET$/i,
  /^SALT$/i,
  /^TOKEN$/i,
  /SECRET$/i,
  /_KEY$/i,
];

/** Placeholder patterns from .env.example that must not be shown as "Generated". */
const PLACEHOLDER_PATTERNS = [
  /your[_-]/i,
  /^xxx+$/i,
  /placeholder/i,
  /enter[_-]/i,
  /api_key_here/i,
  /change_me/i,
  /\btodo\b/i,
  /replace/i,
  /^<.*>$/,
  /^sk-\.\.\./,
  /^auto-generated$/i,
  /^API\s+Key/i,
  /^your\s+/i,
  /^set\s+/i,
  /^add\s+/i,
  /^get\s+/i,
  /^obtain/i,
  /^insert/i,
  /^paste/i,
  /^fill/i,
  /^put\s+/i,
  /^copy\s+/i,
  /^generate/i,
  /^create\s+/i,
  /^sign\s*up/i,
  /^register/i,
  /^go\s+to/i,
  /^visit/i,
  /^see\s+/i,
  /^check\s+/i,
  /^find\s+/i,
  /^from\s+/i,
  /^available\s+/i,
];

const SOURCE_ENV_SCAN_DIRS = [
  "src",
  "app",
  "server",
  "api",
  "lib",
  "config",
  "scripts",
  "pipelines",
];
const SOURCE_ENV_SCAN_EXTS = new Set([
  ".js",
  ".cjs",
  ".mjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".json",
  ".py",
]);

/** Python: os.environ / getenv — same keys we surface for Node `process.env`. */
const PYTHON_ENV_SOURCE_PATTERNS: RegExp[] = [
  /\bos\.environ\[['"]([A-Z][A-Z0-9_]+)['"]\]/g,
  /\bos\.environ\.get\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
  /\bos\.getenv\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
  /\bgetenv\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
];
const OPTIONAL_ENV_KEYS = new Set(["NODE_ENV", "PORT", "HOST", "TZ"]);
const SOURCE_ENV_MAX_FILES = 180;
const DOTNET_SCAN_SKIP_DIRS = new Set([
  ".git",
  ".github",
  "node_modules",
  "bin",
  "obj",
  "packages",
  ".vs",
  ".idea",
]);
const DOTNET_SCAN_MAX_DEPTH = 5;
const DOTNET_SCAN_MAX_PROJECTS = 60;

async function existsAsync(filePath: string): Promise<boolean> {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function looksPlaceholderValue(value: string): boolean {
  if (!value || !value.trim()) return true;
  const v = value.trim();
  if (v === "your-api-key" || v === "your_secret") return true;
  // Description strings: long values with spaces are almost certainly not real values
  if (v.length > 30 && v.includes(" ") && !/^[a-zA-Z0-9+/=_.-]+$/.test(v))
    return true;
  // Common placeholder patterns
  if (
    v.startsWith("your_") ||
    v.startsWith("your-") ||
    v.endsWith("_here") ||
    v.endsWith("-here")
  )
    return true;
  return PLACEHOLDER_PATTERNS.some((re) => re.test(v));
}

const VERSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

/** In-memory cache for version checks. Avoids repeated sync shell spawns during concurrent setup analysis. */
const versionCache = new Map<string, { stdout: string; success: boolean }>();

/** pnpm/yarn/npm resolve differently per PATH; use Node + Corepack shims when projectPath is set. */
const PM_VERSION_CMD_RE = /^(pnpm|yarn|npm) --version$/i;

/** Same PATH issue as package managers: Electron may not inherit nvm/fnm/volta paths; prefer real Node bin. */
const NODE_VERSION_CMD_RE = /^node\s+--version$/i;

/** `cargo`/`rustc` live under ~/.cargo/bin; Electron often omits that from PATH — match install spawns (buildPmToolPathEnv includes .cargo/bin). */
const RUST_TOOL_VERSION_CMD_RE = /^(cargo|rustc)\s+--version$/i;

/**
 * Run a version check command; returns { stdout, success }.
 * Package manager checks with a project path use a PATH that prefers the real Node bin and
 * Corepack shims so we do not read a stale global binary from AppData\\npm on Windows.
 * `node --version` uses the same enhanced PATH when a project path is set so prerequisite checks
 * match what works in a normal shell.
 * `cargo --version` / `rustc --version` use the same enhanced PATH as dependency installs (includes ~/.cargo/bin).
 * Other tools stay global and cache by command only.
 */
function runVersionCheck(
  command: string,
  projectPath?: string,
): { stdout: string; success: boolean } {
  const cmdNorm = command.trim().toLowerCase();
  const resolvedRoot = projectPath ? path.resolve(projectPath) : undefined;
  const usePmPath =
    Boolean(resolvedRoot) && PM_VERSION_CMD_RE.test(command.trim());
  const useNodePath =
    Boolean(resolvedRoot) && NODE_VERSION_CMD_RE.test(command.trim());
  const useRustPath =
    Boolean(resolvedRoot) && RUST_TOOL_VERSION_CMD_RE.test(command.trim());
  const useEnhancedPath = usePmPath || useNodePath || useRustPath;
  const cacheKey = useEnhancedPath ? `${cmdNorm}@@${resolvedRoot!}` : cmdNorm;
  const cached = versionCache.get(cacheKey);
  if (cached) return cached;
  const cachedDb = getCached<{ stdout: string; success: boolean }>(
    `version:${cacheKey}`,
    "static",
  );
  if (cachedDb?.success) {
    versionCache.set(cacheKey, cachedDb);
    return cachedDb;
  }

  const buildExecOpts = (): {
    encoding: "utf8";
    timeout: number;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    shell: boolean;
    stdio: ["pipe", "pipe", "ignore"];
  } => {
    const opts: {
      encoding: "utf8";
      timeout: number;
      cwd?: string;
      env?: NodeJS.ProcessEnv;
      shell: boolean;
      stdio: ["pipe", "pipe", "ignore"];
    } = {
      encoding: "utf8",
      timeout: 5000,
      shell: process.platform === "win32",
      stdio: ["pipe", "pipe", "ignore"],
    };
    if (resolvedRoot) {
      opts.cwd = resolvedRoot;
      opts.env = useEnhancedPath
        ? buildPmToolPathEnv(resolvedRoot, process.env)
        : { ...process.env, PWD: resolvedRoot };
    }
    return opts;
  };

  const shouldRetryProbe = (() => {
    const c = command.trim().toLowerCase();
    return (
      c === "git --version" ||
      c === "node --version" ||
      /^python(?:\d+)? --version$/i.test(c) ||
      c === "docker --version"
    );
  })();

  try {
    let lastErr: unknown;
    const attempts = shouldRetryProbe ? 3 : 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const stdout = execSync(command, buildExecOpts());
        const result = { stdout: (stdout || "").trim(), success: true };
        versionCache.set(cacheKey, result);
        setCache(
          `version:${cacheKey}`,
          "version",
          "static",
          result,
          VERSION_TTL_MS,
        );
        return result;
      } catch (e) {
        lastErr = e;
        if (attempt < attempts - 1) {
          // Brief backoff: Windows occasionally fails these probes under parallel
          // IO (Defender, git.exe lock contention) even when the tool is installed.
          sleepSync(120);
          continue;
        }
      }
    }
    throw lastErr;
  } catch {
    const pm = command.trim().match(/^(pnpm|yarn) --version$/i);
    if (resolvedRoot && useEnhancedPath && pm) {
      try {
        const alt = `corepack ${pm[1]!.toLowerCase()} --version`;
        const stdout = execSync(alt, buildExecOpts());
        const result = { stdout: (stdout || "").trim(), success: true };
        versionCache.set(cacheKey, result);
        setCache(
          `version:${cacheKey}`,
          "version",
          "static",
          result,
          VERSION_TTL_MS,
        );
        return result;
      } catch {
        /* fall through */
      }
    }
    const nodePrimary = command.trim().match(/^node --version$/i);
    if (resolvedRoot && useEnhancedPath && nodePrimary) {
      const nodeDir = getRealNodeBinDir(resolvedRoot);
      const nodeExe =
        process.platform === "win32"
          ? path.join(nodeDir, "node.exe")
          : path.join(nodeDir, "node");
      if (nodeDir && fs.existsSync(nodeExe)) {
        try {
          const stdout = execSync(`"${nodeExe}" --version`, buildExecOpts());
          const result = { stdout: (stdout || "").trim(), success: true };
          versionCache.set(cacheKey, result);
          setCache(
            `version:${cacheKey}`,
            "version",
            "static",
            result,
            VERSION_TTL_MS,
          );
          return result;
        } catch {
          /* fall through */
        }
      }
    }
    const rustPrimary = command.trim().match(/^(cargo|rustc)\s+--version$/i);
    if (resolvedRoot && useEnhancedPath && rustPrimary) {
      const resolved = resolveCargoExe();
      if (resolved.cargoExe) {
        const tool = rustPrimary[1]!.toLowerCase();
        const binDir = path.dirname(resolved.cargoExe);
        const exe =
          tool === "cargo"
            ? resolved.cargoExe
            : path.join(
                binDir,
                process.platform === "win32" ? "rustc.exe" : "rustc",
              );
        if (fs.existsSync(exe)) {
          try {
            const stdout = execSync(`"${exe}" --version`, buildExecOpts());
            const result = { stdout: (stdout || "").trim(), success: true };
            versionCache.set(cacheKey, result);
            setCache(
              `version:${cacheKey}`,
              "version",
              "static",
              result,
              VERSION_TTL_MS,
            );
            return result;
          } catch {
            /* fall through */
          }
        }
      }
    }
    // Do **not** persist failed version probes to the long-lived cache.
    // Transient Windows failures (AV locks, busy git.exe during parallel
    // validation, PATH races) would otherwise poison `git --version` /
    // `node --version` for the entire process and look like "Git not installed".
    const result = { stdout: "", success: false };
    return result;
  }
}

/** Call when user clicks re-check on any prerequisite so version checks run fresh. Also invalidates setup cache so plans are recomputed with new version results. */
export function invalidateVersionCache(): void {
  versionCache.clear();
  invalidateByType("version");
  invalidateByType("setup");
}

/** Clear version check caches only (all projects). Used before corepack so stale pnpm/yarn results are not reused; does not wipe setup plans. */
export function invalidatePackageManagerVersionCaches(): void {
  versionCache.clear();
  invalidateByType("version");
}

/** Parse "v20.11.0" or "20.11.0" to major number. */
function parseMajorVersion(out: string): number | null {
  const match = out.match(/(\d+)/);
  return match ? parseInt(match[1], 10) : null;
}

/** Check if version meets requirement like "18+", "3.11", "20+". */
function versionMeetsRequirement(
  installedMajor: number,
  required?: string,
): boolean {
  if (!required) return true;
  const plus = required.endsWith("+");
  const num = parseInt(required.replace(/\+$/, "").trim(), 10);
  if (Number.isNaN(num)) return true;
  return plus ? installedMajor >= num : installedMajor >= num;
}

function parseDotnetSdkMajor(version: string): number | null {
  const m = (version || "").trim().match(/^(\d+)\./);
  if (!m) return null;
  const major = parseInt(m[1], 10);
  return Number.isFinite(major) ? major : null;
}

function compareSemverLike(a: string, b: string): number {
  const ap = a.split(".").map((s) => parseInt(s, 10));
  const bp = b.split(".").map((s) => parseInt(s, 10));
  const len = Math.max(ap.length, bp.length);
  for (let i = 0; i < len; i++) {
    const av = Number.isFinite(ap[i]) ? ap[i] : 0;
    const bv = Number.isFinite(bp[i]) ? bp[i] : 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

function parseDotnetSdkVersions(output: string): string[] {
  return (output || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .map((line) => line.match(/^(\d+\.\d+\.\d+)/)?.[1] ?? "")
    .filter(Boolean);
}

function parseDotnetTargetMajor(tfm: string): number | null {
  const token = tfm.trim().toLowerCase();
  if (!token) return null;
  const net = token.match(/^net(\d+)\.(\d+)(?:[-].*)?$/);
  if (net) {
    const major = parseInt(net[1], 10);
    return Number.isFinite(major) ? major : null;
  }
  const core = token.match(/^netcoreapp(\d+)\.(\d+)(?:[-].*)?$/);
  if (core) {
    const major = parseInt(core[1], 10);
    return Number.isFinite(major) ? major : null;
  }
  return null;
}

function extractDotnetTargetMajorsFromCsproj(raw: string): number[] {
  const majors: number[] = [];
  const re = /<TargetFrameworks?>\s*([^<]+)\s*<\/TargetFrameworks?>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const targets = (m[1] ?? "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const tfm of targets) {
      const major = parseDotnetTargetMajor(tfm);
      if (major != null) majors.push(major);
    }
  }
  return majors;
}

function parseCsprojPathsFromSln(content: string): string[] {
  const out: string[] = [];
  const re =
    /Project\s*\(\s*"[^"]*"\s*\)\s*=\s*"[^"]*"\s*,\s*"([^"]+\.csproj)"/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const rel = m[1]?.replace(/\\/g, "/");
    if (rel) out.push(rel);
  }
  return out;
}

function collectDotnetCsprojCandidates(
  projectPath: string,
  signature: ReturnType<typeof getFileSignature>,
): string[] {
  const candidates = new Set<string>();
  for (const f of signature.keyFiles) {
    if (f.toLowerCase().endsWith(".csproj")) {
      candidates.add(path.join(projectPath, f));
    }
  }

  if (signature.hasSln) {
    let entries: string[] = [];
    try {
      entries = fs
        .readdirSync(projectPath)
        .filter((f) => f.toLowerCase().endsWith(".sln"));
    } catch {
      entries = [];
    }
    for (const slnName of entries) {
      try {
        const raw = fs.readFileSync(path.join(projectPath, slnName), "utf-8");
        for (const rel of parseCsprojPathsFromSln(raw)) {
          const abs = path.resolve(projectPath, rel);
          if (fs.existsSync(abs)) candidates.add(abs);
        }
      } catch {
        /* ignore */
      }
    }
  }

  if (candidates.size > 0) {
    return [...candidates].slice(0, DOTNET_SCAN_MAX_PROJECTS);
  }

  const queue: Array<{ dir: string; depth: number }> = [
    { dir: projectPath, depth: 0 },
  ];
  while (queue.length > 0 && candidates.size < DOTNET_SCAN_MAX_PROJECTS) {
    const next = queue.shift();
    if (!next) break;
    if (next.depth > DOTNET_SCAN_MAX_DEPTH) continue;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(next.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.isFile() && ent.name.toLowerCase().endsWith(".csproj")) {
        candidates.add(path.join(next.dir, ent.name));
        if (candidates.size >= DOTNET_SCAN_MAX_PROJECTS) break;
        continue;
      }
      if (!ent.isDirectory()) continue;
      if (DOTNET_SCAN_SKIP_DIRS.has(ent.name)) continue;
      queue.push({ dir: path.join(next.dir, ent.name), depth: next.depth + 1 });
    }
  }
  return [...candidates];
}

async function inferDotnetRequiredMajor(
  projectPath: string,
  signature: ReturnType<typeof getFileSignature>,
): Promise<number | null> {
  let globalMajor: number | null = null;
  try {
    const raw = await fs.promises.readFile(
      path.join(projectPath, "global.json"),
      "utf-8",
    );
    const parsed = JSON.parse(raw) as { sdk?: { version?: string } };
    globalMajor = parseDotnetSdkMajor(parsed.sdk?.version ?? "");
  } catch {
    globalMajor = null;
  }

  const csprojFiles = collectDotnetCsprojCandidates(projectPath, signature);
  let tfmMaxMajor: number | null = null;
  for (const csproj of csprojFiles) {
    try {
      const raw = await fs.promises.readFile(csproj, "utf-8");
      const majors = extractDotnetTargetMajorsFromCsproj(raw);
      for (const m of majors) {
        tfmMaxMajor = tfmMaxMajor == null ? m : Math.max(tfmMaxMajor, m);
      }
    } catch {
      /* ignore */
    }
  }

  if (globalMajor == null && tfmMaxMajor == null) return null;
  if (globalMajor == null) return tfmMaxMajor;
  if (tfmMaxMajor == null) return globalMajor;
  return Math.max(globalMajor, tfmMaxMajor);
}

async function getReadmePath(projectPath: string): Promise<string | null> {
  for (const name of README_NAMES) {
    const p = path.join(projectPath, name);
    if (await existsAsync(p)) return p;
  }
  return null;
}

const README_MAX_PARSE_BYTES = 100 * 1024;

async function loadReadmeNodeLibraryCrosscheck(
  projectPath: string,
  projectType: ProjectType,
): Promise<ReadmeNodeLibraryCrosscheck | null> {
  if (projectType !== "node_web_app") return null;
  const readmePath = await getReadmePath(projectPath);
  if (!readmePath) return null;
  let readmeFull: string;
  try {
    const stat = await fs.promises.stat(readmePath);
    if (stat.size > README_MAX_PARSE_BYTES) return null;
    readmeFull = await fs.promises.readFile(readmePath, "utf-8");
  } catch {
    return null;
  }
  let scripts: Record<string, unknown> = {};
  try {
    const raw = await fs.promises.readFile(
      path.join(projectPath, "package.json"),
      "utf-8",
    );
    const pkg = JSON.parse(raw) as { scripts?: Record<string, unknown> };
    scripts = pkg.scripts ?? {};
  } catch {
    return null;
  }
  return analyzeReadmeNodeLibraryCrosscheck(readmeFull, scripts);
}

/** Any ```lang fence — chaotic READMEs use python, java, typescript, etc. */
const README_FENCED_BLOCK_RE = /```[a-z0-9_.+-]*\s*\n([\s\S]*?)```/gi;

function extractReadmeCodeBlockLines(markdown: string): string[] {
  const out: string[] = [];
  let cb: RegExpExecArray | null;
  const re = new RegExp(
    README_FENCED_BLOCK_RE.source,
    README_FENCED_BLOCK_RE.flags,
  );
  while ((cb = re.exec(markdown)) !== null) {
    const block = (cb[1] ?? "").trim();
    for (const line of block.split("\n")) {
      const t = line.trim();
      if (t && !t.startsWith("#")) out.push(t);
    }
  }
  return out;
}

function extractFencedBlockBodies(markdown: string): string[] {
  const bodies: string[] = [];
  let m: RegExpExecArray | null;
  const re = new RegExp(
    README_FENCED_BLOCK_RE.source,
    README_FENCED_BLOCK_RE.flags,
  );
  while ((m = re.exec(markdown)) !== null) {
    const inner = (m[1] ?? "").trim();
    if (inner) bodies.push(inner);
  }
  return bodies;
}

function extractIndentedCodeCommandLines(markdown: string): string[] {
  const out: string[] = [];
  const re = /(?:^|\n)\n((?:(?:    |\t).+\n?)+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    const block = m[1] ?? "";
    const rawLines = block.split(/\r?\n/).filter((l) => /^(?:    |\t)/.test(l));
    const stripped = rawLines
      .map((l) => l.replace(/^(?:    |\t)/, "").trim())
      .filter((l) => l && !l.startsWith("#"));
    for (const jl of joinContinuationLines(stripped.map(stripShellPrompt))) {
      const t = stripShellPrompt(jl).trim();
      if (
        t &&
        /^[\w./\\$-]/.test(t) &&
        !/^\d+\.\s/.test(t) &&
        !/^[-*+]\s/.test(t)
      )
        out.push(t);
    }
  }
  return out;
}

function expandCompoundReadmeLine(line: string): string[] {
  const s = stripShellPrompt(line.trim());
  if (!s) return [];
  const out: string[] = [];
  if (isReadmeRunCommand(s)) out.push(s);
  if (s.includes("&&")) {
    const parts = s.split(/\s*&&\s*/).map((p) => stripShellPrompt(p.trim()));
    for (let i = parts.length - 1; i >= 0; i--) {
      const tail = parts.slice(i).join(" && ");
      if (isReadmeRunCommand(tail)) out.push(tail);
    }
  }
  if (/\s&\s/.test(s) && !s.includes("&&")) {
    const parts = s.split(/\s+&\s+/).map((p) => stripShellPrompt(p.trim()));
    const last = parts[parts.length - 1]!;
    if (last && isReadmeRunCommand(last)) out.push(last);
  }
  return [...new Set(out)];
}

function extractInlineBacktickCommands(text: string): string[] {
  const found: string[] = [];
  const re = /`([^`]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const raw = stripShellPrompt(m[1]!.trim());
    if (!raw || raw.length < 4) continue;
    if (!isReadmeRunCommand(raw)) continue;
    if (
      readmeLineMatchesRunPattern(raw) ||
      /^[\w./\\-]+\s+/.test(raw) ||
      raw.includes("run") ||
      raw.includes("dev")
    )
      found.push(...expandCompoundReadmeLine(raw));
  }
  return found;
}

function extractListItemBacktickCommands(text: string): string[] {
  const out: string[] = [];
  const re = /^[ \t]*(?:[-*+]|\d+\.)\s+[^`\r\n]*`([^`]+)`/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const raw = stripShellPrompt(m[1]!.trim());
    if (raw && isReadmeRunCommand(raw))
      out.push(...expandCompoundReadmeLine(raw));
  }
  return out;
}

function extractBoldNumberedRunCommands(sectionLines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < sectionLines.length; i++) {
    const plain = sectionLines[i]!.replace(/\*+/g, "").trim();
    if (!/^\d+\.\s*(?:run|start|launch)\b/i.test(plain)) continue;
    const chunk = sectionLines.slice(i, i + 14).join("\n");
    out.push(...extractInlineBacktickCommands(chunk));
    for (const fb of extractFencedBlockBodies(chunk)) {
      for (const jl of joinContinuationLines(
        fb
          .split(/\r?\n/)
          .map((l) => stripShellPrompt(l.trim()))
          .filter((l) => l && !l.startsWith("#")),
      ))
        out.push(...expandCompoundReadmeLine(jl));
    }
  }
  return out;
}

function readmeSectionSortPriority(headingPlain: string): number {
  const h = headingPlain.toLowerCase();
  if (/\b(?:run|start|launch)\b/.test(h)) return 1;
  if (/\b(?:develop|dev\b|local)\b/.test(h)) return 2;
  if (/\b(?:usage|use|demo|example|try)\b/.test(h)) return 3;
  if (
    /\b(?:getting\s+started|quick|setup|install|prerequisites|requirements)\b/.test(
      h,
    )
  )
    return 4;
  return 5;
}

interface ReadmeSectionBounds {
  start: number;
  end: number;
  headingText: string;
}

function findAllSetupRunSections(lines: string[]): ReadmeSectionBounds[] {
  const sections: ReadmeSectionBounds[] = [];
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i];
    if (!row) continue;
    const trimmed = row.trim();
    const titleProbe = trimmed
      .replace(/^#{1,4}\s+/, "")
      .replace(/^(\*\*)?\d+\.\s*/i, "")
      .replace(/^step\s+\d+[:\s]+/i, "")
      .replace(/\*+/g, "")
      .trim();
    if (readmeSectionHeadingProximityScore(titleProbe) < 0) continue;
    const looksRelevant =
      README_SETUP_RUN_HEADING_LINE_RE.test(trimmed) ||
      /\b(?:run|start|launch|usage|setup|install|development|prerequisites|requirements|getting\s+started|quick\s*start)\b/i.test(
        titleProbe,
      );
    if (!looksRelevant) continue;
    const hm = row.match(/^(#{1,4})\s+(.+)$/);
    if (!hm) continue;
    const level = hm[1]!.length;
    const headingText = hm[2]!.trim().replace(/\*+/g, "").trim();
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      const rj = lines[j];
      if (!rj || !rj.trim().startsWith("#")) continue;
      const sub = rj.match(/^(#{1,4})\s+/);
      if (sub && sub[1]!.length <= level) {
        end = j;
        break;
      }
    }
    sections.push({ start: i, end, headingText });
  }
  sections.sort(
    (a, b) =>
      readmeSectionSortPriority(a.headingText) -
        readmeSectionSortPriority(b.headingText) || a.start - b.start,
  );
  return sections;
}

function collectCommandsFromReadmeChunk(
  bodyText: string,
  headingPlainForScore: string,
): ReadmeRunCandidateInput[] {
  const proximity = readmeSectionHeadingProximityScore(headingPlainForScore);
  const fromRun = proximity >= 80;
  const out: ReadmeRunCandidateInput[] = [];
  const pushExpanded = (line: string) => {
    for (const c of expandCompoundReadmeLine(line)) {
      out.push({
        line: c,
        fromRunSection: fromRun,
        sectionProximityScore: proximity,
      });
    }
  };

  for (const block of extractFencedBlockBodies(bodyText)) {
    const rawLines = block
      .split(/\r?\n/)
      .map((l) => stripShellPrompt(l.trim()))
      .filter((l) => l && !l.startsWith("#"));
    for (const jl of joinContinuationLines(rawLines)) pushExpanded(jl);
  }

  for (const l of extractIndentedCodeCommandLines(bodyText)) pushExpanded(l);
  for (const ic of extractInlineBacktickCommands(bodyText)) {
    for (const c of expandCompoundReadmeLine(ic)) {
      out.push({
        line: c,
        fromRunSection: fromRun,
        sectionProximityScore: proximity,
      });
    }
  }
  for (const li of extractListItemBacktickCommands(bodyText)) {
    for (const c of expandCompoundReadmeLine(li)) {
      out.push({
        line: c,
        fromRunSection: fromRun,
        sectionProximityScore: proximity,
      });
    }
  }
  return out;
}

async function extractMakefileRunCommands(
  projectPath: string,
): Promise<string[]> {
  const makefilePath = path.join(projectPath, "Makefile");
  if (!(await existsAsync(makefilePath))) return [];
  let raw: string;
  try {
    raw = await fs.promises.readFile(makefilePath, "utf-8");
  } catch {
    return [];
  }
  const targets = new Set<string>();
  const targetRe = /^(?:run|dev|serve|start|up|server|develop)\s*:\s*$/gm;
  let m: RegExpExecArray | null;
  while ((m = targetRe.exec(raw)) !== null) {
    const name = m[0]!.replace(/\s*:\s*$/, "").trim();
    targets.add(`make ${name}`);
  }
  return [...targets];
}

/** Extract setup/run-related README content: prerequisites, install steps, ranked run commands. */
export async function parseReadmeSetupSection(
  projectPath: string,
): Promise<ReadmeInstructions | null> {
  const readmePath = await getReadmePath(projectPath);
  if (!readmePath) return null;
  let content: string;
  try {
    const stat = await fs.promises.stat(readmePath);
    if (stat.size > README_MAX_PARSE_BYTES) return null;
    content = await fs.promises.readFile(readmePath, "utf-8");
  } catch {
    return null;
  }
  const lines = content.split(/\r?\n/);

  const legacySetupHeading =
    /^(#{1,3})\s+(?:Getting Started|Setup|Installation|Development|Quick\s*Start|Prerequisites)/i;
  let startIdx = -1;
  let endIdx = lines.length;
  let headingLevel = 2;
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i];
    if (!row) continue;
    const m = row.match(legacySetupHeading);
    if (m) {
      startIdx = i;
      headingLevel = m[1]?.length ?? 2;
      for (let j = i + 1; j < lines.length; j++) {
        const rowJ = lines[j];
        if (
          rowJ &&
          new RegExp(`^#{1,${headingLevel}}\\s+`).test(rowJ) &&
          rowJ.trim().startsWith("#")
        ) {
          endIdx = j;
          break;
        }
      }
      break;
    }
  }
  const section =
    startIdx >= 0 ? lines.slice(startIdx, endIdx).join("\n") : content;

  const prerequisites: string[] = [];
  const prereqPatterns = [
    /(?:requires?|need|you need)\s+(?:Node\.?js?|Node)\s*(\d+(?:\.\d+)?\+?)/gi,
    /(?:requires?|need)\s+Python\s*(\d+(?:\.\d+)?\+?)/gi,
    /(?:requires?|need)\s+Docker/gi,
    /(?:requires?|need)\s+Git\s+LFS/gi,
    /Node\.?js?\s*(\d+(?:\.\d+)?\+?)/gi,
    /Python\s*(\d+(?:\.\d+)?\+?)/gi,
  ];
  for (const re of prereqPatterns) {
    let m;
    while ((m = re.exec(section)) !== null) {
      const text = m[0].trim();
      if (!prerequisites.includes(text)) prerequisites.push(text);
    }
  }

  const steps = extractReadmeCodeBlockLines(section);
  const candidateInputs: ReadmeRunCandidateInput[] = [];

  const sections = findAllSetupRunSections(lines);
  for (const sec of sections) {
    const bodyLines = lines.slice(sec.start + 1, sec.end);
    const bodyText = bodyLines.join("\n");
    candidateInputs.push(
      ...collectCommandsFromReadmeChunk(bodyText, sec.headingText),
    );
    const boldPx = readmeSectionHeadingProximityScore(sec.headingText);
    const fromRunBold = boldPx >= 80;
    for (const b of extractBoldNumberedRunCommands(bodyLines)) {
      for (const c of expandCompoundReadmeLine(b)) {
        candidateInputs.push({
          line: c,
          fromRunSection: fromRunBold,
          sectionProximityScore: boldPx,
        });
      }
    }
  }

  candidateInputs.push(
    ...collectCommandsFromReadmeChunk(content, "Overview & uncategorized"),
  );

  for (const mk of await extractMakefileRunCommands(projectPath)) {
    candidateInputs.push({
      line: mk,
      fromRunSection: false,
      sectionProximityScore: 35,
    });
  }

  const readmePort = extractReadmePortsFromText(content);
  const ranked = rankReadmeRunCommandLines(candidateInputs, {
    readmePort,
    parseableChecker: (l) => parseReadmeShellCommand(l) != null,
  });
  const runCommand = ranked[0];
  const runSectionCommands = ranked.length > 1 ? ranked.slice(1) : undefined;

  const lineRange =
    startIdx >= 0 && endIdx <= lines.length
      ? `${startIdx + 1}-${endIdx}`
      : `1-${lines.length}`;
  return {
    sourceRef: path.basename(readmePath),
    lineRange,
    prerequisites: [...new Set(prerequisites)],
    steps,
    runCommand,
    runSectionCommands,
    readmePort,
    rawExcerpt: section.slice(0, 1500),
  };
}

/** Infer required Node version from README or default 18+. */
function inferNodeRequirement(
  readme: ReadmeInstructions | null,
): string | undefined {
  if (!readme) return "18+";
  for (const p of readme.prerequisites) {
    const m =
      p.match(/Node\.?js?\s*(\d+(?:\.\d+)?\+?)/i) ||
      p.match(/(\d+(?:\.\d+)?\+?)/);
    if (m) return m[1];
  }
  return "18+";
}

/** Infer required Python version from README. */
function inferPythonRequirement(
  readme: ReadmeInstructions | null,
): string | undefined {
  if (!readme) return undefined;
  for (const p of readme.prerequisites) {
    const m = p.match(/Python\s*(\d+(?:\.\d+)?\+?)/i);
    if (m) return m[1];
  }
  return undefined;
}

export type PackageManagerName = "npm" | "yarn" | "pnpm" | "bun";

export interface DetectedPackageManager {
  name: PackageManagerName;
  /** From package.json "packageManager" field (e.g. "4.1.0") when present */
  requiredVersion?: string;
}

function nodeModulesPresentForRoots(
  projectPath: string,
  toolingRoot: string,
): boolean {
  return (
    hasNoNodeDependencies(projectPath) ||
    rootOrWorkspaceNodeModulesPresent(projectPath) ||
    rootOrWorkspaceNodeModulesPresent(toolingRoot)
  );
}

/** True if there is nothing to install, or node_modules exists at the project path or at the JS lockfile root (monorepo / workspace install). */
export function nodeModulesPresentForProject(projectPath: string): boolean {
  return nodeModulesPresentForRoots(
    projectPath,
    resolveNodeToolingRoot(projectPath),
  );
}

/** Sync variant for `checkProjectDependencies` (install command selection). */
function packageJsonUsesWorkspaceSpecSync(pkgPath: string): boolean {
  try {
    const raw = fs.readFileSync(pkgPath, "utf-8");
    if (/["']workspace:[^'"]+["']/.test(raw)) return true;
    if (/["']catalog:/.test(raw)) return true;
    const pkg = JSON.parse(raw) as Record<string, unknown>;
    const scan = (rec: unknown): boolean => {
      if (!rec || typeof rec !== "object") return false;
      for (const v of Object.values(rec as Record<string, unknown>)) {
        if (typeof v === "string" && v.startsWith("workspace:")) return true;
        if (typeof v === "string" && v.startsWith("catalog:")) return true;
      }
      return false;
    };
    return (
      scan(pkg.dependencies) ||
      scan(pkg.devDependencies) ||
      scan(pkg.optionalDependencies) ||
      scan(pkg.peerDependencies)
    );
  } catch {
    return false;
  }
}

/** True when package.json uses pnpm/yarn workspace specs (`workspace:*`) — plain npm cannot install these. */
async function packageJsonUsesWorkspaceSpec(pkgPath: string): Promise<boolean> {
  try {
    const raw = await fs.promises.readFile(pkgPath, "utf-8");
    if (/["']workspace:[^'"]+["']/.test(raw)) return true;
    if (/["']catalog:/.test(raw)) return true;
    const pkg = JSON.parse(raw) as Record<string, unknown>;
    const scan = (rec: unknown): boolean => {
      if (!rec || typeof rec !== "object") return false;
      for (const v of Object.values(rec as Record<string, unknown>)) {
        if (typeof v === "string" && v.startsWith("workspace:")) return true;
        if (typeof v === "string" && v.startsWith("catalog:")) return true;
      }
      return false;
    };
    return (
      scan(pkg.dependencies) ||
      scan(pkg.devDependencies) ||
      scan(pkg.optionalDependencies) ||
      scan(pkg.peerDependencies)
    );
  } catch {
    return false;
  }
}

/**
 * Detect package manager for a Node project: lockfiles and workspace layout first
 * (npm cannot resolve `workspace:` deps), then packageManager field when ambiguous.
 */
export async function detectPackageManager(
  projectPath: string,
): Promise<DetectedPackageManager | null> {
  const leafPkgPath = path.join(projectPath, "package.json");
  if (!(await existsAsync(leafPkgPath))) return null;

  const toolingRoot = resolveNodeToolingRoot(projectPath);
  const rootPkgPath = path.join(toolingRoot, "package.json");

  let fieldTool: PackageManagerName = "npm";
  let fieldRequiredVersion: string | undefined;

  const readPmField = async (
    pkgJsonPath: string,
  ): Promise<{ tool: PackageManagerName; ver?: string } | null> => {
    try {
      const pkg = JSON.parse(
        await fs.promises.readFile(pkgJsonPath, "utf-8"),
      ) as { packageManager?: string };
      const pm = pkg.packageManager;
      if (pm && typeof pm === "string") {
        const match = pm.match(/^(yarn|pnpm|npm|bun)(?:@(.+))?$/i);
        if (match) {
          const t = match[1]!.toLowerCase();
          if (t === "yarn" || t === "pnpm" || t === "npm" || t === "bun") {
            return { tool: t, ver: match[2]?.trim() };
          }
        }
      }
    } catch {
      /* ignore */
    }
    return null;
  };

  const rootField =
    toolingRoot !== path.resolve(projectPath) &&
    (await existsAsync(rootPkgPath))
      ? await readPmField(rootPkgPath)
      : null;
  const leafField = await readPmField(leafPkgPath);
  const chosenField = rootField ?? leafField;
  if (chosenField) {
    fieldTool = chosenField.tool;
    fieldRequiredVersion = chosenField.ver;
  }

  const hasPnpmLock = await existsAsync(
    path.join(toolingRoot, "pnpm-lock.yaml"),
  );
  const hasPnpmWorkspace = await existsAsync(
    path.join(toolingRoot, "pnpm-workspace.yaml"),
  );
  const hasYarnLock = await existsAsync(path.join(toolingRoot, "yarn.lock"));
  const hasYarnrcYml = await existsAsync(path.join(toolingRoot, ".yarnrc.yml"));
  const hasPackageLock = await existsAsync(
    path.join(toolingRoot, "package-lock.json"),
  );
  const hasBunLock =
    (await existsAsync(path.join(toolingRoot, "bun.lock"))) ||
    (await existsAsync(path.join(toolingRoot, "bun.lockb")));
  const usesWorkspaceDeps =
    (await packageJsonUsesWorkspaceSpec(leafPkgPath)) ||
    (toolingRoot !== path.resolve(projectPath) &&
      (await existsAsync(rootPkgPath)) &&
      (await packageJsonUsesWorkspaceSpec(rootPkgPath)));

  let name: PackageManagerName;
  if (hasBunLock) {
    name = "bun";
  } else if (hasPnpmLock || hasPnpmWorkspace) {
    name = "pnpm";
  } else if (hasYarnLock || hasYarnrcYml) {
    name = "yarn";
  } else if (usesWorkspaceDeps) {
    name = "pnpm";
  } else if (hasPackageLock) {
    name = "npm";
  } else {
    name = fieldTool;
  }

  const requiredVersion = fieldTool === name ? fieldRequiredVersion : undefined;

  return { name, requiredVersion: requiredVersion || undefined };
}

/** Strip pnpm/yarn integrity suffix from packageManager field: "10.15.1+sha512...." → "10.15.1". */
function normalizePackageManagerSemver(spec: string): string {
  return spec.replace(/^v/i, "").trim().split("+")[0]!.trim();
}

/** Check if installed version string matches required (e.g. "4.1.0" matches "4.1.0", "1.22.19" does not match "4.1.0"). */
function versionMatchesRequired(installed: string, required: string): boolean {
  const v = normalizePackageManagerSemver(installed);
  const r = normalizePackageManagerSemver(required);
  if (v === r) return true;
  const vParts = v.split(".").map((n) => parseInt(n, 10));
  const rParts = r.split(".").map((n) => parseInt(n, 10));
  for (let i = 0; i < Math.max(vParts.length, rParts.length); i++) {
    const a = vParts[i] ?? 0;
    const b = rParts[i] ?? 0;
    if (Number.isNaN(a) || Number.isNaN(b)) return v === r;
    if (a > b) return true;
    if (a < b) return false;
  }
  return true;
}

/** Prepend rustup/CARGO_HOME bin dirs when missing (deduped). */
export function prependRustToolBinsToPath(basePath: string): string {
  const extra = rustupStyleBinDirs();
  if (extra.length === 0) return basePath;
  const parts = basePath.split(path.delimiter).filter(Boolean);
  const seen = new Set(parts.map((p) => p.toLowerCase()));
  const toAdd = extra.filter((d) => !seen.has(d.toLowerCase()));
  if (toAdd.length === 0) return basePath;
  return [...toAdd, ...parts].join(path.delimiter);
}

function dedupePathSegments(merged: string): string {
  const parts = merged.split(path.delimiter).filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const k = p.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out.join(path.delimiter);
}

const CARGO_DEPTH_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "target",
  "dist",
  "build",
  ".venv",
  "venv",
  "__pycache__",
  ".cargo",
]);

/**
 * True if any `Cargo.toml` exists at the project root or up to `maxDepth` directory levels below it
 * (covers monorepos with nested crates, e.g. `src-tauri/Cargo.toml` several levels deep).
 */
export function projectTreeHasCargoTomlWithinDepth(
  projectRoot: string,
  maxDepth: number,
): boolean {
  const root = path.resolve(projectRoot);
  function walkDir(dir: string, depth: number): boolean {
    if (depth > maxDepth) return false;
    try {
      if (fs.existsSync(path.join(dir, "Cargo.toml"))) return true;
    } catch {
      /* ignore */
    }
    if (depth >= maxDepth) return false;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (CARGO_DEPTH_SKIP_DIRS.has(e.name)) continue;
      if (walkDir(path.join(dir, e.name), depth + 1)) return true;
    }
    return false;
  }
  return walkDir(root, 0);
}

/** Cached Machine+User PATH (registry); avoids spawning PowerShell on every probe during analyze. */
let cachedWinLoginPathPrefix: string | null | undefined;

function getWinLoginPathPrefix(): string {
  if (process.platform !== "win32") return "";
  if (cachedWinLoginPathPrefix !== undefined) {
    return cachedWinLoginPathPrefix ?? "";
  }
  try {
    const out = execSync(
      `powershell.exe -NoProfile -NonInteractive -Command "$m=[Environment]::ExpandEnvironmentVariables([Environment]::GetEnvironmentVariable('Path','Machine')); $u=[Environment]::ExpandEnvironmentVariables([Environment]::GetEnvironmentVariable('Path','User')); Write-Output ($m + ';' + $u)"`,
      {
        encoding: "utf8",
        timeout: 12000,
        windowsHide: true,
      },
    ).trim();
    cachedWinLoginPathPrefix = out || null;
  } catch {
    cachedWinLoginPathPrefix = null;
  }
  return cachedWinLoginPathPrefix ?? "";
}

export type CargoResolveSource =
  | "registry"
  | "override"
  | "known-dir"
  | "none";

export interface ResolveCargoExeResult {
  cargoExe: string | null;
  source: CargoResolveSource;
  /** Best-effort; used for install env */
  cargoHome?: string;
  rustupHome?: string;
}

let cachedCargoResolve: { key: string; result: ResolveCargoExeResult } | null =
  null;

function cargoResolveCacheKey(): string {
  try {
    const s = getSettings();
    return [
      s.rustCargoBinDir ?? "",
      process.env.CARGO_HOME ?? "",
      process.env.RUSTUP_HOME ?? "",
      getWinLoginPathPrefix(),
    ].join("\x1e");
  } catch {
    return "";
  }
}

function normalizeUserCargoOverride(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  const p = path.resolve(raw.trim());
  try {
    const st = fs.statSync(p);
    if (st.isFile() && p.toLowerCase().endsWith(".exe")) return p;
    if (st.isDirectory()) {
      const exe = path.join(p, "cargo.exe");
      if (fs.existsSync(exe)) return exe;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function dirContainsCargoExe(dir: string): boolean {
  try {
    const exe = path.join(dir, "cargo.exe");
    if (fs.existsSync(exe)) return true;
    if (process.platform !== "win32") {
      const unix = path.join(dir, "cargo");
      return fs.existsSync(unix);
    }
  } catch {
    /* ignore */
  }
  return false;
}

function deriveCargoEnvFromCargoExe(
  cargoExe: string,
): Pick<ResolveCargoExeResult, "cargoHome" | "rustupHome"> {
  const norm = cargoExe.replace(/\\/g, "/").toLowerCase();
  const home = os.homedir();
  if (process.env.CARGO_HOME) {
    return {
      cargoHome: process.env.CARGO_HOME,
      rustupHome: process.env.RUSTUP_HOME ?? path.join(home, ".rustup"),
    };
  }
  if (norm.includes("/.cargo/bin/cargo")) {
    const cargoHome = path.join(home, ".cargo");
    return {
      cargoHome,
      rustupHome: process.env.RUSTUP_HOME ?? path.join(home, ".rustup"),
    };
  }
  const binDir = path.dirname(cargoExe);
  if (path.basename(binDir).toLowerCase() === "bin") {
    const parent = path.dirname(binDir);
    if (path.basename(parent).toLowerCase() === ".cargo") {
      return {
        cargoHome: parent,
        rustupHome: process.env.RUSTUP_HOME ?? path.join(home, ".rustup"),
      };
    }
  }
  return {
    cargoHome: path.join(home, ".cargo"),
    rustupHome: process.env.RUSTUP_HOME ?? path.join(home, ".rustup"),
  };
}

/**
 * Directories that may contain `cargo` / `cargo.exe`, in discovery order.
 * Only includes directories that actually contain a cargo executable.
 */
export function rustupStyleBinDirs(): string[] {
  const dirs: string[] = [];
  const pushIfCargo = (d: string) => {
    const trimmed = d.trim();
    if (!trimmed) return;
    if (!dirContainsCargoExe(trimmed)) return;
    dirs.push(path.normalize(trimmed));
  };

  try {
    const overrideExe = normalizeUserCargoOverride(getSettings().rustCargoBinDir);
    if (overrideExe) {
      pushIfCargo(path.dirname(overrideExe));
      return dedupeDirsKeepOrder(dirs);
    }
  } catch {
    /* ignore */
  }

  const cargoHome = process.env.CARGO_HOME;
  if (cargoHome) {
    pushIfCargo(path.join(cargoHome, "bin"));
  }
  pushIfCargo(path.join(os.homedir(), ".cargo", "bin"));

  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles;
    if (pf) {
      try {
        for (const name of fs.readdirSync(pf)) {
          if (!/^rust/i.test(name)) continue;
          pushIfCargo(path.join(pf, name, "bin"));
        }
      } catch {
        /* ignore */
      }
    }
    const programData = process.env.ProgramData;
    if (programData) {
      pushIfCargo(path.join(programData, "chocolatey", "bin"));
    }
    pushIfCargo(path.join(os.homedir(), "scoop", "shims"));
  }

  return dedupeDirsKeepOrder(dirs);
}

function dedupeDirsKeepOrder(dirs: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of dirs) {
    const k = d.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(d);
  }
  return out;
}

/**
 * Resolve `cargo.exe` on Windows (and `cargo` on other platforms) for prerequisite checks and installs.
 * Result is cached until {@link invalidateCargoResolverCache} or relevant inputs change.
 */
export function resolveCargoExe(): ResolveCargoExeResult {
  const key = cargoResolveCacheKey();
  if (cachedCargoResolve?.key === key) {
    return cachedCargoResolve.result;
  }

  const overrideExe = normalizeUserCargoOverride(getSettings().rustCargoBinDir);
  if (overrideExe) {
    const envs = deriveCargoEnvFromCargoExe(overrideExe);
    const result: ResolveCargoExeResult = {
      cargoExe: overrideExe,
      source: "override",
      ...envs,
    };
    cachedCargoResolve = { key, result };
    return result;
  }

  if (process.platform !== "win32") {
    const tail = process.env.PATH ?? "";
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: tail, Path: tail };
    try {
      const stdout = execSync("command -v cargo", {
        encoding: "utf8",
        timeout: 8000,
        shell: true,
        env,
      });
      const first = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((l) => l.length > 0);
      if (first && fs.existsSync(first)) {
        const envs = deriveCargoEnvFromCargoExe(first);
        const result: ResolveCargoExeResult = {
          cargoExe: first,
          source: "registry",
          ...envs,
        };
        cachedCargoResolve = { key, result };
        return result;
      }
    } catch {
      /* fall through */
    }
    for (const d of rustupStyleBinDirs()) {
      const unix = path.join(d, "cargo");
      if (fs.existsSync(unix)) {
        const envs = deriveCargoEnvFromCargoExe(unix);
        const result: ResolveCargoExeResult = {
          cargoExe: unix,
          source: "known-dir",
          ...envs,
        };
        cachedCargoResolve = { key, result };
        return result;
      }
    }
    const none: ResolveCargoExeResult = { cargoExe: null, source: "none" };
    cachedCargoResolve = { key, result: none };
    return none;
  }

  const rawTail = process.env.PATH ?? process.env.Path ?? "";
  const mergedPath = prependRustToolBinsToPath(
    augmentPathWithWinLoginPath(rawTail),
  );
  const runEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: mergedPath,
    Path: mergedPath,
  };
  try {
    const stdout = execSync("where.exe cargo", {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
      env: runEnv,
    });
    const first = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((l) => l.length > 0 && !/^INFO:/i.test(l));
    if (first && fs.existsSync(first)) {
      const envs = deriveCargoEnvFromCargoExe(first);
      const result: ResolveCargoExeResult = {
        cargoExe: first,
        source: "registry",
        ...envs,
      };
      cachedCargoResolve = { key, result };
      return result;
    }
  } catch {
    /* where found nothing */
  }

  for (const d of rustupStyleBinDirs()) {
    const exe = path.join(d, "cargo.exe");
    try {
      if (fs.existsSync(exe)) {
        const envs = deriveCargoEnvFromCargoExe(exe);
        const result: ResolveCargoExeResult = {
          cargoExe: exe,
          source: "known-dir",
          ...envs,
        };
        cachedCargoResolve = { key, result };
        return result;
      }
    } catch {
      /* ignore */
    }
  }

  const none: ResolveCargoExeResult = { cargoExe: null, source: "none" };
  cachedCargoResolve = { key, result: none };
  return none;
}

/** Call when `rustCargoBinDir` (or related env) changes so discovery re-runs. */
export function invalidateCargoResolverCache(): void {
  cachedCargoResolve = null;
}

/**
 * True if `cargo --version` succeeds with the same PATH as prerequisite checks and npm installs
 * ({@link buildPmToolPathEnv}). Use this for install gating — {@link resolveCargoExe} alone uses a
 * narrower PATH and can disagree with the Rust prerequisite row.
 */
export function isCargoVersionCheckPassing(projectPath: string): boolean {
  return runVersionCheck("cargo --version", projectPath).success;
}

/**
 * Resolve cargo for Windows npm installs: try {@link resolveCargoExe}, then `where.exe cargo` using the
 * full install spawn env (Node + Corepack + rust bins + registry PATH — same as {@link buildPmToolPathEnv}).
 */
export function resolveCargoExeForInstallEnv(
  installEnv: NodeJS.ProcessEnv,
): ResolveCargoExeResult {
  const primary = resolveCargoExe();
  if (primary.cargoExe) return primary;
  if (process.platform !== "win32") {
    return { cargoExe: null, source: "none" };
  }
  const pathStr = installEnv.PATH ?? installEnv.Path ?? "";
  const runEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...installEnv,
    PATH: pathStr,
    Path: pathStr,
  };
  try {
    const stdout = execSync("where.exe cargo", {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
      env: runEnv,
    });
    const first = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((l) => l.length > 0 && !/^INFO:/i.test(l));
    if (first && fs.existsSync(first)) {
      const envs = deriveCargoEnvFromCargoExe(first);
      return {
        cargoExe: first,
        source: "registry",
        ...envs,
      };
    }
  } catch {
    /* where found nothing */
  }
  return { cargoExe: null, source: "none" };
}

/**
 * Packaged Electron often inherits a truncated PATH. Merge Machine+User PATH from
 * the registry (same as a login shell) so tools like cargo/scoop/choco shims resolve.
 */
export function augmentPathWithWinLoginPath(tail: string): string {
  if (process.platform !== "win32") return tail;
  const prefix = getWinLoginPathPrefix();
  if (!prefix) return tail;
  return dedupePathSegments(`${prefix}${path.delimiter}${tail}`);
}

/** PATH for corepack/pnpm/yarn: real Node bin first (corepack shims), then corepack home, then AppData\\npm—matches install spawns in setup-run-service. */
export function buildPmToolPathEnv(
  projectPath: string,
  base: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const nodeBinDir = getRealNodeBinDir(projectPath);
  const parts: string[] = [];
  if (nodeBinDir) parts.push(nodeBinDir);
  for (const binDir of rustupStyleBinDirs()) {
    if (!parts.some((p) => p.toLowerCase() === binDir.toLowerCase())) {
      parts.push(binDir);
    }
  }
  parts.push(path.join(os.homedir(), ".corepack", "bin"));
  const appDataNpm = process.env.APPDATA
    ? path.join(process.env.APPDATA, "npm")
    : "";
  if (appDataNpm) parts.push(appDataNpm);
  const rawTail = base.PATH ?? base.Path ?? "";
  const tail =
    process.platform === "win32"
      ? augmentPathWithWinLoginPath(rawTail)
      : rawTail;
  if (tail) parts.push(tail);
  const mergedPath = parts.join(path.delimiter);
  const env: NodeJS.ProcessEnv = {
    ...base,
    PWD: projectPath,
    PATH: mergedPath,
    Path: mergedPath,
  };
  // If the cloned project does not declare its own `packageManager` field,
  // prevent corepack from walking up to an ancestor (e.g. an enclosing IDE
  // workspace) and picking up an unrelated packageManager pin.
  if (!projectDeclaresOwnPackageManagerSync(projectPath)) {
    env.COREPACK_ENABLE_PROJECT_SPEC = "0";
  }
  return env;
}

function projectDeclaresOwnPackageManagerSync(projectRoot: string): boolean {
  try {
    const pkgPath = path.join(projectRoot, "package.json");
    const raw = fs.readFileSync(pkgPath, "utf-8");
    const parsed = JSON.parse(raw) as { packageManager?: unknown };
    return (
      typeof parsed.packageManager === "string" &&
      parsed.packageManager.length > 0
    );
  } catch {
    return false;
  }
}

function runCommandInCwdWithOutput(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): { success: boolean; stdout: string; status: number | null } {
  try {
    const stdout = execSync(command, {
      cwd,
      encoding: "utf8",
      timeout: 30000,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "ignore"],
      env,
    });
    return { success: true, stdout: (stdout || "").trim(), status: 0 };
  } catch {
    return { success: false, stdout: "", status: 1 };
  }
}

function clearVersionCheckCache(command: string): void {
  const prefix = command.trim().toLowerCase();
  versionCache.delete(prefix);
  for (const k of [...versionCache.keys()]) {
    if (k.startsWith(`${prefix}@@`)) versionCache.delete(k);
  }
}

/** Prepend a single directory to process.env.PATH; never allow dropping Windows system32. */
function safePathPrepend(newDir: string): void {
  const current = process.env.PATH ?? "";
  const nd = newDir.trim();
  if (!nd) return;
  if (current.toLowerCase().includes(nd.toLowerCase())) return;
  process.env.PATH = `${nd}${path.delimiter}${current}`;
  if (
    process.platform === "win32" &&
    !process.env.PATH.toLowerCase().includes("system32")
  ) {
    process.env.PATH = current;
    logger.warn("[PATH] Reverted: modification dropped system32");
  }
}

function prependPathEntries(entries: string[]): void {
  const currentPath = process.env.PATH ?? "";
  const pathParts = currentPath.split(path.delimiter).filter(Boolean);
  const normalized = new Set(pathParts.map((p) => p.toLowerCase()));
  const toPrepend: string[] = [];
  for (const entry of entries) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!normalized.has(key)) {
      toPrepend.push(trimmed);
      normalized.add(key);
    }
  }
  for (let i = toPrepend.length - 1; i >= 0; i--) {
    safePathPrepend(toPrepend[i]!);
  }
}

function getCorepackShimCandidates(projectPath: string): string[] {
  const candidates: string[] = [];
  const nodeBinDir = getRealNodeBinDir(projectPath);
  if (nodeBinDir) candidates.push(nodeBinDir);
  const derivedNodeBin = runCommandInCwdWithOutput(
    `node -e "console.log(require('node:path').dirname(process.argv[0]))"`,
    projectPath,
    { ...process.env, PWD: projectPath },
  ).stdout;
  if (derivedNodeBin) candidates.push(derivedNodeBin);
  const appDataNpm = path.join(process.env.APPDATA || "", "npm");
  if (appDataNpm) candidates.push(appDataNpm);
  candidates.push(path.join(os.homedir(), ".corepack", "bin"));
  return candidates;
}

function runCorepackEnableInstallPrepare(
  projectPath: string,
  tool: "pnpm" | "yarn",
  semverOnly: string,
  fixEnv: NodeJS.ProcessEnv,
): void {
  try {
    execSync("corepack enable", {
      cwd: projectPath,
      encoding: "utf-8",
      timeout: 30_000,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: fixEnv,
    });
  } catch {
    /* ignore */
  }
  try {
    execSync("corepack install", {
      cwd: projectPath,
      encoding: "utf-8",
      timeout: 120_000,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: fixEnv,
    });
  } catch {
    /* ignore */
  }
  const semver = semverOnly.trim();
  const spec = semver && /^[\d.]/.test(semver) ? semver : "latest";
  try {
    execSync(`corepack prepare ${tool}@${spec} --activate`, {
      cwd: projectPath,
      encoding: "utf-8",
      timeout: 120_000,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: fixEnv,
    });
    logger.debug(`[COREPACK] corepack prepare ${tool}@${spec} --activate ok`);
  } catch (e) {
    logger.debug(
      `[COREPACK] corepack prepare ${tool} failed:`,
      (e as Error).message?.slice(0, 200),
    );
  }
}

function logDirectPmVersionAndWhich(
  projectPath: string,
  cmd: "pnpm" | "yarn",
): void {
  try {
    const out = execSync(`${cmd} --version`, {
      cwd: projectPath,
      encoding: "utf-8",
      timeout: 5000,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env },
    }).trim();
    logger.debug(`[COREPACK] direct ${cmd} check (default PATH):`, out);
  } catch {
    logger.debug(`[COREPACK] direct ${cmd} check (default PATH): failed`);
  }
  if (process.platform === "win32") {
    try {
      const which = execSync(`where.exe ${cmd}`, {
        encoding: "utf-8",
        timeout: 5000,
        shell: true,
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env },
      }).trim();
      logger.debug(`[COREPACK] ${cmd} location (default PATH):`, which);
    } catch {
      logger.debug(`[COREPACK] where.exe ${cmd} (default PATH): failed`);
    }
  }
}

/** Build prerequisite steps and run version checks. */
async function checkPrerequisites(
  projectPath: string,
  signature: ReturnType<typeof getFileSignature>,
  projectType: string,
  readme: ReadmeInstructions | null,
  packageManager: DetectedPackageManager | null,
): Promise<PrerequisiteStep[]> {
  const steps: PrerequisiteStep[] = [];
  const needsGit = fs.existsSync(path.join(projectPath, ".git"));
  const needsNode = projectType.startsWith("node") || signature.hasPackageJson;
  const needsPython =
    projectType.startsWith("python") ||
    signature.hasRequirementsTxt ||
    signature.hasPyprojectToml ||
    signature.hasPipfile;
  const needsDocker =
    (await existsAsync(path.join(projectPath, "Dockerfile"))) ||
    signature.hasDockerCompose ||
    (await existsAsync(path.join(projectPath, "compose.yml")));
  const nodeReq = inferNodeRequirement(readme);
  const pythonReq = inferPythonRequirement(readme);

  if (needsGit) {
    const { stdout, success } = runVersionCheck("git --version", projectPath);
    steps.push({
      id: "prereq_git",
      kind: "prerequisite",
      title: "Git",
      status: success ? "pass" : "fail",
      actionType: "guide",
      installedVersion: success ? stdout.trim() : undefined,
      verifyCommand: "git --version",
      downloadLink: "https://git-scm.com/download/win",
      isRequired: true,
      description: success
        ? undefined
        : "Git is required to clone and update repositories. Install Git, then re-check.",
    });
  }

  if (needsNode) {
    const { stdout, success } = runVersionCheck("node --version", projectPath);
    const major = parseMajorVersion(stdout);
    const meets = major != null && versionMeetsRequirement(major, nodeReq);
    steps.push({
      id: "prereq_node",
      kind: "prerequisite",
      title: "Node.js",
      status: success && meets ? "pass" : "fail",
      actionType: "guide",
      requiredVersion: nodeReq,
      installedVersion: success ? stdout : undefined,
      verifyCommand: "node --version",
      downloadLink: "https://nodejs.org/",
      description:
        success && meets
          ? undefined
          : `Node.js ${nodeReq ?? "18+"} required. You have ${stdout || "not installed"}. Download the latest from nodejs.org`,
    });

    if (packageManager?.name === "yarn") {
      const required = packageManager.requiredVersion;
      if (required) {
        invalidatePackageManagerVersionCaches();
        const fixEnvEarly = buildPmToolPathEnv(projectPath, process.env);
        const semverEarly = normalizePackageManagerSemver(required);
        runCorepackEnableInstallPrepare(
          projectPath,
          "yarn",
          semverEarly,
          fixEnvEarly,
        );
      }
      let { stdout: yarnOut, success: yarnOk } = runVersionCheck(
        "yarn --version",
        projectPath,
      );
      let installed = (yarnOut || "").trim().replace(/^v/, "");
      let versionOk =
        !required || versionMatchesRequired(installed || "0", required);

      const tryCorepackFixYarn = () => {
        logger.debug(
          "[COREPACK] Running corepack install for yarn in",
          projectPath,
        );
        invalidateVersionCache();
        const nodeBinDir = getRealNodeBinDir(projectPath);
        const fixEnv = buildPmToolPathEnv(projectPath, process.env);
        const semverOnly = required
          ? normalizePackageManagerSemver(required)
          : "";
        runCorepackEnableInstallPrepare(
          projectPath,
          "yarn",
          semverOnly,
          fixEnv,
        );
        if (
          nodeBinDir &&
          !(process.env.PATH ?? "")
            .toLowerCase()
            .includes(nodeBinDir.toLowerCase())
        ) {
          safePathPrepend(nodeBinDir);
        }
        prependPathEntries(getCorepackShimCandidates(projectPath));
        clearVersionCheckCache("yarn --version");
        logDirectPmVersionAndWhich(projectPath, "yarn");
        try {
          const recheckEnv = buildPmToolPathEnv(projectPath, process.env);
          const recheck = execSync("yarn --version", {
            cwd: projectPath,
            env: recheckEnv,
            encoding: "utf-8",
            timeout: 10000,
            shell: process.platform === "win32",
            stdio: ["ignore", "pipe", "ignore"],
          });
          yarnOut = (recheck || "").trim();
          yarnOk = true;
          logger.debug("[COREPACK] yarn version after fix (pm PATH):", yarnOut);
          if (process.platform === "win32") {
            try {
              const whichPm = execSync("where.exe yarn", {
                encoding: "utf-8",
                timeout: 5000,
                shell: true,
                stdio: ["ignore", "pipe", "ignore"],
                env: recheckEnv,
              }).trim();
              logger.debug("[COREPACK] yarn location (pm PATH):", whichPm);
            } catch {
              logger.debug("[COREPACK] where.exe yarn (pm PATH): failed");
            }
          }
        } catch {
          yarnOut = "";
          yarnOk = false;
          logger.debug("[COREPACK] yarn still not found after fix");
        }
        installed = (yarnOut || "").trim().replace(/^v/, "");
        versionOk =
          !required || versionMatchesRequired(installed || "0", required);
      };

      if (!yarnOk) tryCorepackFixYarn();
      if (yarnOk && !versionOk && required) tryCorepackFixYarn();

      let status: SetupStepStatus =
        yarnOk && versionOk ? "pass" : "fail";
      let description: string | undefined;
      if (status === "fail" && required && yarnOk && installed && !versionOk) {
        description = `Yarn ${required} required, you have ${installed}. Run: npm install -g yarn@${required}`;
      } else if (status === "fail" && !yarnOk) {
        description =
          "Yarn required but not installed. Run: npm install -g yarn";
      }
      if (status === "fail" && !yarnOk && runVersionCheck("npm --version", projectPath).success) {
        status = "warning";
        description =
          "Yarn is not available on PATH, but npm is. Node installs will use npm instead.";
      }
      steps.push({
        id: "prereq_yarn",
        kind: "prerequisite",
        title: "Yarn",
        status,
        actionType: "guide",
        requiredVersion: required,
        installedVersion: yarnOk ? (yarnOut?.trim() ?? undefined) : undefined,
        verifyCommand: "yarn --version",
        downloadLink: "https://yarnpkg.com/getting-started/install",
        isRequired: true,
        installCommand: "corepack enable",
        description,
      });
    } else if (packageManager?.name === "pnpm") {
      const required = packageManager.requiredVersion;
      if (required) {
        invalidatePackageManagerVersionCaches();
        const fixEnvEarly = buildPmToolPathEnv(projectPath, process.env);
        const semverEarly = normalizePackageManagerSemver(required);
        runCorepackEnableInstallPrepare(
          projectPath,
          "pnpm",
          semverEarly,
          fixEnvEarly,
        );
      }
      let { stdout: pnpmOut, success: pnpmOk } = runVersionCheck(
        "pnpm --version",
        projectPath,
      );
      let installed = (pnpmOut || "").trim().replace(/^v/, "");
      let versionOk =
        !required || versionMatchesRequired(installed || "0", required);

      const tryCorepackFix = () => {
        logger.debug("[COREPACK] Running corepack install in", projectPath);
        invalidateVersionCache();
        const nodeBinDir = getRealNodeBinDir(projectPath);
        const fixEnv = buildPmToolPathEnv(projectPath, process.env);
        const semverOnly = required
          ? normalizePackageManagerSemver(required)
          : "";
        runCorepackEnableInstallPrepare(
          projectPath,
          "pnpm",
          semverOnly,
          fixEnv,
        );
        logger.debug("[COREPACK] corepack install / prepare step finished");
        if (
          nodeBinDir &&
          !(process.env.PATH ?? "")
            .toLowerCase()
            .includes(nodeBinDir.toLowerCase())
        ) {
          safePathPrepend(nodeBinDir);
        }
        prependPathEntries(getCorepackShimCandidates(projectPath));
        clearVersionCheckCache("pnpm --version");
        logDirectPmVersionAndWhich(projectPath, "pnpm");
        try {
          const recheckEnv = buildPmToolPathEnv(projectPath, process.env);
          const recheck = execSync("pnpm --version", {
            cwd: projectPath,
            env: recheckEnv,
            encoding: "utf-8",
            timeout: 10000,
            shell: process.platform === "win32",
            stdio: ["ignore", "pipe", "ignore"],
          });
          pnpmOut = (recheck || "").trim();
          pnpmOk = true;
          logger.debug("[COREPACK] pnpm version after fix (pm PATH):", pnpmOut);
          if (process.platform === "win32") {
            try {
              const whichPm = execSync("where.exe pnpm", {
                encoding: "utf-8",
                timeout: 5000,
                shell: true,
                stdio: ["ignore", "pipe", "ignore"],
                env: recheckEnv,
              }).trim();
              logger.debug("[COREPACK] pnpm location (pm PATH):", whichPm);
            } catch {
              logger.debug("[COREPACK] where.exe pnpm (pm PATH): failed");
            }
          }
        } catch {
          pnpmOut = "";
          pnpmOk = false;
          logger.debug("[COREPACK] pnpm still not found after fix");
        }
        installed = (pnpmOut || "").trim().replace(/^v/, "");
        versionOk =
          !required || versionMatchesRequired(installed || "0", required);
      };

      if (!pnpmOk) {
        logger.debug("[COREPACK] pnpm not found, attempting fix");
        tryCorepackFix();
      }
      if (pnpmOk && !versionOk && required) {
        logger.debug(
          "[COREPACK] pnpm version mismatch:",
          installed,
          "need",
          required,
        );
        tryCorepackFix();
      }

      let status: SetupStepStatus = pnpmOk && versionOk ? "pass" : "fail";
      let description: string | undefined;
      if (status === "fail" && required && pnpmOk && installed && !versionOk) {
        description = `pnpm ${required} required, you have ${installed}. Run: npm install -g pnpm@${required}`;
      } else if (status === "fail" && !pnpmOk) {
        description =
          "pnpm required but not installed. Run: npm install -g pnpm";
      }
      if (
        status === "fail" &&
        !pnpmOk &&
        runVersionCheck("npm --version", projectPath).success
      ) {
        status = "warning";
        description =
          "pnpm is not available on PATH, but npm is. Node installs will use npm instead.";
      }
      steps.push({
        id: "prereq_pnpm",
        kind: "prerequisite",
        title: "pnpm",
        status,
        actionType: "guide",
        requiredVersion: required,
        installedVersion: pnpmOk ? (pnpmOut?.trim() ?? undefined) : undefined,
        verifyCommand: "pnpm --version",
        downloadLink: "https://pnpm.io/installation",
        isRequired: true,
        installCommand: "corepack enable",
        description,
      });
    } else if (packageManager?.name === "bun") {
      const required = packageManager.requiredVersion;
      let { stdout: bunOut, success: bunOk } = runVersionCheck(
        "bun --version",
        projectPath,
      );
      let installed = (bunOut || "").trim().replace(/^v/, "");
      let versionOk =
        !required || versionMatchesRequired(installed || "0", required);
      if ((!bunOk || (required && !versionOk)) && runVersionCheck("corepack --version", projectPath).success) {
        runVersionCheck("corepack enable", projectPath);
        runVersionCheck("corepack install", projectPath);
        ({ stdout: bunOut, success: bunOk } = runVersionCheck(
          "bun --version",
          projectPath,
        ));
        installed = (bunOut || "").trim().replace(/^v/, "");
        versionOk =
          !required || versionMatchesRequired(installed || "0", required);
      }
      const status: SetupStepStatus = bunOk && versionOk ? "pass" : "fail";
      let description: string | undefined;
      if (status === "fail" && required && bunOk && installed && !versionOk) {
        description = `Bun ${required} required, you have ${installed}. Install or upgrade Bun from bun.sh.`;
      } else if (status === "fail" && !bunOk) {
        description = "Bun required but not installed. Install from bun.sh/install.";
      }
      steps.push({
        id: "prereq_bun",
        kind: "prerequisite",
        title: "Bun",
        status,
        actionType: "guide",
        requiredVersion: required,
        installedVersion: bunOk ? (bunOut?.trim() ?? undefined) : undefined,
        verifyCommand: "bun --version",
        downloadLink: "https://bun.sh/docs/installation",
        isRequired: true,
        installCommand: "bun --version",
        description,
      });
    }
  }

  if (needsPython) {
    const pyCmd =
      process.platform === "win32" ? "python --version" : "python3 --version";
    const { stdout, success } = runVersionCheck(pyCmd, projectPath);
    if (!success) {
      const alt =
        process.platform === "win32" ? "py -3 --version" : "python --version";
      const altOut = runVersionCheck(alt, projectPath);
      if (altOut.success) {
        const major = parseMajorVersion(altOut.stdout);
        const meets =
          major != null && versionMeetsRequirement(major, pythonReq);
        steps.push({
          id: "prereq_python",
          kind: "prerequisite",
          title: "Python",
          status: meets ? "pass" : "fail",
          actionType: "guide",
          requiredVersion: pythonReq,
          installedVersion: altOut.stdout,
          verifyCommand: alt,
          downloadLink: "https://www.python.org/downloads/",
          description: meets
            ? undefined
            : `Python ${pythonReq ?? "3+"} required. You have ${altOut.stdout}. Download the latest from python.org/downloads/`,
        });
      } else {
        steps.push({
          id: "prereq_python",
          kind: "prerequisite",
          title: "Python",
          status: "fail",
          actionType: "guide",
          requiredVersion: pythonReq,
          verifyCommand: pyCmd,
          downloadLink: "https://www.python.org/downloads/",
          description: `Python ${pythonReq ?? "3+"} required but not found. Install from python.org/downloads/`,
        });
      }
    } else {
      const major = parseMajorVersion(stdout);
      const meets = major != null && versionMeetsRequirement(major, pythonReq);
      steps.push({
        id: "prereq_python",
        kind: "prerequisite",
        title: "Python",
        status: meets ? "pass" : "fail",
        actionType: "guide",
        requiredVersion: pythonReq,
        installedVersion: stdout,
        verifyCommand: pyCmd,
        downloadLink: "https://www.python.org/downloads/",
        description: meets
          ? undefined
          : `Python ${pythonReq ?? "3+"} required. You have ${stdout}. Download the latest from python.org/downloads/`,
      });
    }
  }

  if (fs.existsSync(path.join(projectPath, "uv.lock"))) {
    const py = process.platform === "win32" ? "python" : "python3";
    let uv = runVersionCheck("uv --version", projectPath);
    // `pip install uv` can leave uv off PATH on Windows; launches then use `python -m uv`.
    if (!uv.success && process.platform === "win32") {
      uv = runVersionCheck("python -m uv --version", projectPath);
    }
    const installCommand = `${py} -m pip install uv`;
    steps.push({
      id: "prereq_uv",
      kind: "prerequisite",
      title: "uv",
      status: uv.success ? "pass" : "fail",
      actionType: "guide",
      installedVersion: uv.success ? uv.stdout : undefined,
      verifyCommand: "uv --version",
      downloadLink: "https://docs.astral.sh/uv/getting-started/installation/",
      installCommand,
      description: uv.success
        ? undefined
        : `This project uses uv to install its Python packages. Run: ${installCommand}`,
    });
  }

  if (needsDocker) {
    const { stdout, success } = runVersionCheck(
      "docker --version",
      projectPath,
    );
    steps.push({
      id: "prereq_docker",
      kind: "prerequisite",
      title: "Docker Desktop",
      status: success ? "pass" : "fail",
      actionType: "guide",
      installedVersion: success
        ? stdout.replace(/Docker version\s*/i, "").trim()
        : undefined,
      verifyCommand: "docker --version",
      downloadLink: "https://www.docker.com/products/docker-desktop/",
      // Docker is a helpful tool, not a build prerequisite. Missing Docker should never block npm install or Run.
      isRequired: false,
      optionalNote:
        "Recommended when using Docker-based services, but the dev server can usually run without it.",
    });
  }

  const needsDotnet = signature.hasCsproj || signature.hasSln;
  if (needsDotnet) {
    const dotnetVersion = runVersionCheck("dotnet --version", projectPath);
    const dotnetSdks = runVersionCheck("dotnet --list-sdks", projectPath);
    const sdkVersions = dotnetSdks.success
      ? parseDotnetSdkVersions(dotnetSdks.stdout)
      : [];
    const sortedSdkVersions = [...sdkVersions].sort(compareSemverLike);
    const highestSdk =
      sortedSdkVersions.length > 0
        ? sortedSdkVersions[sortedSdkVersions.length - 1]
        : undefined;
    const installedMajor = highestSdk ? parseDotnetSdkMajor(highestSdk) : null;
    const requiredMajor = await inferDotnetRequiredMajor(
      projectPath,
      signature,
    );
    const meetsRequired =
      installedMajor != null &&
      (requiredMajor == null || installedMajor >= requiredMajor);
    let description: string | undefined;
    if (!dotnetVersion.success) {
      description =
        ".NET SDK is required but dotnet is not installed. Install from dotnet.microsoft.com/download/ and restart your terminal.";
    } else if (installedMajor == null) {
      description =
        ".NET runtime was detected, but no SDKs were found (`dotnet --list-sdks` is empty). Install a .NET SDK (runtime alone is not enough).";
    } else if (requiredMajor != null && installedMajor < requiredMajor) {
      description = `.NET ${requiredMajor}+ SDK required by this repository. Installed SDK: ${highestSdk}. Install .NET ${requiredMajor} SDK from dotnet.microsoft.com/download/.`;
    }
    steps.push({
      id: "prereq_dotnet",
      kind: "prerequisite",
      title: ".NET SDK",
      status: meetsRequired ? "pass" : "fail",
      actionType: "guide",
      requiredVersion: requiredMajor != null ? `${requiredMajor}+` : undefined,
      installedVersion:
        highestSdk ??
        (dotnetVersion.success ? dotnetVersion.stdout : undefined),
      verifyCommand: "dotnet --list-sdks",
      downloadLink: "https://dotnet.microsoft.com/download",
      isRequired: true,
      description,
    });
  }

  const needsJava =
    signature.hasPomXml ||
    signature.hasBuildGradle ||
    signature.hasBuildGradleKts;
  if (needsJava) {
    const { stdout, success } = runVersionCheck("java --version", projectPath);
    const versionLine = stdout.split("\n")[0] ?? "";
    const match = versionLine.match(/(\d+)(?:\.\d+)*/);
    const major = match ? parseInt(match[1], 10) : null;
    let javaReq: string | undefined;
    try {
      if (signature.hasPomXml) {
        const pom = await fs.promises.readFile(
          path.join(projectPath, "pom.xml"),
          "utf-8",
        );
        const verMatch = pom.match(
          /<(?:maven\.compiler\.source|java\.version)>\s*(\d+)\s*</,
        );
        if (verMatch) javaReq = verMatch[1] + "+";
      }
      if (
        !javaReq &&
        (signature.hasBuildGradle || signature.hasBuildGradleKts)
      ) {
        const gradleFile = signature.hasBuildGradleKts
          ? "build.gradle.kts"
          : "build.gradle";
        const gradle = await fs.promises.readFile(
          path.join(projectPath, gradleFile),
          "utf-8",
        );
        const verMatch = gradle.match(
          /(?:sourceCompatibility|jvmTarget)\s*=\s*["']?(\d+)/,
        );
        if (verMatch) javaReq = verMatch[1] + "+";
      }
    } catch {
      /* ignore */
    }
    const meets =
      major != null && (!javaReq || versionMeetsRequirement(major, javaReq));
    steps.push({
      id: "prereq_java",
      kind: "prerequisite",
      title: "Java (JDK)",
      status: success && meets ? "pass" : "fail",
      actionType: "guide",
      requiredVersion: javaReq,
      installedVersion: success ? versionLine.trim() : undefined,
      verifyCommand: "java --version",
      downloadLink: "https://adoptium.net/",
      isRequired: true,
      description:
        success && meets
          ? undefined
          : `Java ${javaReq ?? "17+"} required. Install a JDK from adoptium.net`,
    });
    if (signature.hasPomXml) {
      const hasMvnw =
        (await existsAsync(path.join(projectPath, "mvnw"))) ||
        (await existsAsync(path.join(projectPath, "mvnw.cmd")));
      if (!hasMvnw) {
        const { stdout: mvnOut, success: mvnOk } = runVersionCheck(
          "mvn --version",
          projectPath,
        );
        steps.push({
          id: "prereq_maven",
          kind: "prerequisite",
          title: "Maven",
          status: mvnOk ? "pass" : "fail",
          actionType: "guide",
          installedVersion: mvnOk ? mvnOut.split("\n")[0]?.trim() : undefined,
          verifyCommand: "mvn --version",
          downloadLink: "https://maven.apache.org/download.cgi",
          isRequired: true,
          description:
            "Maven is required to build this project. Alternatively, add a Maven wrapper (mvnw).",
        });
      }
    }
  }

  const needsGo = signature.hasGoMod;
  if (needsGo) {
    const { stdout, success } = runVersionCheck("go version", projectPath);
    let goReq: string | undefined;
    try {
      const goMod = await fs.promises.readFile(
        path.join(projectPath, "go.mod"),
        "utf-8",
      );
      const verMatch = goMod.match(/^go\s+(\d+\.\d+)/m);
      if (verMatch) goReq = verMatch[1] + "+";
    } catch {
      /* ignore */
    }
    steps.push({
      id: "prereq_go",
      kind: "prerequisite",
      title: "Go",
      status: success ? "pass" : "fail",
      actionType: "guide",
      requiredVersion: goReq,
      installedVersion: success ? stdout.trim() : undefined,
      verifyCommand: "go version",
      downloadLink: "https://go.dev/dl/",
      isRequired: true,
      description: success
        ? undefined
        : "Go is required but not installed. Download from go.dev/dl/",
    });
  }

  const needsRust =
    signature.hasCargoToml ||
    projectTreeHasCargoTomlWithinDepth(projectPath, 3);
  if (needsRust) {
    const { stdout, success } = runVersionCheck("cargo --version", projectPath);
    const rustOptionalForHybridRepo = signature.hasPackageJson;
    steps.push({
      id: "prereq_rust",
      kind: "prerequisite",
      title: "Rust",
      status: success ? "pass" : "fail",
      actionType: "guide",
      installedVersion: success ? stdout.trim() : undefined,
      verifyCommand: "cargo --version",
      downloadLink: "https://rustup.rs/",
      isRequired: !rustOptionalForHybridRepo,
      description: success
        ? undefined
        : rustOptionalForHybridRepo
          ? "Rust not detected. Optional for frontend-only launch in hybrid repos; install with rustup.rs for wasm/native steps."
          : "Rust is required but not installed. Install with rustup.rs",
    });
  }

  const needsFlutter = signature.hasPubspecYaml;
  if (needsFlutter) {
    const { stdout, success } = runVersionCheck("flutter --version", projectPath);
    steps.push({
      id: "prereq_flutter",
      kind: "prerequisite",
      title: "Flutter SDK",
      status: success ? "pass" : "fail",
      actionType: "guide",
      installedVersion: success ? stdout.trim().split("\n")[0] : undefined,
      verifyCommand: "flutter --version",
      downloadLink: "https://docs.flutter.dev/get-started/install",
      isRequired: true,
      description: success
        ? undefined
        : "Flutter SDK is required for Dart / pubspec projects. Install from flutter.dev and ensure `flutter` is on PATH.",
    });
  }

  /** Full-stack repos (e.g. Rails + Vite) — Ruby is for backend; frontend dev should not be blocked. */
  const rubyPrereqRequired = !(
    signature.hasPackageJson && signature.hasGemfile
  );
  const needsRuby = signature.hasGemfile;
  if (needsRuby) {
    const { stdout, success } = runVersionCheck("ruby --version", projectPath);
    steps.push({
      id: "prereq_ruby",
      kind: "prerequisite",
      title: "Ruby",
      status: success ? "pass" : "fail",
      actionType: "guide",
      installedVersion: success ? stdout.trim() : undefined,
      verifyCommand: "ruby --version",
      downloadLink: "https://rubyinstaller.org/",
      isRequired: rubyPrereqRequired,
      description: success
        ? undefined
        : rubyPrereqRequired
          ? "Ruby is required but not installed. Install Ruby from rubyinstaller.org"
          : "Ruby not detected — optional if you only run the Node frontend; install for Rails/backend.",
    });
    const { success: bundlerOk } = runVersionCheck(
      "bundle --version",
      projectPath,
    );
    if (!bundlerOk) {
      steps.push({
        id: "prereq_bundler",
        kind: "prerequisite",
        title: "Bundler",
        status: "fail",
        actionType: "guide",
        verifyCommand: "bundle --version",
        downloadLink: "https://bundler.io/",
        isRequired: rubyPrereqRequired,
        installCommand: "gem install bundler",
        description: rubyPrereqRequired
          ? "Bundler is required but not installed. Run: gem install bundler"
          : "Bundler not found — optional for frontend-only; run gem install bundler when using the Ruby stack.",
      });
    }
  }

  const needsPhp = signature.hasComposerJson;
  if (needsPhp) {
    const { stdout, success } = runVersionCheck("php --version", projectPath);
    steps.push({
      id: "prereq_php",
      kind: "prerequisite",
      title: "PHP",
      status: success ? "pass" : "fail",
      actionType: "guide",
      installedVersion: success ? stdout.split("\n")[0]?.trim() : undefined,
      verifyCommand: "php --version",
      downloadLink: "https://windows.php.net/download/",
      isRequired: true,
      description: success
        ? undefined
        : "PHP is required but not installed. Download from windows.php.net/download/",
    });
    const { success: compOk } = runVersionCheck(
      "composer --version",
      projectPath,
    );
    if (!compOk) {
      steps.push({
        id: "prereq_composer",
        kind: "prerequisite",
        title: "Composer",
        status: "fail",
        actionType: "guide",
        verifyCommand: "composer --version",
        downloadLink: "https://getcomposer.org/download/",
        isRequired: true,
        description:
          "Composer is required but not installed. Download from getcomposer.org/download/",
      });
    }
  }

  const gitLfsOut = runVersionCheck("git lfs version", projectPath);
  steps.push({
    id: "prereq_git_lfs",
    kind: "prerequisite",
    title: "Git LFS",
    status: gitLfsOut.success ? "pass" : "warning",
    actionType: "guide",
    optionalNote: "Optional but recommended for large model files",
    installedVersion: gitLfsOut.success ? gitLfsOut.stdout : undefined,
    verifyCommand: "git lfs version",
    downloadLink: "https://git-lfs.github.com/",
    isRequired: false,
  });

  return steps;
}

function pythonVenvPopulated(projectPath: string): boolean {
  const candidates = [".venv", "venv"];
  for (const d of candidates) {
    const v = path.join(projectPath, d);
    try {
      if (!fs.existsSync(v) || !fs.statSync(v).isDirectory()) continue;
      if (fs.existsSync(path.join(v, "pyvenv.cfg"))) return true;
      if (
        process.platform === "win32" &&
        fs.existsSync(path.join(v, "Scripts", "python.exe"))
      )
        return true;
      if (
        process.platform !== "win32" &&
        fs.existsSync(path.join(v, "bin", "python"))
      )
        return true;
    } catch {
      continue;
    }
  }
  return false;
}

/** site-packages for `.venv` or `venv` if present (used to detect missing pip installs). */
function findPythonVenvSitePackagesDir(projectPath: string): string | null {
  for (const d of [".venv", "venv"]) {
    const root = path.join(projectPath, d);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) continue;
    if (process.platform === "win32") {
      const sp = path.join(root, "Lib", "site-packages");
      if (fs.existsSync(sp) && fs.statSync(sp).isDirectory()) return sp;
      continue;
    }
    const lib = path.join(root, "lib");
    try {
      if (!fs.existsSync(lib) || !fs.statSync(lib).isDirectory()) continue;
      for (const ent of fs.readdirSync(lib)) {
        if (!ent.startsWith("python")) continue;
        const sp = path.join(lib, ent, "site-packages");
        if (fs.existsSync(sp) && fs.statSync(sp).isDirectory()) return sp;
      }
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * True when the venv's site-packages shows something beyond base tooling
 * (pip / setuptools / wheel). A freshly created venv without `pip install -r requirements.txt`
 * fails this check so setup stays "needs install" instead of a false green.
 */
function pythonVenvUserPackagesPresent(projectPath: string): boolean {
  const sp = findPythonVenvSitePackagesDir(projectPath);
  if (!sp) return false;
  let names: string[];
  try {
    names = fs.readdirSync(sp);
  } catch {
    return false;
  }
  const baseDistRe = /^(pip|setuptools|wheel)-/i;
  const userDist = names.filter(
    (f) => f.endsWith(".dist-info") && !baseDistRe.test(f),
  );
  if (userDist.length > 0) return true;
  if (names.some((f) => f.endsWith(".egg-link"))) return true;
  return false;
}

function pickPythonRequirementsPath(projectPath: string): string | null {
  const candidates = [
    "requirements.txt",
    path.join("requirements", "dev.txt"),
    path.join("requirements", "common.txt"),
    path.join("requirements", "prod.txt"),
    path.join("requirements", "tests.txt"),
    "requirements-dev.txt",
  ].map((p) => path.join(projectPath, p));
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function rootNodeModulesPopulated(projectPath: string): boolean {
  const rootNm = path.join(projectPath, "node_modules");
  try {
    return (
      fs.existsSync(rootNm) &&
      fs.statSync(rootNm).isDirectory() &&
      fs.readdirSync(rootNm).length > 0
    );
  } catch {
    return false;
  }
}

function rootNodeModulesPopulatedForRoots(
  projectPath: string,
  toolingRoot: string,
): boolean {
  return (
    rootNodeModulesPopulated(projectPath) ||
    rootNodeModulesPopulated(toolingRoot)
  );
}

/** True when a lockfile exists but node_modules does not show the matching install stamp (partial/copied tree). */
function nodeLockfileInstallLooksStale(
  projectPath: string,
  signature: ReturnType<typeof getFileSignature>,
  resolvedPm?: "npm" | "pnpm" | "yarn" | "bun",
): boolean {
  const rootNm = path.join(projectPath, "node_modules");
  if (!fs.existsSync(rootNm)) return false;
  // Honor the package manager actually chosen: repos with multiple lockfiles
  // (e.g. both yarn.lock and package-lock.json) must not be flagged stale just
  // because the non-selected PM's stamp is absent.
  if (resolvedPm === "pnpm") {
    return !fs.existsSync(path.join(rootNm, ".modules.yaml"));
  }
  if (resolvedPm === "yarn") {
    if (fs.existsSync(path.join(projectPath, ".pnp.cjs"))) return false;
    if (fs.existsSync(path.join(projectPath, ".yarnrc.yml"))) {
      return (
        !fs.existsSync(path.join(projectPath, ".yarn", "install-state.gz")) &&
        !fs.existsSync(path.join(rootNm, ".yarn-state.yml"))
      );
    }
    return false;
  }
  if (resolvedPm === "bun") return false;
  if (resolvedPm === "npm") {
    return !fs.existsSync(path.join(rootNm, ".package-lock.json"));
  }
  if (signature.hasPackageLock)
    return !fs.existsSync(path.join(rootNm, ".package-lock.json"));
  if (signature.hasPnpmLock)
    return !fs.existsSync(path.join(rootNm, ".modules.yaml"));
  if (fs.existsSync(path.join(projectPath, ".pnp.cjs"))) return false;
  if (signature.hasYarnLock) {
    if (fs.existsSync(path.join(projectPath, ".yarnrc.yml"))) {
      return (
        !fs.existsSync(path.join(projectPath, ".yarn", "install-state.gz")) &&
        !fs.existsSync(path.join(rootNm, ".yarn-state.yml"))
      );
    }
    return false;
  }
  return false;
}

function goModDependenciesPresent(projectPath: string): boolean {
  const vendorModules = path.join(projectPath, "vendor", "modules.txt");
  if (fs.existsSync(vendorModules)) return true;
  const sumPath = path.join(projectPath, "go.sum");
  if (!fs.existsSync(sumPath)) return false;
  try {
    return fs.statSync(sumPath).size > 32;
  } catch {
    return false;
  }
}

function rustTargetOrFetchEvidence(projectPath: string): boolean {
  const target = path.join(projectPath, "target");
  try {
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
      return fs.readdirSync(target).length > 0;
    }
  } catch {
    return false;
  }
  return false;
}

function dotnetRestoreArtifactsPresent(
  projectPath: string,
  signature: ReturnType<typeof getFileSignature>,
): boolean {
  const csproj = signature.keyFiles.find((f) =>
    f.toLowerCase().endsWith(".csproj"),
  );
  if (!csproj) return false;
  const abs = path.join(projectPath, csproj);
  const dir = path.dirname(abs);
  return fs.existsSync(path.join(dir, "obj", "project.assets.json"));
}

/** Build dependency steps (node_modules, .venv) from file signature. Uses detected package manager for Node. */
function checkProjectDependencies(
  projectPath: string,
  signature: ReturnType<typeof getFileSignature>,
  packageManager: DetectedPackageManager | null,
): DependencyStep[] {
  const steps: DependencyStep[] = [];
  if (signature.hasPackageJson) {
    const toolingRoot = resolveNodeToolingRoot(projectPath);
    const hasNodeModules = nodeModulesPresentForRoots(projectPath, toolingRoot);
    const rootPopulated = rootNodeModulesPopulatedForRoots(
      projectPath,
      toolingRoot,
    );
    let packageCount: number | undefined;
    const parsePackageManagerName = (
      raw: unknown,
    ): PackageManagerName | undefined => {
      if (typeof raw !== "string") return undefined;
      const match = raw.trim().match(/^(yarn|pnpm|npm|bun)(?:@.+)?$/i);
      if (!match) return undefined;
      const name = match[1]!.toLowerCase();
      return name === "yarn" || name === "pnpm" || name === "npm" || name === "bun"
        ? name
        : undefined;
    };
    let leafDeclaredPm: PackageManagerName | undefined;
    try {
      const pkgPath = path.join(projectPath, "package.json");
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
        dependencies?: Record<string, unknown>;
        devDependencies?: Record<string, unknown>;
        packageManager?: unknown;
      };
      const deps =
        Object.keys(pkg.dependencies ?? {}).length +
        Object.keys(pkg.devDependencies ?? {}).length;
      packageCount = deps || undefined;
      leafDeclaredPm = parsePackageManagerName(pkg.packageManager);
    } catch {
      // ignore
    }
    let rootDeclaredPm: PackageManagerName | undefined;
    const toolingPkgPath = path.join(toolingRoot, "package.json");
    if (
      path.resolve(toolingRoot) !== path.resolve(projectPath) &&
      fs.existsSync(toolingPkgPath)
    ) {
      try {
        const toolingPkg = JSON.parse(
          fs.readFileSync(toolingPkgPath, "utf-8"),
        ) as { packageManager?: unknown };
        rootDeclaredPm = parsePackageManagerName(toolingPkg.packageManager);
      } catch {
        // ignore
      }
    }
    const declaredPm = rootDeclaredPm ?? leafDeclaredPm;
    let pm =
      packageManager?.name ??
      declaredPm ??
      (signature.hasPnpmLock
        ? "pnpm"
        : signature.hasYarnLock
          ? "yarn"
          : fs.existsSync(path.join(toolingRoot, "bun.lock")) ||
              fs.existsSync(path.join(toolingRoot, "bun.lockb"))
            ? "bun"
            : "npm");
    let yarnResolvedToNpmFallback = false;
    let pnpmResolvedToNpmFallback = false;
    const toolingHasPnpmWorkspace = fs.existsSync(
      path.join(toolingRoot, "pnpm-workspace.yaml"),
    );
    const leafPkgPath = path.join(projectPath, "package.json");
    const rootPkgPathWs = path.join(toolingRoot, "package.json");
    const usesWorkspaceDepsSync =
      packageJsonUsesWorkspaceSpecSync(leafPkgPath) ||
      (path.resolve(toolingRoot) !== path.resolve(projectPath) &&
        fs.existsSync(rootPkgPathWs) &&
        packageJsonUsesWorkspaceSpecSync(rootPkgPathWs));
    const lockfileRequiresPnpm =
      signature.hasPnpmLock ||
      toolingHasPnpmWorkspace ||
      usesWorkspaceDepsSync;
    const lockfileRequiresYarn =
      signature.hasYarnLock && !signature.hasPackageLock;
    if (pm === "yarn") {
      const yarnWorks = runVersionCheck("yarn --version", projectPath).success;
      const npmWorks = runVersionCheck("npm --version", projectPath).success;
      if (!yarnWorks && npmWorks && !lockfileRequiresYarn) {
        pm = "npm";
        yarnResolvedToNpmFallback = true;
      }
    } else if (pm === "pnpm") {
      const pnpmWorks = runVersionCheck("pnpm --version", projectPath).success;
      const npmWorks = runVersionCheck("npm --version", projectPath).success;
      if (!pnpmWorks && npmWorks && !lockfileRequiresPnpm) {
        pm = "npm";
        pnpmResolvedToNpmFallback = true;
      }
    }
    const resolvedProject = path.resolve(projectPath);
    const resolvedTooling = path.resolve(toolingRoot);
    let installWorkingDirectory = ".";
    if (resolvedTooling !== resolvedProject) {
      const rel = path.relative(resolvedProject, resolvedTooling);
      installWorkingDirectory = path.isAbsolute(rel) ? "." : rel || ".";
    }
    // Allow lifecycle scripts so native modules (e.g. sharp, sqlite bindings) can build/install correctly.
    const installCmd =
      pm === "bun"
        ? "bun install"
        : pm === "pnpm"
        ? "pnpm install --config.confirmModulesPurge=false"
        : pm === "yarn"
          ? "yarn install"
          : yarnResolvedToNpmFallback || pnpmResolvedToNpmFallback
            ? "npm install --progress --legacy-peer-deps"
            : "npm install --progress";
    let nodeStatus: SetupStepStatus = hasNodeModules ? "pass" : "fail";
    let nodeDescription = hasNodeModules
      ? rootPopulated
        ? packageCount
          ? `${packageCount} packages installed`
          : `Installed via ${pm}`
        : hasNoNodeDependencies(projectPath)
          ? "No packages to install"
          : "Workspace packages installed (monorepo layout)"
      : packageCount
        ? `${packageCount} packages to install`
        : "node_modules not found";
    if (
      nodeStatus === "pass" &&
      rootPopulated &&
      nodeLockfileInstallLooksStale(projectPath, signature, pm)
    ) {
      nodeStatus = "warning";
      nodeDescription = `${nodeDescription} — lockfile stamp missing under node_modules; run ${pm === "bun" ? "bun install" : pm === "pnpm" ? "pnpm install" : pm === "yarn" ? "yarn install" : "npm install"} to sync.`;
    }
    steps.push({
      id: "dep_node",
      kind: "dependency",
      title: "Node packages",
      label: "Node packages (package.json)",
      status: nodeStatus,
      actionType: "auto",
      installCommand: installCmd,
      workingDirectory: installWorkingDirectory,
      packageManager: pm,
      packageCount,
      description: nodeDescription,
    });
  }
  if (
    signature.hasRequirementsTxt ||
    signature.hasPyprojectToml ||
    signature.hasPipfile ||
    fs.existsSync(path.join(projectPath, "manage.py")) ||
    fs.existsSync(path.join(projectPath, "requirements"))
  ) {
    const hasVenv = pythonVenvPopulated(projectPath);
    const reqPath = pickPythonRequirementsPath(projectPath);
    const hasReq = reqPath != null;
    let pyprojectContent: string | null = null;
    if (signature.hasPyprojectToml) {
      try {
        pyprojectContent = fs.readFileSync(
          path.join(projectPath, "pyproject.toml"),
          "utf-8",
        );
      } catch {
        pyprojectContent = null;
      }
    }
    let packageCount: number | undefined;
    if (hasReq) {
      const content = fs.readFileSync(reqPath!, "utf-8");
      const lines = content
        .split(/\n/)
        .filter((l) => l.trim() && !l.trim().startsWith("#"));
      packageCount = lines.length;
    }
    const hasUvLock = fs.existsSync(path.join(projectPath, "uv.lock"));
    const pyBin = process.platform === "win32" ? "python" : "python3";
    const reqForCmd =
      reqPath != null
        ? path.relative(projectPath, reqPath).replace(/\\/g, "/")
        : "requirements.txt";
    let installCmd = `${pyBin} -m pip install --prefer-binary -r ${reqForCmd}`;
    let label = reqPath
      ? `Python packages (${reqForCmd})`
      : "Python packages (requirements.txt)";
    let packageManager: "pip" | "uv" | "poetry" = "pip";
    if (hasUvLock) {
      installCmd = "uv sync";
      label = "Python packages (uv)";
      packageManager = "uv";
    } else if (!hasReq && pyprojectContent) {
      if (pyprojectContent.includes("[tool.poetry]")) {
        installCmd = "poetry install";
        label = "Python packages (Poetry)";
        packageManager = "poetry";
      } else {
        installCmd = `${pyBin} -m pip install --prefer-binary -e .`;
        label = "Python packages (pyproject.toml)";
      }
    }
    const missingVenvButRunnable =
      !hasVenv &&
      Boolean(
        pyprojectContent?.includes("[project]") &&
        /^\s*dependencies\s*=/m.test(pyprojectContent),
      );
    const pythonDepsInstalled =
      hasVenv && pythonVenvUserPackagesPresent(projectPath);
    let pyStatus: SetupStepStatus;
    if (pythonDepsInstalled) {
      pyStatus = "pass";
    } else if (missingVenvButRunnable) {
      pyStatus = "warning";
    } else {
      pyStatus = "fail";
    }
    const pyDescription = pythonDepsInstalled
      ? packageCount
        ? `${packageCount} packages (venv has project dependencies)`
        : "Python dependencies installed in .venv"
      : hasVenv && !pythonDepsInstalled
        ? hasUvLock
          ? "Virtual environment exists but lockfile not applied — run `uv sync`."
          : "Virtual environment exists but requirements do not appear installed — run Install (pip install) in this project."
        : missingVenvButRunnable
          ? hasUvLock
            ? "No .venv yet; run `uv sync` to create one from uv.lock."
            : "No .venv yet; PEP 621 projects sometimes run after `pip install -e .` in another environment."
          : hasUvLock
            ? "Run `uv sync` to create `.venv` and install locked dependencies."
            : packageCount
              ? `${packageCount} packages to install`
              : "Create .venv and install";
    logger.info(
      "[SETUP-ANALYZE-PY] path=%s hasUvLock=%s hasReq=%s hasVenv=%s pm=%s cmd=%s status=%s",
      projectPath,
      hasUvLock,
      hasReq,
      hasVenv,
      packageManager,
      installCmd,
      pyStatus,
    );
    steps.push({
      id: "dep_python",
      kind: "dependency",
      title: "Python packages",
      label,
      status: pyStatus,
      actionType: "auto",
      installCommand: installCmd,
      workingDirectory: ".",
      packageManager,
      packageCount,
      description: pyDescription,
    });
  }
  if (
    signature.hasPomXml ||
    signature.hasBuildGradle ||
    signature.hasBuildGradleKts
  ) {
    const hasTarget = fs.existsSync(path.join(projectPath, "target"));
    const hasBuildDir = fs.existsSync(path.join(projectPath, "build"));
    const built = hasTarget || hasBuildDir;
    const buildTool = signature.hasPomXml ? "Maven" : "Gradle";
    const buildCmd = signature.hasPomXml
      ? "mvn compile"
      : signature.hasGradlew
        ? process.platform === "win32"
          ? ".\\gradlew.bat build"
          : "./gradlew build"
        : "gradle build";
    steps.push({
      id: "dep_java",
      kind: "dependency",
      title: `${buildTool} build`,
      label: `${buildTool} dependencies (first build downloads them)`,
      status: built ? "pass" : "warning",
      actionType: "auto",
      installCommand: buildCmd,
      workingDirectory: ".",
      packageManager: buildTool.toLowerCase(),
      description: built
        ? "Build artifacts present"
        : `Run ${buildCmd} to download dependencies and compile (launch may still work via dev tooling)`,
    });
  }
  if (signature.hasGemfile) {
    const hasVendor = fs.existsSync(path.join(projectPath, "vendor", "bundle"));
    const nodeRubyHybrid =
      signature.hasPackageJson && signature.hasGemfile && !hasVendor;
    steps.push({
      id: "dep_ruby",
      kind: "dependency",
      title: "Ruby gems",
      label: "Ruby gems (Gemfile)",
      status: hasVendor ? "pass" : nodeRubyHybrid ? "warning" : "fail",
      actionType: "auto",
      installCommand: "bundle install",
      workingDirectory: ".",
      packageManager: "bundler",
      description: hasVendor
        ? "Gems installed"
        : nodeRubyHybrid
          ? "Optional for frontend-only dev — run bundle install for Rails/backend."
          : "Run bundle install to install dependencies",
    });
  }
  if (signature.hasComposerJson) {
    const hasVendor = fs.existsSync(path.join(projectPath, "vendor"));
    steps.push({
      id: "dep_php",
      kind: "dependency",
      title: "PHP packages",
      label: "PHP packages (composer.json)",
      status: hasVendor ? "pass" : "fail",
      actionType: "auto",
      installCommand: "composer install",
      workingDirectory: ".",
      packageManager: "composer",
      description: hasVendor
        ? "Vendor directory present"
        : "Run composer install",
    });
  }
  if (signature.hasGoMod) {
    const ready = goModDependenciesPresent(projectPath);
    steps.push({
      id: "dep_go",
      kind: "dependency",
      title: "Go modules",
      label: "Go modules (go.mod)",
      status: ready ? "pass" : "fail",
      actionType: "auto",
      // Without go.sum, only `all` records every checksum that `go run` needs.
      installCommand: fs.existsSync(path.join(projectPath, "go.sum"))
        ? "go mod download"
        : "go mod download all",
      workingDirectory: ".",
      packageManager: "go",
      description: ready
        ? "go.sum / vendor present"
        : "Run go mod download (or commit go.sum)",
    });
  }
  if (
    signature.hasCargoToml ||
    projectTreeHasCargoTomlWithinDepth(projectPath, 3)
  ) {
    const hasLock = fs.existsSync(path.join(projectPath, "Cargo.lock"));
    const fetched = rustTargetOrFetchEvidence(projectPath);
    const rustOptionalForHybridRepo = signature.hasPackageJson;
    let rustStatus: SetupStepStatus;
    if (fetched) rustStatus = "pass";
    else if (rustOptionalForHybridRepo) rustStatus = "warning";
    else if (hasLock) rustStatus = "warning";
    else rustStatus = "fail";
    steps.push({
      id: "dep_rust",
      kind: "dependency",
      title: "Rust crates",
      label: "Rust crates (Cargo.toml)",
      status: rustStatus,
      actionType: "auto",
      installCommand: "cargo fetch",
      workingDirectory: ".",
      packageManager: "cargo",
      description: fetched
        ? "target/ present (dependencies fetched or built)"
        : rustOptionalForHybridRepo
          ? "Rust crates not prepared yet. Optional for frontend-only launch; run cargo fetch/build when enabling wasm/native features."
        : hasLock
          ? "Cargo.lock present but no target/ yet — run cargo fetch or cargo build"
          : "Add Cargo.lock or run cargo generate-lockfile",
    });
  }
  if (signature.hasCsproj || signature.hasSln) {
    const restored = dotnetRestoreArtifactsPresent(projectPath, signature);
    steps.push({
      id: "dep_dotnet",
      kind: "dependency",
      title: ".NET packages",
      label: ".NET dependencies (NuGet restore)",
      status: restored ? "pass" : "fail",
      actionType: "auto",
      installCommand: "dotnet restore",
      workingDirectory: ".",
      packageManager: "dotnet",
      description: restored
        ? "project.assets.json present"
        : "Run dotnet restore",
    });
  }
  if (signature.hasPubspecYaml) {
    const pubReady = fs.existsSync(
      path.join(projectPath, ".dart_tool", "package_config.json"),
    );
    steps.push({
      id: "dep_flutter",
      kind: "dependency",
      title: "Flutter / Dart packages",
      label: "Dart packages (pubspec.yaml)",
      status: pubReady ? "pass" : "fail",
      actionType: "auto",
      installCommand: "flutter pub get",
      workingDirectory: ".",
      packageManager: "flutter",
      description: pubReady
        ? "Packages resolved (.dart_tool/package_config.json)"
        : "Run flutter pub get",
    });
  }
  return steps;
}

/** Parse .env.example into variable list with comments. */
function parseEnvExample(content: string): EnvVarInfo[] {
  const vars: EnvVarInfo[] = [];
  let lastComment = "";
  for (const line of content.split(/\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) {
      lastComment = trimmed.slice(1).trim();
      continue;
    }
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const rawValue = trimmed.slice(eq + 1).trim();
    const value = rawValue.replace(/^["']|["']$/g, "");
    const canAutoGenerate = AUTO_GENERATE_PATTERNS.some((re) => re.test(key));
    const looksPlaceholder = looksPlaceholderValue(value);
    // "Generated" only when runmyrepo actually generated the value (set in merge from .env).
    // From .env.example we never set generated — placeholders are "missing", rest "default_ok".
    const status: EnvVarStatus = looksPlaceholder ? "missing" : "default_ok";
    vars.push({
      key,
      value,
      status,
      comment: lastComment || undefined,
      canAutoGenerate,
    });
    lastComment = "";
  }
  return vars;
}

/** Infer env vars from source usage when no .env.example exists (JS/TS `process.env`, Python `os.environ` / `getenv`). */
async function inferEnvVarsFromSource(
  projectPath: string,
): Promise<EnvVarInfo[]> {
  const candidates = new Set<string>();
  const dirCandidates = SOURCE_ENV_SCAN_DIRS.map((d) =>
    path.join(projectPath, d),
  );
  const dirsToScan: string[] = [];
  for (const d of dirCandidates) {
    try {
      const st = await fs.promises.stat(d);
      if (st.isDirectory()) dirsToScan.push(d);
    } catch {
      // ignore
    }
  }
  const rootCandidates = ["index.js", "server.js", "main.js", "app.js"]
    .map((f) => path.join(projectPath, f))
    .filter((p) => fs.existsSync(p));

  const files: string[] = [...rootCandidates];
  try {
    const ents = await fs.promises.readdir(projectPath, { withFileTypes: true });
    for (const ent of ents) {
      if (!ent.isFile() || !ent.name.toLowerCase().endsWith(".py")) continue;
      const bn = ent.name.slice(0, -3).toLowerCase();
      if (
        bn === "main" ||
        bn === "app" ||
        bn.startsWith("main_") ||
        bn.startsWith("run_")
      ) {
        files.push(path.join(projectPath, ent.name));
      }
      if (files.length >= SOURCE_ENV_MAX_FILES) break;
    }
  } catch {
    /* ignore */
  }
  for (const dir of dirsToScan) {
    const stack = [dir];
    while (stack.length > 0 && files.length < SOURCE_ENV_MAX_FILES) {
      const current = stack.pop() as string;
      let entries: fs.Dirent[] = [];
      try {
        entries = await fs.promises.readdir(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (files.length >= SOURCE_ENV_MAX_FILES) break;
        const full = path.join(current, ent.name);
        if (ent.isDirectory()) {
          if (ent.name === "node_modules" || ent.name.startsWith(".")) continue;
          stack.push(full);
          continue;
        }
        if (!ent.isFile()) continue;
        if (!SOURCE_ENV_SCAN_EXTS.has(path.extname(ent.name).toLowerCase()))
          continue;
        files.push(full);
      }
    }
  }

  const dotNotation = /\bprocess\.env\.([A-Z][A-Z0-9_]+)/g;
  const bracketNotation = /\bprocess\.env\[['"]([A-Z][A-Z0-9_]+)['"]\]/g;
  for (const f of files) {
    let content = "";
    try {
      content = await fs.promises.readFile(f, "utf-8");
    } catch {
      continue;
    }
    const envRes = [dotNotation, bracketNotation, ...PYTHON_ENV_SOURCE_PATTERNS];
    for (const re of envRes) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(content)) !== null) {
        const key = (m[1] ?? "").trim();
        if (!key || key.length < 3) continue;
        candidates.add(key);
      }
    }
  }

  const prismaSchemaPath = path.join(projectPath, "prisma", "schema.prisma");
  if (await existsAsync(prismaSchemaPath)) {
    try {
      const schema = await fs.promises.readFile(prismaSchemaPath, "utf-8");
      const envRefs = [...schema.matchAll(/env\(["']([A-Z][A-Z0-9_]+)["']\)/g)];
      for (const match of envRefs) {
        const key = (match[1] ?? "").trim();
        if (key) candidates.add(key);
      }
    } catch {
      // ignore prisma parse errors
    }
  }

  const vars = Array.from(candidates)
    .filter((key) => !OPTIONAL_ENV_KEYS.has(key))
    .sort()
    .map(
      (key): EnvVarInfo => ({
        key,
        value: "",
        status: "missing",
        comment: "Detected from source code",
        canAutoGenerate: AUTO_GENERATE_PATTERNS.some((re) => re.test(key)),
      }),
    );
  return vars;
}

/** Check .env and merge with .env.example parsed vars. */
async function checkEnvConfig(
  projectPath: string,
): Promise<EnvConfigStep | null> {
  let examplePath: string | null = null;
  let sourceFile = "";
  for (const name of ENV_EXAMPLE_NAMES) {
    const p = path.join(projectPath, name);
    if (fs.existsSync(p)) {
      examplePath = p;
      sourceFile = name;
      break;
    }
  }
  let variables: EnvVarInfo[] = [];
  if (examplePath) {
    let exampleContent: string;
    try {
      exampleContent = await fs.promises.readFile(examplePath, "utf-8");
    } catch {
      return null;
    }
    variables = parseEnvExample(exampleContent);
  } else {
    variables = await inferEnvVarsFromSource(projectPath);
    sourceFile = "source scan";
  }
  if (variables.length === 0) return null;

  const envPath = path.join(projectPath, ".env");
  const hasEnv = await existsAsync(envPath);
  const currentEnv: Record<string, string> = {};
  if (hasEnv) {
    try {
      const envContent = await fs.promises.readFile(envPath, "utf-8");
      for (const line of envContent.split(/\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq > 0) {
          const k = trimmed.slice(0, eq).trim();
          currentEnv[k] = trimmed
            .slice(eq + 1)
            .trim()
            .replace(/^["']|["']$/g, "");
        }
      }
    } catch {
      // ignore
    }
  }
  const merged: EnvVarInfo[] = variables.map((v) => {
    const current = currentEnv[v.key];
    let value = v.value;
    let status = v.status;
    if (current !== undefined && current !== "") {
      value = current;
      if (looksPlaceholderValue(current)) status = "missing";
      else if (v.canAutoGenerate && /^(?:[a-f0-9]{32,}|base64:.+)$/i.test(current))
        status = "generated";
      else if (v.status === "missing") status = "default_ok";
    }
    return { ...v, value, status };
  });
  const anyMissing = merged.some((v) => v.status === "missing");
  const anyGenerated = merged.some((v) => v.status === "generated");
  const status =
    !hasEnv || anyMissing ? "fail" : anyGenerated ? "pass" : "pass";
  return {
    id: "env_config",
    kind: "env",
    title: "Environment (.env)",
    status,
    actionType: "user_input",
    sourceFile,
    variables: merged,
  };
}

/** Check if a TCP port is reachable (e.g. database running locally). */
function isPortReachable(
  host: string,
  port: number,
  timeoutMs: number = 2000,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const onDone = (reachable: boolean) => {
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(timeoutMs, () => onDone(false));
    socket.once("error", () => onDone(false));
    socket.once("connect", () => onDone(true));
    socket.connect(port, host);
  });
}

const DB_DEFAULT_PORTS: Record<string, number> = {
  postgres: 5432,
  mysql: 3306,
  mongo: 27017,
  redis: 6379,
};

const DB_BLOCKER_INFO: Record<
  string,
  { title: string; message: string; downloadLink: string }
> = {
  postgres: {
    title: "PostgreSQL",
    message: "PostgreSQL is required but not running on this system.",
    downloadLink: "https://www.postgresql.org/download/",
  },
  mysql: {
    title: "MySQL",
    message: "MySQL is required but not running on this system.",
    downloadLink: "https://dev.mysql.com/downloads/installer/",
  },
  mongo: {
    title: "MongoDB",
    message: "MongoDB is required but not running on this system.",
    downloadLink: "https://www.mongodb.com/try/download/community",
  },
  redis: {
    title: "Redis",
    message: "Redis is required but not running on this system.",
    downloadLink: "https://redis.io/docs/install/",
  },
  docker: {
    title: "Docker Desktop",
    message:
      "Docker is required but not installed or not running on this system.",
    downloadLink: "https://www.docker.com/products/docker-desktop/",
  },
};

/** Detect which databases the project expects (from .env.example and docker-compose). */
function detectRequiredDatabases(projectPath: string): Set<string> {
  const required = new Set<string>();
  const envPatterns: { pattern: RegExp; name: string }[] = [
    { pattern: /DATABASE_URL|POSTGRES_|PGHOST|PGPORT/i, name: "postgres" },
    { pattern: /MYSQL_|DB_HOST|DB_PORT/i, name: "mysql" },
    { pattern: /MONGO_|MONGODB_/i, name: "mongo" },
    { pattern: /REDIS_URL|REDIS_HOST|REDIS_PORT/i, name: "redis" },
  ];

  for (const name of ENV_EXAMPLE_NAMES) {
    const p = path.join(projectPath, name);
    if (!fs.existsSync(p)) continue;
    let content: string;
    try {
      content = fs.readFileSync(p, "utf-8");
    } catch {
      continue;
    }
    for (const { pattern, name: db } of envPatterns) {
      if (pattern.test(content)) required.add(db);
    }
  }

  const composeNames = [
    "docker-compose.yml",
    "docker-compose.yaml",
    "compose.yml",
    "compose.yaml",
  ];
  for (const name of composeNames) {
    const p = path.join(projectPath, name);
    if (!fs.existsSync(p)) continue;
    let content: string;
    try {
      content = fs.readFileSync(p, "utf-8");
    } catch {
      continue;
    }
    if (/postgres:|image:\s*postgres/i.test(content)) required.add("postgres");
    if (/mysql:|image:\s*mysql/i.test(content)) required.add("mysql");
    if (/mongo:|image:\s*mongo/i.test(content)) required.add("mongo");
    if (/redis:|image:\s*redis/i.test(content)) required.add("redis");
  }
  return required;
}

/** Detect blockers: Docker (when compose exists and Docker failed) and databases (when required and not reachable). Blockers are soft (warn only) unless Docker is the only way to run. */
async function checkBlockers(
  projectPath: string,
  projectId: string,
  signature: ReturnType<typeof getFileSignature>,
  steps: SetupChecklistItem[],
): Promise<BlockerStep[]> {
  const blockers: BlockerStep[] = [];
  const profiles = listLaunchProfiles(projectId);
  const hasNonDockerProfile = profiles.some(
    (p) =>
      p.command &&
      !p.command.toLowerCase().includes("docker-compose") &&
      !p.command.toLowerCase().includes("docker compose"),
  );

  const hasDockerCompose =
    signature.hasDockerCompose ||
    fs.existsSync(path.join(projectPath, "docker-compose.yml")) ||
    fs.existsSync(path.join(projectPath, "docker-compose.yaml")) ||
    fs.existsSync(path.join(projectPath, "compose.yml"));

  if (hasDockerCompose) {
    const prereqDocker = steps.find(
      (s) => s.kind === "prerequisite" && s.id === "prereq_docker",
    ) as PrerequisiteStep | undefined;
    if (prereqDocker && prereqDocker.status !== "pass") {
      const info = DB_BLOCKER_INFO.docker;
      const severity = hasNonDockerProfile ? "soft" : "hard";
      blockers.push({
        id: "blocker_docker",
        kind: "blocker",
        title: info.title,
        status: "fail",
        actionType: "blocker",
        message: info.message,
        downloadLink: info.downloadLink,
        severity,
        explanation:
          severity === "soft"
            ? "This project has Docker Compose and a non-Docker dev command. The dev server will likely start without Docker; use Docker when you need full services."
            : "This project appears to run only via Docker Compose. Install and start Docker Desktop to run it.",
      });
    }
  }

  const requiredDbs = detectRequiredDatabases(projectPath);
  if (requiredDbs.size > 0) {
    const checkPromises = Array.from(requiredDbs).map(async (db) => {
      const port = DB_DEFAULT_PORTS[db];
      if (!port) return null;
      const reachable = await isPortReachable("127.0.0.1", port);
      if (reachable) return null;
      const info = DB_BLOCKER_INFO[db];
      if (!info) return null;
      return {
        id: `blocker_${db}`,
        kind: "blocker" as const,
        title: info.title,
        status: "fail" as const,
        actionType: "blocker" as const,
        message: info.message,
        downloadLink: info.downloadLink,
        severity: "soft" as const,
        explanation: `This project references ${info.title}. It may not fully work without it, but the dev server will likely start.`,
      } satisfies BlockerStep;
    });

    const results = await Promise.all(checkPromises);
    for (const b of results) {
      if (b) blockers.push(b);
    }
  }
  return blockers;
}

/** True if launch should be blocked (aligned with getLaunchBlockedReason). Blockers do not count — they are warnings only. */
export function planHasFailingRequiredSteps(plan: SetupPlan): boolean {
  return getLaunchBlockedReason(plan) !== null;
}

/** Ensure dependency steps show "waiting" when their prerequisites are not satisfied.
 * When those prerequisites later pass, clear "waiting" back to `fail` so installs can run. */
function applyDependencyPrerequisiteGuards(
  steps: SetupChecklistItem[],
  projectPath: string,
): void {
  const prereqYarn = steps.find(
    (s) => s.kind === "prerequisite" && s.id === "prereq_yarn",
  ) as PrerequisiteStep | undefined;
  const prereqPnpm = steps.find(
    (s) => s.kind === "prerequisite" && s.id === "prereq_pnpm",
  ) as PrerequisiteStep | undefined;
  const prereqBun = steps.find(
    (s) => s.kind === "prerequisite" && s.id === "prereq_bun",
  ) as PrerequisiteStep | undefined;
  const depNode = steps.find(
    (s) => s.kind === "dependency" && s.id === "dep_node",
  ) as DependencyStep | undefined;
  if (depNode && depNode.status !== "pass") {
    const nodePackageManagerPrereq =
      (prereqYarn &&
        prereqYarn.status !== "pass" &&
        prereqYarn.status !== "warning") ||
      (prereqPnpm &&
        prereqPnpm.status !== "pass" &&
        prereqPnpm.status !== "warning");
    if (
      prereqYarn &&
      prereqYarn.status !== "pass" &&
      prereqYarn.status !== "warning"
    ) {
      depNode.status = "fail";
      depNode.description =
        "Node packages need install; Yarn will be resolved through Corepack/npm fallback";
    } else if (
      prereqPnpm &&
      prereqPnpm.status !== "pass" &&
      prereqPnpm.status !== "warning"
    ) {
      depNode.status = "fail";
      depNode.description =
        "Node packages need install; pnpm will be resolved through Corepack/npm fallback";
    } else if (
      prereqBun &&
      prereqBun.status !== "pass" &&
      prereqBun.status !== "warning"
    ) {
      depNode.status = "waiting";
      depNode.description = "Waiting for Bun to be installed";
    } else if (depNode.status === "waiting" || nodePackageManagerPrereq) {
      if (!nodeModulesPresentForProject(projectPath)) {
        depNode.status = "fail";
        const n = depNode.packageCount;
        depNode.description = n
          ? `${n} packages to install`
          : "node_modules not found";
      }
    }
  }

  const prereqJava = steps.find(
    (s) => s.kind === "prerequisite" && s.id === "prereq_java",
  ) as PrerequisiteStep | undefined;
  const prereqMaven = steps.find(
    (s) => s.kind === "prerequisite" && s.id === "prereq_maven",
  ) as PrerequisiteStep | undefined;
  const depJava = steps.find(
    (s) => s.kind === "dependency" && s.id === "dep_java",
  ) as DependencyStep | undefined;
  if (depJava && depJava.status !== "pass") {
    if (prereqJava && prereqJava.status !== "pass") {
      depJava.status = "waiting";
      depJava.description = "Waiting for Java (JDK) to be installed";
    } else if (prereqMaven && prereqMaven.status !== "pass") {
      depJava.status = "waiting";
      depJava.description = "Waiting for Maven to be installed";
    } else if (depJava.status === "waiting") {
      const hasTarget = fs.existsSync(path.join(projectPath, "target"));
      const hasBuildDir = fs.existsSync(path.join(projectPath, "build"));
      if (!hasTarget && !hasBuildDir) {
        depJava.status = "warning";
        depJava.description =
          "Run Maven/Gradle to download dependencies and compile (launch may still work)";
      }
    }
  }

  const prereqRuby = steps.find(
    (s) => s.kind === "prerequisite" && s.id === "prereq_ruby",
  ) as PrerequisiteStep | undefined;
  const prereqBundler = steps.find(
    (s) => s.kind === "prerequisite" && s.id === "prereq_bundler",
  ) as PrerequisiteStep | undefined;
  const depRuby = steps.find(
    (s) => s.kind === "dependency" && s.id === "dep_ruby",
  ) as DependencyStep | undefined;
  if (depRuby && depRuby.status !== "pass") {
    const sigForRuby = getFileSignature(projectPath);
    const nodeRubyHybrid = sigForRuby.hasPackageJson && sigForRuby.hasGemfile;
    if (nodeRubyHybrid) {
      const hasVendor = fs.existsSync(
        path.join(projectPath, "vendor", "bundle"),
      );
      if (!hasVendor) {
        depRuby.status = "warning";
        depRuby.description =
          "Optional for frontend-only dev — run bundle install for Rails/backend.";
      }
    } else if (prereqRuby && prereqRuby.status !== "pass") {
      depRuby.status = "waiting";
      depRuby.description = "Waiting for Ruby to be installed";
    } else if (prereqBundler && prereqBundler.status !== "pass") {
      depRuby.status = "waiting";
      depRuby.description = "Waiting for Bundler to be installed";
    } else if (depRuby.status === "waiting") {
      const hasVendor = fs.existsSync(
        path.join(projectPath, "vendor", "bundle"),
      );
      if (!hasVendor) {
        depRuby.status = "fail";
        depRuby.description = "Run bundle install to install dependencies";
      }
    }
  }

  const prereqPhp = steps.find(
    (s) => s.kind === "prerequisite" && s.id === "prereq_php",
  ) as PrerequisiteStep | undefined;
  const prereqComposer = steps.find(
    (s) => s.kind === "prerequisite" && s.id === "prereq_composer",
  ) as PrerequisiteStep | undefined;
  const depPhp = steps.find(
    (s) => s.kind === "dependency" && s.id === "dep_php",
  ) as DependencyStep | undefined;
  if (depPhp && depPhp.status !== "pass") {
    if (prereqPhp && prereqPhp.status !== "pass") {
      depPhp.status = "waiting";
      depPhp.description = "Waiting for PHP to be installed";
    } else if (prereqComposer && prereqComposer.status !== "pass") {
      depPhp.status = "waiting";
      depPhp.description = "Waiting for Composer to be installed";
    } else if (depPhp.status === "waiting") {
      const hasVendor = fs.existsSync(path.join(projectPath, "vendor"));
      if (!hasVendor) {
        depPhp.status = "fail";
        depPhp.description = "Run composer install to install dependencies";
      }
    }
  }

  const prereqGo = steps.find(
    (s) => s.kind === "prerequisite" && s.id === "prereq_go",
  ) as PrerequisiteStep | undefined;
  const depGo = steps.find(
    (s) => s.kind === "dependency" && s.id === "dep_go",
  ) as DependencyStep | undefined;
  if (depGo && depGo.status !== "pass") {
    if (prereqGo && prereqGo.status !== "pass") {
      depGo.status = "waiting";
      depGo.description = "Waiting for Go to be installed";
    } else if (depGo.status === "waiting") {
      if (!goModDependenciesPresent(projectPath)) {
        depGo.status = "fail";
        depGo.description = "Run go mod download";
      }
    }
  }

  const prereqRust = steps.find(
    (s) => s.kind === "prerequisite" && s.id === "prereq_rust",
  ) as PrerequisiteStep | undefined;
  const depRust = steps.find(
    (s) => s.kind === "dependency" && s.id === "dep_rust",
  ) as DependencyStep | undefined;
  if (depRust && depRust.status !== "pass") {
    if (
      prereqRust &&
      prereqRust.status !== "pass" &&
      prereqRust.isRequired !== false
    ) {
      depRust.status = "waiting";
      depRust.description = "Waiting for Rust to be installed";
    } else if (depRust.status === "waiting") {
      if (!rustTargetOrFetchEvidence(projectPath)) {
        depRust.status = fs.existsSync(path.join(projectPath, "Cargo.lock"))
          ? "warning"
          : "fail";
        depRust.description = fs.existsSync(
          path.join(projectPath, "Cargo.lock"),
        )
          ? "Run cargo fetch or cargo build"
          : "Add Cargo.lock or run cargo generate-lockfile";
      }
    }
  }
}

/** Build full setup plan for a project. Result is cached by config fingerprint; invalidate when version cache is cleared or project config changes. */
export async function analyzeSetup(
  projectId: string,
  options?: { skipBlockers?: boolean },
): Promise<SetupPlan | null> {
  logger.debug("[ANALYZE] analyzeSetup called for", projectId);
  const project = getProject(projectId);
  if (!project?.path || !fs.existsSync(project.path)) return null;

  const agentSetup = await analyzeAgentSetup(project.path);
  const fingerprint = `${SETUP_PLAN_LOGIC_REVISION}|${contentHashProject(project.path)}|agent:${agentSetup.fingerprint}`;
  const cached = getCached<SetupPlan>(`setup:${projectId}`, fingerprint);
  if (cached) {
    logger.debug("[ANALYZE] returning cached plan");
    return cached;
  }
  logger.debug("[ANALYZE] cache miss, running full analysis");

  const signature = getFileSignature(project.path);
  const readme = await parseReadmeSetupSection(project.path);
  const packageManager = await detectPackageManager(project.path);

  // Classify runnability before attempting dependency installs.
  // Libraries skip automated install — there is no app to run from this folder.
  const classification = classifyProject(project.path);
  if (classification.type === "library") {
    const readmeCross = await loadReadmeNodeLibraryCrosscheck(
      project.path,
      project.type,
    );
    const confidence = readmeCross
      ? Math.min(
          classification.confidence * 0.88,
          readmeCross.suggestedConfidenceCap,
        )
      : classification.confidence;
    const now = new Date().toISOString();
    const plan: SetupPlan = {
      projectId,
      totalSteps: 0,
      automatableCount: 0,
      steps: [],
      readmeInstructions: readme ?? undefined,
      analyzedAt: now,
      agentSetup,
      classification: {
        ...classification,
        confidence,
        readmeCrosscheckNote: readmeCross?.note,
      },
    };
    setCache(`setup:${projectId}`, "setup", fingerprint, plan);
    return plan;
  }

  logger.debug("[ANALYZE] running checkPrerequisites...");
  const prerequisites = await checkPrerequisites(
    project.path,
    signature,
    project.type,
    readme,
    packageManager,
  );
  logger.debug(
    "[ANALYZE] checkPrerequisites done:",
    prerequisites.length,
    "steps",
  );
  const dependencies = checkProjectDependencies(
    project.path,
    signature,
    packageManager,
  );
  const completedStepIds = getSetupState(projectId)?.completedStepIds ?? [];
  for (const step of dependencies) {
    if (step.status === "pass" || !INSTALLS_OUTSIDE_PROJECT.has(step.id)) continue;
    if (!completedStepIds.includes(step.id)) continue;
    step.status = "pass";
    step.description = "Installed";
  }
  logger.debug(
    "[ANALYZE] checkProjectDependencies done:",
    dependencies.length,
    "steps",
  );
  const envStep = await checkEnvConfig(project.path);
  logger.debug("[ANALYZE] checkEnvConfig done");

  const steps: SetupChecklistItem[] = [...prerequisites, ...dependencies];
  if (envStep) steps.push(envStep);

  applyDependencyPrerequisiteGuards(steps, project.path);
  logger.debug("[ANALYZE] guards applied");

  if (!options?.skipBlockers) {
    logger.debug("[ANALYZE] checking blockers...");
    const blockers = await checkBlockers(
      project.path,
      projectId,
      signature,
      steps,
    );
    if (blockers.length > 0) {
      steps.push(...blockers);
    }
    logger.debug("[ANALYZE] blockers done:", blockers.length);
  }

  const automatableCount = dependencies.length;
  const now = new Date().toISOString();

  const readmeCross = await loadReadmeNodeLibraryCrosscheck(
    project.path,
    project.type,
  );
  const classificationConfidence = readmeCross
    ? Math.min(
        classification.confidence * 0.88,
        readmeCross.suggestedConfidenceCap,
      )
    : classification.confidence;

  const plan: SetupPlan = {
    projectId,
    totalSteps: steps.length,
    automatableCount,
    steps,
    readmeInstructions: readme ?? undefined,
    analyzedAt: now,
    classification: {
      type: classification.type,
      confidence: classificationConfidence,
      reason: classification.reason,
      suggestion: classification.suggestion,
      exampleDirs: classification.exampleDirs,
      monorepoStructure: classification.monorepoStructure,
      readmeCrosscheckNote: readmeCross?.note,
    },
    agentSetup,
  };

  const serviceRequirements = detectServiceRequirements(project.path, plan);
  plan.serviceRequirements = serviceRequirements;
  plan.costSummary = buildSetupPlanCostSummary(serviceRequirements);

  const softBlockers = plan.steps.filter(
    (s): s is BlockerStep => s.kind === "blocker" && s.severity !== "hard",
  );
  if (softBlockers.length > 0) {
    plan.partialRunSuggested = true;
    plan.partialRunReason =
      "Optional services (Docker, databases, …) may be offline; the dev server may still start.";
    plan.diagnostics = diagnosticsFromMessage({
      stage: "setup",
      taxonomyCode: "PARTIAL_RUN_POSSIBLE_BUT_BLOCKED",
      message: softBlockers.map((b) => b.title).join("; "),
      isPartialRunAllowed: true,
      nextAction:
        "Try Run; use the setup warnings if features fail (DB, Redis, …).",
    });
  }

  setCache(`setup:${projectId}`, "setup", fingerprint, plan);
  return plan;
}
