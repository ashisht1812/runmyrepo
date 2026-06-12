/**
 * Setup intelligence: types for the setup analysis pipeline and checklist UI.
 */

import type { RunDiagnostics } from "./failure-taxonomy.js";
import type { AgentSetupSummary } from "./agent-setup.js";

/** Status of a single setup step (pass = ready, fail = blocking, warning = optional issue, pending = not done, waiting = blocked by prerequisite). */
export type SetupStepStatus =
  | "pass"
  | "fail"
  | "warning"
  | "pending"
  | "waiting";

/** How the step is handled: auto = run install without asking, guide = show instructions only, user_input = user must fill (e.g. API key), blocker = system prerequisite that cannot be automated (DB, heavy SDK, etc.). */
export type SetupActionType = "auto" | "guide" | "user_input" | "blocker";

/** System-level prerequisite (Node, Python, Docker, Yarn, pnpm, etc.). */
export interface PrerequisiteStep {
  id: string;
  kind: "prerequisite";
  title: string;
  description?: string;
  status: SetupStepStatus;
  actionType: "guide";
  /** Required version if parsed from README or packageManager field (e.g. "18+", "4.1.0") */
  requiredVersion?: string;
  /** Installed version from version check command */
  installedVersion?: string;
  /** Optional: e.g. "Optional but recommended for large model files" */
  optionalNote?: string;
  /** Verification command (e.g. "node --version") */
  verifyCommand?: string;
  /** Download / docs link for Windows */
  downloadLink?: string;
  /** If true, this prerequisite blocks dependency steps until it passes. Default true when not set. */
  isRequired?: boolean;
  /** Command to auto-install (e.g. "corepack enable"). When set, UI shows "Install automatically". */
  installCommand?: string;
}

/** Project-level dependency (npm install, pip install, etc.). */
export interface DependencyStep {
  id: string;
  kind: "dependency";
  title: string;
  description?: string;
  status: SetupStepStatus;
  actionType: "auto";
  /** e.g. "Node packages (package.json)" */
  label: string;
  /** Command to run (e.g. "npm install") */
  installCommand: string;
  /** Working directory relative to project root (e.g. "." or "frontend") */
  workingDirectory: string;
  /** Package manager or tool (npm, pnpm, yarn, pip, dotnet) */
  packageManager?: string;
  /** Approximate count (e.g. 312 packages) — set when known */
  packageCount?: number;
  /** Current progress message when status is pending and running */
  progressMessage?: string;
  /** Last error message if install failed */
  errorMessage?: string;
}

/** Environment variable row for .env UI. */
export type EnvVarStatus = "missing" | "default_ok" | "generated";

export interface EnvVarInfo {
  key: string;
  value: string;
  status: EnvVarStatus;
  /** Comment from .env.example (e.g. "Get your key at https://platform.openai.com") */
  comment?: string;
  /** True if we can auto-generate (SECRET_KEY, JWT_SECRET, etc.) */
  canAutoGenerate?: boolean;
}

/** Environment configuration step (from .env.example). */
export interface EnvConfigStep {
  id: string;
  kind: "env";
  title: string;
  description?: string;
  status: SetupStepStatus;
  actionType: "user_input";
  sourceFile: string;
  variables: EnvVarInfo[];
}

/** Blocker: system-level prerequisite that runmyrepo cannot install (database, heavy SDK, GPU, etc.). User must install manually, then re-scan. */
export interface BlockerStep {
  id: string;
  kind: "blocker";
  title: string;
  description?: string;
  status: "fail";
  actionType: "blocker";
  /** Display message, e.g. "{service} is required but not running on this system" */
  message: string;
  /** Link for "Install {service}" button */
  downloadLink?: string;
  /** hard = blocks Run (e.g. only docker-compose to start); soft = warning only (e.g. DB not running but dev server can start). Omit/undefined treated as soft. */
  severity?: "hard" | "soft";
  /** Short explanation for the user, e.g. "This project references PostgreSQL. It may not fully work without it, but the dev server will likely start." */
  explanation?: string;
}

/** Extracted README setup instructions (Tier 2). */
export interface ReadmeInstructions {
  sourceRef: string;
  /** Line range (e.g. "42-68") */
  lineRange?: string;
  prerequisites: string[];
  steps: string[];
  runCommand?: string;
  /** Commands collected from Run/Start/Usage-style headings and code blocks */
  runSectionCommands?: string[];
  /** Port hinted in README (localhost, --port, etc.) */
  readmePort?: number;
  rawExcerpt?: string;
}

/** Single item in the unified setup checklist (discriminated by kind). */
export type SetupChecklistItem =
  | PrerequisiteStep
  | DependencyStep
  | EnvConfigStep
  | BlockerStep;

/** Paid/free service requirement detected from .env or dependencies. */
export interface ServiceRequirement {
  id: string;
  name: string;
  category:
    | "ai"
    | "payment"
    | "database"
    | "email"
    | "auth"
    | "storage"
    | "monitoring"
    | "messaging"
    | "search"
    | "other";
  costTier: "free" | "free_tier" | "paid";
  freeTierDescription: string | null;
  estimatedMonthlyCost: string | null;
  signupUrl: string;
  envVarName: string;
  detectedFrom: "env" | "dependency" | "docker";
  isRequired: boolean;
}

export interface SetupPlanCostSummary {
  tier: "free" | "free_tier" | "paid";
  freeCount: number;
  freeTierCount: number;
  paidCount: number;
  totalServices: number;
}

export interface SetupPlan {
  projectId: string;
  /** Total steps detected */
  totalSteps: number;
  /** Number of steps that can be automated (dependency installs) */
  automatableCount: number;
  /** All checklist items in display order */
  steps: SetupChecklistItem[];
  /** Extracted README setup section */
  readmeInstructions?: ReadmeInstructions;
  /** Runability classification: app vs library vs monorepo (used for UI guidance). */
  classification?: {
    type: "app" | "library" | "monorepo" | "static" | "unknown";
    confidence: number;
    reason: string;
    suggestion?: string;
    exampleDirs?: string[];
    /** True when workspace tooling or multi-package layout is present (informational; Run may still apply). */
    monorepoStructure?: boolean;
    /** When README + package.json match library-style `npm test` workflow (see DETECTORS.md Node README cross-check). */
    readmeCrosscheckNote?: string;
  };
  /** When this plan was computed */
  analyzedAt: string;
  /** Detected paid/free services (API keys, cloud DBs, etc.) */
  serviceRequirements?: ServiceRequirement[];
  costSummary?: SetupPlanCostSummary;
  /**
   * When true, optional external services (e.g. DB) appear missing but Run may still start a dev UI.
   * Surfaced for UX; launch guard may still block only on hard prerequisites and dependency installs.
   */
  partialRunSuggested?: boolean;
  partialRunReason?: string;
  /** Last structured diagnostics from analysis or policy (optional). */
  diagnostics?: RunDiagnostics;
  /** Repo-local AI agent setup files, skills, commands, MCP configs, and static risk flags. */
  agentSetup?: AgentSetupSummary;
}

/** Result of running one automated step (e.g. npm install). */
export interface SetupRunStepResult {
  stepId: string;
  success: boolean;
  stdout?: string;
  stderr?: string;
  errorMessage?: string;
  /** Structured failure (e.g. missing Rust cargo on PATH during npm install). */
  errorCode?: 'rust_cargo_missing';
}

/** Progress event sent during dependency install (package name, count, total). */
export interface StepProgressEvent {
  projectId: string;
  stepId: string;
  message: string;
  count?: number;
  /** When set with `count`, determinate bar shows count/total. Use `null` to clear a stale total (same unit as count). */
  total?: number | null;
}

/** Persisted setup state per project. */
export type SetupStatus = "needs_setup" | "in_progress" | "complete";

export interface ProjectSetupState {
  projectId: string;
  status: SetupStatus;
  /** IDs of steps we've marked complete (e.g. after user ran install manually) */
  completedStepIds: string[];
  lastAnalyzedAt: string | null;
  /** When user dismissed "Setup complete" banner */
  setupCompleteDismissedAt: string | null;
}
