export type AgentHost =
  | "claude"
  | "codex"
  | "cursor"
  | "copilot"
  | "gemini"
  | "opencode"
  | "unknown";

export type AgentInstallableKind =
  | "skill"
  | "agent"
  | "command"
  | "hook"
  | "mcp"
  | "rules"
  | "doc"
  | "config";

export type AgentInstallScope = "project" | "user" | "unknown";

export type AgentInstallabilityConfidence = "high" | "medium" | "low";

export type AgentRiskSeverity = "info" | "caution" | "high";

/**
 * Trust classification for an agent installable, derived from static signals
 * (kind, scope, active capability, risk severity). Transparent heuristic — no
 * code execution during detection/planning.
 * - safe: project-local passive/installable file; copy or inspect without side effects.
 * - review: active capability (MCP/hook), user-scoped write, or caution-level risk.
 * - elevated: machine-level change (global install / binary download) — apply-time only.
 * - blocked: high-severity risk (remote exec, broad delete, etc.).
 */
export type TrustLevel = "safe" | "review" | "elevated" | "blocked";

export interface AgentRiskFlag {
  id: string;
  severity: AgentRiskSeverity;
  title: string;
  description: string;
  filePath: string;
  line?: number;
  pattern?: string;
  evidence?: string;
}

export interface AgentInstallable {
  id: string;
  kind: AgentInstallableKind;
  host: AgentHost;
  name: string;
  filePath: string;
  directoryPath: string;
  description?: string;
  scope: AgentInstallScope;
  installabilityConfidence: AgentInstallabilityConfidence;
  activeCapability: boolean;
  riskFlagIds: string[];
  /** Derived trust classification (transparent heuristic; see TrustLevel). */
  trust: TrustLevel;
  /** SKILL.md frontmatter `license`, when present. */
  license?: string;
  /** SKILL.md frontmatter `allowed-tools` (inline CSV, inline array, or block list). */
  allowedTools?: string[];
  /** Related resource categories present in the skill dir (scripts/references/examples/assets). */
  resources?: string[];
}

/**
 * Trust/readiness summary for the repo's agent setup, derived from risk flags and
 * active capabilities. Display-only; no separate persistence.
 * - ready: agent setup present, only passive/info-level findings.
 * - needs-review: caution-level risk or active capability (MCP/hook) to inspect first.
 * - blocked: a high-severity risk flag (remote exec, broad delete, etc.).
 */
export type AgentReadiness = "ready" | "needs-review" | "blocked";

export interface AgentSetupSummary {
  hasAgentSetup: boolean;
  hosts: AgentHost[];
  installables: AgentInstallable[];
  riskFlags: AgentRiskFlag[];
  scannedFiles: string[];
  /** Derived trust/readiness state for the agent setup (display-only). */
  readiness: AgentReadiness;
  /** Count of installables per trust level (for the trust-grouped plan view). */
  trustBreakdown: Record<TrustLevel, number>;
  /** Stable hash of agent setup files included in setup-plan cache keys. */
  fingerprint: string;
}

/** Persisted user decision on whether a project's agent setup is trusted. */
export interface AgentTrustPref {
  projectId: string;
  /** true once the user approves safe+review auto-setup for this repo. */
  trusted: boolean;
  decidedAt: string | null;
}

export type AgentVerificationStatus = "pass" | "warn" | "fail";

/** One non-destructive verification check over the repo's agent setup. */
export interface AgentVerificationCheck {
  id: string;
  label: string;
  status: AgentVerificationStatus;
  detail?: string;
}

export interface AgentVerificationResult {
  checks: AgentVerificationCheck[];
  /** false if any check failed (warn does not fail). */
  ok: boolean;
}

/** Result of an apply-flow run (preview = no record/writes). */
export interface AgentApplyResult {
  mode: "preview" | "safe" | "trusted";
  /** Installable ids copied into the matching local agent host dir (skills/agents/commands). */
  appliedIds: string[];
  /** Installable ids held for explicit approval. */
  requiresApprovalIds: string[];
  /** Installable ids that never auto-run (elevated/blocked). */
  stopIds: string[];
  verification: AgentVerificationResult;
  /** true when a run row was persisted (false for preview). */
  recorded: boolean;
}

export interface AgentHostStatus {
  host: AgentHost;
  label: string;
  installed: boolean;
  version: string | null;
  command: string | null;
  userSkillPath: string | null;
  notes?: string;
}

export interface AgentRepoPreview {
  sourceUrl: string;
  owner: string;
  repo: string;
  ref: string;
  agentSetup: AgentSetupSummary;
}
