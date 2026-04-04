/**
 * Clone from URL: types for GitHub repo reference, metadata, clone session, and preview.
 */

/** Parsed result from a GitHub URL */
export interface GitHubRepoRef {
  owner: string;
  repo: string;
  branch: string | null;
  subdirectory: string | null;
  url: string;
  cloneUrl: string;
  cloneTransport: 'https' | 'ssh';
}

/** Metadata fetched from GitHub API */
export interface GitHubRepoMeta {
  owner: string;
  repo: string;
  fullName: string;
  description: string | null;
  stars: number;
  forks: number;
  primaryLanguage: string | null;
  languages: string[];
  license: string | null;
  defaultBranch: string;
  sizeKB: number;
  updatedAt: string;
  isPrivate: boolean;
  topics: string[];
  hasDockerfile: boolean;
}

/** The state of a clone operation */
export type CloneStatus =
  | 'idle'
  | 'validating'
  | 'fetching_meta'
  | 'ready'
  | 'cloning'
  | 'cloned'
  | 'analyzing'
  | 'setting_up'
  | 'paused'
  | 'complete'
  | 'error'
  | 'cancelled';

export interface CloneProgress {
  status: CloneStatus;
  phase: string | null;
  percent: number;
  receivedBytes: number;
  totalBytes: number;
  elapsedSeconds: number;
  error: string | null;
}

/** Full clone session state */
export interface CloneSession {
  id: string;
  repoRef: GitHubRepoRef;
  repoMeta: GitHubRepoMeta | null;
  destination: string;
  cloneOption: 'full_setup' | 'clone_only' | 'preview';
  progress: CloneProgress;
  setupPlanId: string | null;
  projectId: number | null;
  createdAt: string;
}

/** What the preview mode returns (lightweight, no clone needed) */
export interface ClonePreview {
  repoMeta: GitHubRepoMeta;
  detectedStack: string[];
  detectedFrameworks: string[];
  prerequisites: { name: string; required: boolean }[];
  hasEnvExample: boolean;
  envVarCount: number;
  estimatedSetupComplexity: 'simple' | 'moderate' | 'complex';
  costTier: 'free' | 'free_tier' | 'paid';
  paidServices: { name: string; freeTierDescription: string | null }[];
  blockers: string[];
}

export interface ClonePreflight {
  gitInstalled: boolean;
  gitVersion: string | null;
  githubReachable: boolean;
  repoAccess: 'public' | 'private' | 'unknown';
  authLikelyRequired: boolean;
  authMode: 'none' | 'token' | 'ssh' | 'https';
  canProceed: boolean;
  error: string | null;
}
