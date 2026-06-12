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
}

export interface AgentSetupSummary {
  hasAgentSetup: boolean;
  hosts: AgentHost[];
  installables: AgentInstallable[];
  riskFlags: AgentRiskFlag[];
  scannedFiles: string[];
  /** Stable hash of agent setup files included in setup-plan cache keys. */
  fingerprint: string;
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
