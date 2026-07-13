/**
 * Non-destructive verification of a repo's agent setup. Read-only: confirms
 * files exist, SKILL.md frontmatter parses, and MCP config is valid JSON.
 * Treats skill files as read-only source artifacts (no writes, no exec).
 */

import fs from "node:fs";
import path from "node:path";
import type {
  AgentApplyResult,
  AgentInstallable,
  AgentVerificationCheck,
  AgentVerificationResult,
} from "@devlauncher/shared";
import { planAgentApply } from "@devlauncher/shared";
import { getProject } from "./inventory-service.js";
import { analyzeAgentSetup } from "./agent-setup-service.js";
import { detectAgentHosts } from "./agent-environment-service.js";
import { getAgentTrust } from "./agent-trust-service.js";
import { getDb } from "../infra/db.js";
import { INSTALLABLE_KINDS, resolveInstallTarget } from "./agent-install-paths.js";

const ENV_TEMPLATE_NAMES = [
  ".env.example",
  ".env.sample",
  ".env.template",
];
const ENV_LOCAL_NAMES = [".env", ".env.local"];

function hasFrontmatterName(text: string): boolean {
  if (!text.startsWith("---")) return false;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return false;
  return /^name:\s*\S/im.test(text.slice(3, end));
}

export async function verifyAgentSetup(
  projectId: string,
): Promise<AgentVerificationResult> {
  const project = getProject(projectId);
  if (!project) return { checks: [], ok: true };
  const root = project.path;
  const summary = await analyzeAgentSetup(root);
  const checks: AgentVerificationCheck[] = [];

  for (const item of summary.installables) {
    const abs = path.join(root, item.filePath);
    if (!fs.existsSync(abs)) {
      checks.push({
        id: `exists:${item.id}`,
        label: `${item.name} file present`,
        status: "fail",
        detail: `${item.filePath} not found on disk`,
      });
      continue;
    }

    if (item.kind === "skill") {
      let text = "";
      try {
        text = await fs.promises.readFile(abs, "utf8");
      } catch {
        /* read failure handled below */
      }
      checks.push({
        id: `skill-parse:${item.id}`,
        label: `${item.name} SKILL.md frontmatter`,
        status: hasFrontmatterName(text) ? "pass" : "warn",
        detail: hasFrontmatterName(text)
          ? undefined
          : "No parseable `name:` in YAML frontmatter",
      });
    }

    if (item.kind === "mcp") {
      let valid = false;
      try {
        JSON.parse(await fs.promises.readFile(abs, "utf8"));
        valid = true;
      } catch {
        valid = false;
      }
      checks.push({
        id: `mcp-json:${item.id}`,
        label: `${item.name} MCP config valid JSON`,
        status: valid ? "pass" : "fail",
        detail: valid ? undefined : `${item.filePath} is not valid JSON`,
      });
    }
  }

  // Env completeness: template present but no local env file -> warn.
  const hasTemplate = ENV_TEMPLATE_NAMES.some((n) =>
    fs.existsSync(path.join(root, n)),
  );
  if (hasTemplate) {
    const hasLocal = ENV_LOCAL_NAMES.some((n) =>
      fs.existsSync(path.join(root, n)),
    );
    checks.push({
      id: "env-completeness",
      label: "Environment configured",
      status: hasLocal ? "pass" : "warn",
      detail: hasLocal
        ? undefined
        : "Env template present but no .env / .env.local found",
    });
  }

  // Runtime health: required agent host CLI installed on this machine.
  if (summary.hosts.length > 0) {
    const hostStatus = await detectAgentHosts();
    for (const host of summary.hosts) {
      const found = hostStatus.find((h) => h.host === host);
      checks.push({
        id: `host:${host}`,
        label: `${found?.label ?? host} available`,
        status: found?.installed ? "pass" : "warn",
        detail: found?.installed
          ? undefined
          : "Targeted agent host CLI not detected on this machine",
      });
    }
  }

  return { checks, ok: !checks.some((c) => c.status === "fail") };
}

/**
 * Copy one installable into the matching agent host's user directory. Idempotent
 * (skips if the destination already exists, so user edits are never clobbered).
 * Returns a verification check describing the outcome. No throws.
 */
async function installInstallable(
  item: AgentInstallable,
  root: string,
  userSkillPath: string | null,
  hostInstalled: boolean,
): Promise<{ check: AgentVerificationCheck; installed: boolean }> {
  const id = `install:${item.id}`;
  const label = `Install ${item.name}`;
  if (!INSTALLABLE_KINDS.has(item.kind)) {
    return {
      installed: false,
      check: { id, label, status: "warn", detail: `${item.kind} needs manual setup (not auto-copied)` },
    };
  }
  if (!hostInstalled) {
    return {
      installed: false,
      check: { id, label, status: "warn", detail: `${item.host} host not available; skipped` },
    };
  }
  if (!userSkillPath) {
    // e.g. Cursor: no user-level skills directory — rules are managed inside the app.
    return {
      installed: false,
      check: {
        id,
        label,
        status: "warn",
        detail: `${item.host} has no user-level install directory; add this ${item.kind} manually in the host app`,
      },
    };
  }
  const target = resolveInstallTarget(item.kind, item.filePath, item.directoryPath, userSkillPath);
  if (!target) {
    return { installed: false, check: { id, label, status: "warn", detail: "no install target resolved" } };
  }
  const src = path.join(root, target.srcRel);
  try {
    if (!fs.existsSync(src)) {
      return { installed: false, check: { id, label, status: "fail", detail: `source missing: ${target.srcRel}` } };
    }
    if (fs.existsSync(target.dest)) {
      return { installed: true, check: { id, label, status: "pass", detail: `already installed: ${target.dest}` } };
    }
    await fs.promises.mkdir(path.dirname(target.dest), { recursive: true });
    // ponytail: plain recursive copy; skill dirs are small, no symlink handling needed
    if (target.isDir) await fs.promises.cp(src, target.dest, { recursive: true });
    else await fs.promises.copyFile(src, target.dest);
    return { installed: true, check: { id, label, status: "pass", detail: `installed: ${target.dest}` } };
  } catch (e) {
    return { installed: false, check: { id, label, status: "fail", detail: (e as Error).message } };
  }
}

/**
 * Apply the agent setup under the given mode. `preview` writes nothing. `safe`
 * and `trusted` copy the auto-applicable skills/agents/commands into the matching
 * local agent host directory (explicit user action — never silent/automatic).
 * Active capabilities (MCP/hooks) and elevated/blocked steps are never auto-copied.
 */
export async function applyAgentSetup(
  projectId: string,
  mode: "preview" | "safe" | "trusted",
): Promise<AgentApplyResult> {
  const project = getProject(projectId);
  const empty: AgentVerificationResult = { checks: [], ok: true };
  if (!project) {
    return {
      mode,
      appliedIds: [],
      requiresApprovalIds: [],
      stopIds: [],
      verification: empty,
      recorded: false,
    };
  }
  const summary = await analyzeAgentSetup(project.path);
  const trusted = getAgentTrust(projectId).trusted;
  const plan = planAgentApply(summary, mode, trusted);
  const verification = await verifyAgentSetup(projectId);

  const appliedIds: string[] = [];
  if (plan.mode !== "preview") {
    const hostStatus = await detectAgentHosts();
    for (const id of plan.autoApplyIds) {
      const item = summary.installables.find((i) => i.id === id);
      if (!item) continue;
      const host = hostStatus.find((h) => h.host === item.host);
      const { check, installed } = await installInstallable(
        item,
        project.path,
        host?.userSkillPath ?? null,
        Boolean(host?.installed),
      );
      verification.checks.push(check);
      if (installed) appliedIds.push(id);
    }
    verification.ok = !verification.checks.some((c) => c.status === "fail");
  }

  let recorded = false;
  if (plan.mode !== "preview" && appliedIds.length > 0) {
    getDb()
      .prepare(
        "INSERT INTO agent_setup_runs (project_id, mode, applied_ids, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(
        projectId,
        plan.mode,
        JSON.stringify(appliedIds),
        new Date().toISOString(),
      );
    recorded = true;
  }

  return {
    mode: plan.mode,
    appliedIds,
    requiresApprovalIds: plan.requiresApprovalIds,
    stopIds: plan.stopIds,
    verification,
    recorded,
  };
}
