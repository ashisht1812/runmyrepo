import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AgentHost,
  AgentInstallabilityConfidence,
  AgentInstallable,
  AgentInstallableKind,
  AgentInstallScope,
  AgentReadiness,
  AgentRiskFlag,
  AgentRiskSeverity,
  AgentSetupSummary,
  TrustLevel,
} from "@devlauncher/shared";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".turbo",
  ".cache",
]);

const MAX_DEPTH = 5;
const MAX_FILES = 220;
const MAX_FILE_BYTES = 180_000;

interface CandidateFile {
  absPath: string;
  relPath: string;
}

export interface AgentSetupVirtualFile {
  relPath: string;
  content: string;
}

interface RiskPattern {
  id: string;
  severity: AgentRiskSeverity;
  title: string;
  description: string;
  re: RegExp;
}

const RISK_PATTERNS: RiskPattern[] = [
  {
    id: "remote-shell-exec",
    severity: "high",
    title: "Remote script execution",
    description:
      "Downloads and pipes remote code into a shell. Review the source before enabling this agent setup.",
    re: /\b(?:curl|wget)\b[^\n|;&]*(?:\|\s*(?:sh|bash|zsh|pwsh|powershell)|;\s*(?:sh|bash|zsh)\b)/i,
  },
  {
    id: "powershell-download-exec",
    severity: "high",
    title: "PowerShell download execution",
    description:
      "Downloads remote content from PowerShell and may execute it locally.",
    re: /\b(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b[\s\S]{0,160}\b(?:Invoke-Expression|iex|Start-Process|powershell|pwsh)\b/i,
  },
  {
    id: "dynamic-code-exec",
    severity: "caution",
    title: "Dynamic code execution",
    description:
      "Uses eval/exec-style behavior that can run generated or downloaded code.",
    re: /(?:\beval\s*\(|(?<!\.)\bexec\s*\(|\bexecSync\s*\(|\bspawnSync\s*\(|\bchild_process\b|\bInvoke-Expression\b|\biex\b)/i,
  },
  {
    id: "broad-delete",
    severity: "high",
    title: "Broad delete command",
    description:
      "Contains recursive delete commands. Confirm the target paths are constrained before running.",
    re: /\b(?:rm\s+-rf|Remove-Item\b[\s\S]{0,120}-Recurse|rmdir\s+\/s)\b/i,
  },
  {
    id: "secret-file-access",
    severity: "info",
    title: "Secrets or credentials mentioned",
    description:
      "Mentions local secrets, credentials, or token names. Check whether this is documentation or actual file access before enabling.",
    re: /(?:^|[\s"'`=:/\\])(?:\.env(?:\b|[./\\])|id_rsa|\.ssh[\\/]|credentials?(?:\b|[./\\])|secrets?(?:\b|[./\\])|api[_-]?key|access[_-]?token|refresh[_-]?token)/im,
  },
  {
    id: "network-access",
    severity: "info",
    title: "Network access",
    description:
      "References network calls. This may be expected for MCP servers or installers, but should be reviewed.",
    re: /\b(?:fetch\(|axios\.|requests\.|http\.get|https\.get|curl\b|wget\b|Invoke-WebRequest|Invoke-RestMethod)\b/i,
  },
  {
    id: "package-install",
    severity: "info",
    title: "Package installation",
    description:
      "Contains package installation commands that may modify the local environment.",
    re: /\b(?:npm|pnpm|yarn|pip|uv|poetry|cargo|gem|bundle|composer)\s+(?:install|add|i|sync|update)\b/i,
  },
];

function toPosixRel(rootPath: string, absPath: string): string {
  return path.relative(rootPath, absPath).split(path.sep).join("/");
}

async function safeReadText(filePath: string): Promise<string> {
  const stat = await fs.promises.stat(filePath);
  if (stat.size > MAX_FILE_BYTES) return "";
  return fs.promises.readFile(filePath, "utf8");
}

function inferHost(relPath: string): AgentHost {
  const p = relPath.toLowerCase();
  if (p.startsWith(".claude/") || p.includes("/.claude/")) return "claude";
  if (p.startsWith(".codex/") || p.includes("/.codex/")) return "codex";
  if (p.startsWith(".cursor/") || p.includes("/.cursor/")) return "cursor";
  if (p.startsWith(".github/") || p.includes("/.github/")) return "copilot";
  if (p.startsWith(".gemini/") || p.includes("/.gemini/")) return "gemini";
  if (p.startsWith(".opencode/") || p.includes("/.opencode/")) return "opencode";
  if (p.startsWith(".agents/") || p.includes("/.agents/")) return "unknown";
  if (p === "claude.md") return "claude";
  if (p === "agents.md") return "unknown";
  return "unknown";
}

function inferKind(relPath: string): AgentInstallableKind | null {
  const p = relPath.toLowerCase();
  if (p.endsWith("/skill.md") || p === "skill.md") return "skill";
  if (/\.github\/skills\/(?:.+\/)?skill\.md$/.test(p)) return "skill";
  if (/\.claude\/agents\/[^/]+\.md$/.test(p)) return "agent";
  if (/\.claude\/commands\/[^/]+\.md$/.test(p)) return "command";
  if (p.endsWith(".mcp.json") || p === ".mcp.json" || p.endsWith("/mcp.json"))
    return "mcp";
  if (p.startsWith(".cursor/rules") || p.includes("/.cursor/rules"))
    return "rules";
  if (p === "agents.md" || p === "claude.md") return "doc";
  if (p === ".runmyrepo/agent.json" || p === "runmyrepo.agent.json")
    return "config";
  if (/\.claude\/hooks\/[^/]+\.(?:md|json|sh|ps1|py|js|ts)$/.test(p))
    return "hook";
  if (
    p.endsWith("settings.json") &&
    (p.startsWith(".claude/") || p.includes("/.claude/"))
  )
    return "config";
  return null;
}

function parseFrontmatter(text: string): Record<string, string> {
  if (!text.startsWith("---")) return {};
  const end = text.indexOf("\n---", 3);
  if (end < 0) return {};
  const body = text.slice(3, end).trim();
  const result: Record<string, string> = {};
  for (const line of body.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.+)\s*$/);
    if (!m) continue;
    result[m[1].toLowerCase()] = m[2].replace(/^["']|["']$/g, "").trim();
  }
  return result;
}

/** Frontmatter body (between the leading `---` fences), or "" when absent. */
function frontmatterBody(text: string): string {
  if (!text.startsWith("---")) return "";
  const end = text.indexOf("\n---", 3);
  return end < 0 ? "" : text.slice(3, end);
}

function splitToolList(raw: string): string[] {
  return raw
    .replace(/^\[|\]$/g, "")
    .split(/[,\n]/)
    .map((t) => t.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

/**
 * Parse `allowed-tools` / `allowed_tools` from SKILL.md frontmatter in any of:
 *   allowed-tools: Read, Write        (inline CSV)
 *   allowed-tools: [Read, Write]      (inline array)
 *   allowed-tools:\n  - Read\n  - Write  (block list)
 */
function parseAllowedTools(text: string): string[] | undefined {
  const body = frontmatterBody(text);
  if (!body) return undefined;
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(/^(allowed[-_]tools):\s*(.*)$/i);
    if (!m) continue;
    const inline = m[2].trim();
    if (inline) {
      const tools = splitToolList(inline);
      return tools.length ? tools : undefined;
    }
    const items: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const item = lines[j]!.match(/^\s*-\s+(.+)\s*$/);
      if (!item) break;
      items.push(item[1].trim().replace(/^["']|["']$/g, ""));
    }
    return items.length ? items : undefined;
  }
  return undefined;
}

function fallbackName(relPath: string, kind: AgentInstallableKind): string {
  if (kind === "doc") return relPath;
  const base =
    kind === "skill"
      ? path.basename(path.dirname(relPath))
      : path.basename(relPath, path.extname(relPath));
  return base || relPath;
}

function lineForIndex(text: string, index: number): number {
  return text.slice(0, Math.max(0, index)).split(/\r?\n/).length;
}

function evidenceForIndex(text: string, index: number): string {
  const lines = text.split(/\r?\n/);
  const line = lineForIndex(text, index);
  return (lines[line - 1] ?? "").trim().slice(0, 220);
}

function scanRisks(relPath: string, text: string): AgentRiskFlag[] {
  const flags: AgentRiskFlag[] = [];
  for (const pattern of RISK_PATTERNS) {
    const match = pattern.re.exec(text);
    if (!match) continue;
    flags.push({
      id: `${pattern.id}:${relPath}`,
      severity: pattern.severity,
      title: pattern.title,
      description: pattern.description,
      filePath: relPath,
      line: lineForIndex(text, match.index),
      pattern: pattern.id,
      evidence: evidenceForIndex(text, match.index),
    });
  }
  return flags;
}

function inferScope(relPath: string): AgentInstallScope {
  const p = relPath.toLowerCase();
  if (
    p.startsWith(".claude/") ||
    p.startsWith(".codex/") ||
    p.startsWith(".agents/") ||
    p.startsWith(".github/") ||
    p.startsWith(".cursor/") ||
    p.startsWith(".runmyrepo/")
  ) {
    return "project";
  }
  if (p === "skill.md" || p.startsWith("skills/")) return "unknown";
  return "project";
}

function inferInstallabilityConfidence(
  relPath: string,
  kind: AgentInstallableKind,
): AgentInstallabilityConfidence {
  const p = relPath.toLowerCase();
  if (
    kind === "skill" &&
    (p === "skill.md" ||
      p.endsWith("/skill.md") ||
      p.includes("/skills/") ||
      p.startsWith(".github/skills/"))
  ) {
    return "high";
  }
  if (
    kind === "agent" ||
    kind === "command" ||
    kind === "mcp" ||
    kind === "rules" ||
    kind === "hook"
  ) {
    return "medium";
  }
  return "low";
}

function isActiveCapability(kind: AgentInstallableKind): boolean {
  return kind === "mcp" || kind === "hook";
}

function shouldCollectFile(relPath: string): boolean {
  if (inferKind(relPath) !== null) return true;
  const p = relPath.toLowerCase();
  const isAgentArea =
    p.startsWith(".claude/") ||
    p.includes("/.claude/") ||
    p.startsWith(".codex/") ||
    p.includes("/.codex/") ||
    p.startsWith(".agents/") ||
    p.includes("/.agents/") ||
    p.startsWith(".github/skills/") ||
    p.includes("/.github/skills/") ||
    p.startsWith("skills/") ||
    p.includes("/skills/");
  if (!isAgentArea) return false;
  return /\.(?:sh|bash|zsh|ps1|psm1|py|js|mjs|cjs|ts|json|yaml|yml)$/.test(p);
}

async function walkAgentFiles(
  rootPath: string,
  dirPath: string,
  depth: number,
  files: CandidateFile[],
): Promise<void> {
  if (files.length >= MAX_FILES || depth > MAX_DEPTH) return;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (files.length >= MAX_FILES) return;
    const absPath = path.join(dirPath, entry.name);
    const relPath = toPosixRel(rootPath, absPath);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walkAgentFiles(rootPath, absPath, depth + 1, files);
      continue;
    }
    if (!entry.isFile() || !shouldCollectFile(relPath)) continue;
    files.push({ absPath, relPath });
  }
}

export async function analyzeAgentSetup(
  rootPath: string,
): Promise<AgentSetupSummary> {
  const candidates: CandidateFile[] = [];
  await walkAgentFiles(rootPath, rootPath, 0, candidates);

  const virtualFiles: AgentSetupVirtualFile[] = [];

  for (const candidate of candidates.sort((a, b) =>
    a.relPath.localeCompare(b.relPath),
  )) {
    let text = "";
    try {
      text = await safeReadText(candidate.absPath);
    } catch {
      continue;
    }
    virtualFiles.push({ relPath: candidate.relPath, content: text });
  }

  return analyzeAgentSetupFiles(virtualFiles);
}

export function isAgentSetupFilePath(relPath: string): boolean {
  return shouldCollectFile(relPath);
}

export function analyzeAgentSetupFiles(
  files: AgentSetupVirtualFile[],
): AgentSetupSummary {
  const installables: AgentInstallable[] = [];
  const riskFlags: AgentRiskFlag[] = [];
  const hash = crypto.createHash("sha256");
  const scannedFiles: string[] = [];
  const allRelPaths = files.map((f) => f.relPath);
  const flagsByFile = new Map(
    files.map((f) => [f.relPath, scanRisks(f.relPath, f.content)]),
  );

  for (const file of files.sort((a, b) => a.relPath.localeCompare(b.relPath))) {
    scannedFiles.push(file.relPath);
    hash.update(file.relPath);
    hash.update("\0");
    hash.update(file.content);
    hash.update("\0");

    riskFlags.push(...(flagsByFile.get(file.relPath) ?? []));
    const kind = inferKind(file.relPath);
    if (!kind) continue;
    const frontmatter = parseFrontmatter(file.content);
    const name = frontmatter.name ?? fallbackName(file.relPath, kind);
    // Installing a skill copies its whole folder, so its scripts count too.
    const folder = `${path.posix.dirname(file.relPath)}/`;
    const flags = allRelPaths
      .filter((p) => p === file.relPath || (kind === "skill" && p.startsWith(folder)))
      .flatMap((p) => flagsByFile.get(p) ?? []);
    installables.push({
      id: `${kind}:${file.relPath}`,
      kind,
      host: inferHost(file.relPath),
      name,
      filePath: file.relPath,
      directoryPath: path.dirname(file.relPath).split(path.sep).join("/"),
      description: frontmatter.description,
      scope: inferScope(file.relPath),
      installabilityConfidence: inferInstallabilityConfidence(
        file.relPath,
        kind,
      ),
      activeCapability: isActiveCapability(kind),
      riskFlagIds: flags.map((f) => f.id),
      trust: classifyTrust(
        inferScope(file.relPath),
        isActiveCapability(kind),
        flags.map((f) => f.severity),
      ),
      license: frontmatter.license,
      allowedTools: parseAllowedTools(file.content),
      resources: detectResources(file.relPath, kind, allRelPaths),
    });
  }

  const hosts = Array.from(
    new Set(
      installables
        .map((i) => i.host)
        .filter((h): h is AgentHost => h !== "unknown"),
    ),
  ).sort();

  const trustBreakdown: Record<TrustLevel, number> = {
    safe: 0,
    review: 0,
    elevated: 0,
    blocked: 0,
  };
  for (const i of installables) trustBreakdown[i.trust]++;

  return {
    hasAgentSetup: installables.length > 0,
    hosts,
    installables,
    riskFlags,
    scannedFiles,
    readiness: computeReadiness(trustBreakdown),
    trustBreakdown,
    fingerprint: hash.digest("hex"),
  };
}

const RESOURCE_CATEGORIES = ["scripts", "references", "examples", "assets"];

/** Related resource categories present alongside a skill (scripts/references/examples/assets). */
function detectResources(
  relPath: string,
  kind: AgentInstallableKind,
  allRelPaths: string[],
): string[] | undefined {
  if (kind !== "skill") return undefined;
  const dir = path.dirname(relPath).split(path.sep).join("/");
  const prefix = dir === "." ? "" : `${dir}/`;
  const found = new Set<string>();
  for (const p of allRelPaths) {
    if (prefix && !p.startsWith(prefix)) continue;
    const rest = prefix ? p.slice(prefix.length) : p;
    const seg = rest.split("/")[0];
    if (seg && RESOURCE_CATEGORIES.includes(seg)) found.add(seg);
  }
  return found.size ? [...found].sort() : undefined;
}

/**
 * Transparent trust heuristic from static signals only (no code execution).
 * See TrustLevel docs. `elevated` is reserved for apply-time machine-level steps
 * (global install / binary download), which static file detection cannot confirm.
 */
function classifyTrust(
  scope: AgentInstallScope,
  activeCapability: boolean,
  severities: AgentRiskSeverity[],
): TrustLevel {
  if (severities.includes("high")) return "blocked";
  if (scope === "user" || activeCapability || severities.includes("caution")) {
    return "review";
  }
  return "safe";
}

/** Readiness follows the worst trust level present across installables. */
function computeReadiness(
  trustBreakdown: Record<TrustLevel, number>,
): AgentReadiness {
  if (trustBreakdown.blocked > 0) return "blocked";
  if (trustBreakdown.review > 0 || trustBreakdown.elevated > 0)
    return "needs-review";
  return "ready";
}
