/**
 * Core project model for the inventory.
 */

export type ProjectType =
  | 'node_web_app'
  | 'node_api'
  | 'flutter_app'
  | 'python_web_app'
  | 'python_web_ui'
  | 'dotnet_web_app'
  | 'dotnet_desktop_app'
  | 'java_web_app'
  | 'java_api'
  | 'go_web_app'
  | 'go_cli'
  | 'rust_web_app'
  | 'rust_cli'
  | 'docker_compose'
  | 'ruby_web_app'
  | 'php_web_app'
  | 'generic_desktop_app'
  | 'docs_playbook'
  | 'unknown';

export type ConfigSource = 'detected' | 'devlauncher_json' | 'manual';

/** active = present on disk; missing = not found last scan; stale = not seen recently */
export type ProjectStatus = 'active' | 'missing' | 'stale';

export interface Project {
  id: string;
  name: string;
  path: string;
  rootPath: string;
  projectHash: string | null;

  type: ProjectType;
  framework: string | null;
  language: string | null;

  configSource: ConfigSource;
  status: ProjectStatus;

  favorite: boolean;
  hidden: boolean;
  archived: boolean;

  tags: string[];
  notes: string;

  detectedPort: number | null;
  detectedUrl: string | null;
  /** Present when the project was added via Git clone from GitHub. */
  githubUrl?: string | null;

  sizeBytes: number | null;
  lastScannedAt: string | null;
  lastSeenAt: string | null;
  lastOpenedAt: string | null;
  lastRunAt: string | null;
  runCount: number;

  gitBranch: string | null;
  lastCommitAt: string | null;
  hasUncommittedChanges: boolean | null;

  iconPath: string | null;

  /** True when key config files (package.json, lockfiles, etc.) changed since last open. */
  changedSinceLastOpened?: boolean;
}
