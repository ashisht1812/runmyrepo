import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AgentHost, AgentHostStatus, AgentRepoPreview } from "@devlauncher/shared";
import { parseGitHubUrl } from "@devlauncher/shared/utils/github-url";
import { fetchFileContent, fetchRepoMeta, fetchRepoTree } from "./github-api-service.js";
import {
  analyzeAgentSetupFiles,
  isAgentSetupFilePath,
  type AgentSetupVirtualFile,
} from "./agent-setup-service.js";

interface HostProbe {
  host: AgentHost;
  label: string;
  command: string;
  versionArgs: string[];
  userSkillPath: string | null;
}

const home = os.homedir();
const execFileAsync = promisify(execFile);
const HOST_CACHE_TTL_MS = 30_000;
const HOST_PROBE_TIMEOUT_MS = 4_000;
const PREVIEW_FETCH_CONCURRENCY = 6;

let hostCache:
  | {
      timestamp: number;
      value: AgentHostStatus[];
    }
  | null = null;

const HOST_PROBES: HostProbe[] = [
  {
    host: "claude",
    label: "Claude Code",
    command: "claude",
    versionArgs: ["--version"],
    userSkillPath: path.join(home, ".claude", "skills"),
  },
  {
    host: "codex",
    label: "Codex",
    command: "codex",
    versionArgs: ["--version"],
    userSkillPath: path.join(home, ".codex", "skills"),
  },
  {
    host: "copilot",
    label: "Copilot CLI",
    command: "copilot",
    versionArgs: ["--version"],
    userSkillPath: path.join(home, ".copilot", "skills"),
  },
  {
    host: "cursor",
    label: "Cursor",
    command: "cursor",
    versionArgs: ["--version"],
    userSkillPath: null,
  },
  {
    host: "gemini",
    label: "Gemini CLI",
    command: "gemini",
    versionArgs: ["--version"],
    userSkillPath: path.join(home, ".gemini", "skills"),
  },
  {
    host: "opencode",
    label: "OpenCode",
    command: "opencode",
    versionArgs: ["--version"],
    userSkillPath: path.join(home, ".opencode", "skills"),
  },
];

function firstVersionLine(output: string): string | null {
  const line = output
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  return line ?? null;
}

async function runHostProbe(probe: HostProbe): Promise<AgentHostStatus> {
  try {
    const { stdout } = await execFileAsync(probe.command, probe.versionArgs, {
      encoding: "utf8",
      timeout: HOST_PROBE_TIMEOUT_MS,
      windowsHide: true,
      shell: process.platform === "win32",
    });
    return {
      host: probe.host,
      label: probe.label,
      installed: true,
      version: firstVersionLine(stdout),
      command: probe.command,
      userSkillPath: probe.userSkillPath,
    };
  } catch {
    return {
      host: probe.host,
      label: probe.label,
      installed: false,
      version: null,
      command: probe.command,
      userSkillPath: probe.userSkillPath,
    };
  }
}

export async function detectAgentHosts(): Promise<AgentHostStatus[]> {
  if (hostCache && Date.now() - hostCache.timestamp < HOST_CACHE_TTL_MS) {
    return hostCache.value;
  }
  const value = await Promise.all(HOST_PROBES.map((probe) => runHostProbe(probe)));
  hostCache = { timestamp: Date.now(), value };
  return value;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R | null>,
): Promise<R[]> {
  const results: R[] = [];
  for (let index = 0; index < items.length; index += limit) {
    const batch = items.slice(index, index + limit);
    const batchResults = await Promise.all(batch.map((item) => fn(item)));
    for (const result of batchResults) {
      if (result != null) results.push(result);
    }
  }
  return results;
}

export async function previewAgentRepo(inputUrl: string): Promise<AgentRepoPreview> {
  const ref = parseGitHubUrl(inputUrl);
  if (!ref) {
    throw new Error("Enter a valid GitHub URL or owner/repo shorthand.");
  }
  const meta = await fetchRepoMeta(ref.owner, ref.repo);
  const branch = ref.branch ?? meta.defaultBranch;
  const basePath = ref.subdirectory
    ? ref.subdirectory.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
    : "";
  const tree = await fetchRepoTree(ref.owner, ref.repo, branch);
  const setupPaths = tree
    .filter((item) => item.type === "blob")
    .map((item) => item.path)
    .filter((repoPath) => {
      if (basePath && !repoPath.startsWith(`${basePath}/`)) return false;
      const rel = basePath ? repoPath.slice(basePath.length + 1) : repoPath;
      return isAgentSetupFilePath(rel);
    })
    .slice(0, 120);

  const files = await mapWithConcurrency(setupPaths, PREVIEW_FETCH_CONCURRENCY, async (repoPath) => {
    const relPath = basePath ? repoPath.slice(basePath.length + 1) : repoPath;
    const content = await fetchFileContent(ref.owner, ref.repo, repoPath, branch).catch(
      () => null,
    );
    return content ? { relPath, content } satisfies AgentSetupVirtualFile : null;
  });

  return {
    sourceUrl: ref.url,
    owner: ref.owner,
    repo: ref.repo,
    ref: branch,
    agentSetup: analyzeAgentSetupFiles(files),
  };
}
