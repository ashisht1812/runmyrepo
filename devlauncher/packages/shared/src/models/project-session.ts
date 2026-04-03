/**
 * Project session: latest run/stop/error state per project (one row per project).
 */

export type ProjectSessionStatus = 'running' | 'stopped' | 'error';

export type PortConflictResolution = 'kill_process' | 'next_port';

export interface ProjectSession {
  id: string;
  projectId: string;
  lastStartedAt: string | null;
  lastStoppedAt: string | null;
  lastStatus: ProjectSessionStatus;
  lastPort: number | null;
  lastCommand: string;
  /** Launch profile used for the last start/start+resume (for resume fidelity). */
  lastLaunchProfileId: string | null;
  lastError: string | null;
  lastOpenedAt: string | null;
  lastPortConflictResolution: PortConflictResolution | null;
}
