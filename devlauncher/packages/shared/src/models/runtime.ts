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

  logFilePath: string | null;
  lastError: string | null;
  /** Structured failure when status is failed/stopped with diagnostic metadata */
  diagnostics?: RunDiagnostics | null;
}
