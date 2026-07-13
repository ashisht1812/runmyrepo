/**
 * Typed API exposed by preload (window.devlauncher).
 * Mirrors the preload bridge; do not import from preload in renderer.
 */

import type {
  Project,
  LaunchProfile,
  RunningInstance,
  ProjectSession,
  ProjectHealth,
  HealthCheckIssue,
  SetupPlan,
  ProjectSetupState,
  GitHubRepoRef,
  GitHubRepoMeta,
  ClonePreview,
  CloneProgress,
  ClonePreflight,
  RootCauseHint,
  AgentHostStatus,
  AgentRepoPreview,
  AgentApplyResult,
  AgentTrustPref,
  AgentVerificationResult,
} from "@devlauncher/shared";
import type { AppSettings } from "@devlauncher/shared";

export interface ListProjectsOptions {
  search?: string;
  type?: Project["type"];
  favorite?: boolean;
  hidden?: boolean;
  archived?: boolean;
  sort?: "name" | "lastOpened" | "lastSeen";
}

export interface ScanProgress {
  foldersScanned: number;
  projectsDetected: number;
  currentPath?: string;
}

export interface ResumeResult {
  status: "running" | "starting" | "error";
  port: number | null;
  /** Use with logs.tail(instanceId) and launch.onState() for logs stream. */
  instanceId: string | null;
  /** When set, UI should show warning before/during resume (previous run had errors). */
  lastError?: string;
}

export type StartResult =
  | { instanceId: string }
  | { portConflict: { port: number; pid: number | null } }
  | { error: string }
  | null;

export interface ScanRootWithMetadata {
  path: string;
  enabled: boolean;
  maxDepth: number;
  addedAt: string;
  lastScannedAt: string | null;
  projectCount: number;
}

export interface AppInfo {
  version: string;
  electron: string;
  node: string;
  chromium: string;
  sqlite: string;
  os: string;
  dbPath: string;
  configPath: string;
}

export interface DevLauncherApi {
  inventory: {
    list: (options?: ListProjectsOptions) => Promise<Project[]>;
    get: (id: string) => Promise<Project | null>;
    launchProfiles: (projectId: string) => Promise<LaunchProfile[]>;
    updateLaunchProfileCommand: (
      projectId: string,
      launchProfileId: string,
      command: string | null,
    ) => Promise<LaunchProfile | null>;
    updateUserFields: (
      id: string,
      updates: Partial<
        Pick<Project, "favorite" | "hidden" | "archived" | "notes" | "tags"> & {
          name: string;
        }
      >,
    ) => Promise<Project | null>;
    recordOpened: (id: string) => Promise<void>;
    getProjectSummary: (
      projectId: string,
    ) => Promise<{ title: string | null; description: string | null }>;
    /** Catalog clone URL + git `origin` (for GitHub source). */
    getSourceUrl: (projectId: string) => Promise<{
      catalogUrl: string | null;
      gitRemoteUrl: string | null;
      displayUrl: string | null;
      remoteDiffersFromCatalog: boolean;
    }>;
    onCatalogChanged: (
      callback: (data: { project?: Project; missingPath?: string }) => void,
    ) => () => void;
  };
  launch: {
    start: (projectId: string, launchProfileId: string) => Promise<StartResult>;
    startHyperframesSample: (projectId: string) => Promise<StartResult>;
    resolvePortConflict: (
      projectId: string,
      launchProfileId: string,
      resolution: "kill" | "nextPort",
      portConflict: { port: number; pid: number | null },
    ) => Promise<StartResult>;
    stop: (instanceId: string) => Promise<void>;
    listRunning: () => Promise<RunningInstance[]>;
    listAll: () => Promise<RunningInstance[]>;
    onState: (callback: (running: RunningInstance[]) => void) => () => void;
    openUrl: (url: string) => Promise<void>;
    openFolder: (folderPath: string) => Promise<void>;
    openInVSCode: (folderPath: string) => Promise<{ openedInEditor: boolean }>;
    openInTerminal: (folderPath: string) => Promise<void>;
    resumeProject: (projectId: string) => Promise<ResumeResult>;
    getLastSession: (projectId: string) => Promise<ProjectSession | null>;
    getLastSessions: (
      projectIds: string[],
    ) => Promise<Record<string, ProjectSession | null>>;
    getProjectIdsWithErrorSession: () => Promise<string[]>;
    onProcessExited: (
      callback: (data: {
        projectId: string;
        projectName: string;
        exitCode: number;
        instanceId: string;
        rootCauseHint?: RootCauseHint;
      }) => void,
    ) => () => void;
    onReadmeFallback: (
      callback: (data: {
        projectId: string;
        message: string;
        profileName: string;
      }) => void,
    ) => () => void;
  };
  settings: {
    get: () => Promise<AppSettings>;
    save: (settings: AppSettings) => Promise<AppSettings>;
  };
  scanRoots: {
    list: () => Promise<ScanRootWithMetadata[]>;
    remove: (rootPath: string) => Promise<ScanRootWithMetadata[]>;
  };
  dialog: {
    showOpenDirectory: (opts?: { title?: string }) => Promise<
      { path: string; cancelled: false } | { cancelled: true }
    >;
    showMessageBox: (opts: {
      type?: "none" | "info" | "error" | "question" | "warning";
      title?: string;
      message: string;
      detail?: string;
      buttons?: string[];
      defaultId?: number;
      cancelId?: number;
    }) => Promise<{ response: number }>;
  };
  app: {
    getInfo: () => Promise<AppInfo>;
    checkGit: () => Promise<{ available: boolean; version: string | null }>;
    setWindowTitle: (title: string) => Promise<void>;
    openDataFolder: () => Promise<void>;
    clearProjectCatalog: () => Promise<{ ok: boolean }>;
    resetAll: () => Promise<{ ok: boolean }>;
    checkUpdates: () => Promise<{
      current: string;
      latest: string;
      downloadUrl: string | null;
    }>;
    clearCache: () => Promise<void>;
    getCacheStats: () => Promise<{
      total: number;
      byType: Record<string, number>;
    }>;
    resolveCargoExe: () => Promise<{
      cargoExe: string | null;
      source: "registry" | "override" | "known-dir" | "none";
      cargoHome?: string;
      rustupHome?: string;
    }>;
  };
  cache: {
    clear: () => Promise<{ success: boolean }>;
    stats: () => Promise<{ total: number; byType: Record<string, number> }>;
  };
  scan: {
    start: () => Promise<{ foldersScanned: number; projectsDetected: number }>;
    cancel: () => Promise<void>;
    onProgress: (callback: (data: ScanProgress) => void) => () => void;
    onProject: (callback: (project: Project) => void) => () => void;
    onComplete: (
      callback: (data: {
        foldersScanned: number;
        projectsDetected: number;
      }) => void,
    ) => () => void;
  };
  logs: {
    tail: (instanceId: string, lines?: number) => Promise<string>;
    path: (instanceId: string) => Promise<string | null>;
    clear: (instanceId: string) => Promise<void>;
  };
  health: {
    getProjectHealth: (projectId: string) => Promise<ProjectHealth | null>;
    getHealthForProjects: (
      projectIds: string[],
    ) => Promise<Record<string, ProjectHealth>>;
    check: (projectId: string) => Promise<HealthCheckIssue[]>;
    fix: (
      projectId: string,
      fixAction: string,
    ) => Promise<{ success: boolean; error?: string }>;
    getCachedForDashboard: () => Promise<
      Array<{ projectId: string; issues: HealthCheckIssue[] }>
    >;
  };
  agent: {
    detectHosts: () => Promise<AgentHostStatus[]>;
    previewRepo: (url: string) => Promise<AgentRepoPreview>;
    getTrust: (projectId: string) => Promise<AgentTrustPref>;
    setTrust: (projectId: string, trusted: boolean) => Promise<AgentTrustPref>;
    verify: (projectId: string) => Promise<AgentVerificationResult>;
    apply: (
      projectId: string,
      mode: "preview" | "safe" | "trusted",
    ) => Promise<AgentApplyResult>;
  };
  setup: {
    getPlan: (projectId: string) => Promise<SetupPlan | null>;
    getNeedsSetupIds: () => Promise<string[]>;
    getInstallInProgressIds: () => Promise<string[]>;
    getState: (projectId: string) => Promise<ProjectSetupState | null>;
    runAutomatedStep: (
      projectId: string,
      stepId: string,
    ) => Promise<{
      success: boolean;
      errorMessage?: string;
      stderr?: string;
      errorCode?: "rust_cargo_missing";
    }>;
    cancelStep: (projectId: string, stepId: string) => Promise<void>;
    runPrerequisiteInstall: (
      projectId: string,
      stepId: string,
    ) => Promise<{ success: boolean; errorMessage?: string }>;
    recheckPrerequisites: (projectId: string) => Promise<SetupPlan | null>;
    /** Invalidate cached plan and re-analyze (use after failed runs or to redo setup). */
    reanalyzeProject: (projectId: string) => Promise<SetupPlan | null>;
    /** Clear persisted setup state and re-analyze (retry setup without re-importing). */
    resetProjectSetup: (projectId: string) => Promise<SetupPlan | null>;
    updateEnvVar: (
      projectId: string,
      key: string,
      value: string,
    ) => Promise<boolean>;
    generateSecret: () => Promise<string>;
    dismissComplete: (projectId: string) => Promise<void>;
    setStatus: (
      projectId: string,
      status: "needs_setup" | "in_progress" | "complete",
    ) => Promise<void>;
    onStepProgress: (
      callback: (data: import("@devlauncher/shared").StepProgressEvent) => void,
    ) => () => void;
  };
  clone: {
    validateUrl: (
      url: string,
    ) => Promise<{ valid: boolean; repoRef?: GitHubRepoRef; error?: string }>;
    preflight: (url: string) => Promise<ClonePreflight>;
    fetchMeta: (
      owner: string,
      repo: string,
    ) => Promise<
      GitHubRepoMeta | { error: string; message: string; retryAfter?: number }
    >;
    preview: (
      owner: string,
      repo: string,
      branch?: string,
      subdirectory?: string | null,
    ) => Promise<ClonePreview>;
    start: (options: {
      url: string;
      destination: string;
      shallow: boolean;
      branch?: string | null;
      option: "full_setup" | "clone_only";
      sourceUrl?: string;
    }) => Promise<{
      success: boolean;
      projectId?: string;
      setupTriggered?: boolean;
      error?: string;
    }>;
    cancel: (sessionId: string) => Promise<{ cancelled: boolean }>;
    checkExisting: (
      githubUrl: string,
    ) => Promise<{ exists: boolean; projectId?: string; path?: string }>;
    pullLatest: (
      projectId: string,
    ) => Promise<{ success: boolean; output: string; error?: string }>;
    resolveDestination: (
      repoName: string,
      basePath?: string,
    ) => Promise<string>;
    destinationExists: (
      destinationPath: string,
    ) => Promise<{ exists: boolean }>;
    getFreeDiskSpace: (dirPath: string) => Promise<{ freeBytes: number }>;
    onProgress: (
      callback: (data: { sessionId: string; progress: CloneProgress }) => void,
    ) => void;
    offProgress: () => void;
    onOpenFromProtocol: (
      callback: (data: { url: string }) => void,
    ) => () => void;
  };
}

declare global {
  interface Window {
    devlauncher: DevLauncherApi;
  }
}

export {};
