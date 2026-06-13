/**
 * Running instance: temporary process state.
 */

import type { RunDiagnostics } from "./failure-taxonomy.js";

export type RunningInstanceStatus =
  | 'starting'
  | 'running'
  | 'stopping'
  | 'failed'
  | 'stopped';

export type RunningInstanceRuntimeMode = 'http' | 'process' | 'task';

export interface RunningInstance {
  id: string;
  projectId: string;
  launchProfileId: string;

  pid: number;
  status: RunningInstanceStatus;

  startedAt: string;
  exitedAt: string | null;
  exitCode: number | null;

  detectedPorts: number[];
  readyUrls: string[];
  runtimeMode?: RunningInstanceRuntimeMode;

  logFilePath: string | null;
  lastError: string | null;
  /** Structured failure when status is failed/stopped with diagnostic metadata */
  diagnostics?: RunDiagnostics | null;
  /**
   * Set when the server responded (status running) but the served page looks
   * like a placeholder / dead-end (e.g. Express "Cannot GET /", a maintenance
   * page). A hint, not a verdict — the UI shows it instead of a plain success
   * so we never claim "your app is running" for a page we can't confirm works.
   */
  readinessWarning?: string | null;
}
