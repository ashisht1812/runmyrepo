/**
 * Session tracking: one row per project, updated on run/stop/error.
 */

import type { ProjectSession, ProjectSessionStatus, PortConflictResolution } from '@devlauncher/shared';
import { getDb } from '../infra/db.js';

interface Row {
  id: string;
  project_id: string;
  last_started_at: string | null;
  last_stopped_at: string | null;
  last_status: string;
  last_port: number | null;
  last_command: string;
  last_launch_profile_id: string | null;
  last_error: string | null;
  last_opened_at: string | null;
  last_port_conflict_resolution: string | null;
}

function rowToSession(r: Row): ProjectSession {
  return {
    id: r.id,
    projectId: r.project_id,
    lastStartedAt: r.last_started_at,
    lastStoppedAt: r.last_stopped_at,
    lastStatus: r.last_status as ProjectSessionStatus,
    lastPort: r.last_port,
    lastCommand: r.last_command ?? '',
    lastLaunchProfileId: r.last_launch_profile_id ?? null,
    lastError: r.last_error,
    lastOpenedAt: r.last_opened_at,
    lastPortConflictResolution: (r.last_port_conflict_resolution as PortConflictResolution | undefined) ?? null,
  };
}

const DEFAULT_SESSION: Omit<ProjectSession, 'id' | 'projectId'> = {
  lastStartedAt: null,
  lastStoppedAt: null,
  lastStatus: 'stopped',
  lastPort: null,
  lastCommand: '',
  lastLaunchProfileId: null,
  lastError: null,
  lastOpenedAt: null,
  lastPortConflictResolution: null,
};

/**
 * Get the latest session for a project, or null if none.
 */
export function getLastSession(projectId: string): ProjectSession | null {
  const database = getDb();
  const row = database
    .prepare('SELECT * FROM project_sessions WHERE project_id = ?')
    .get(projectId) as Row | undefined;
  if (!row) return null;
  return rowToSession(row);
}

/**
 * Get last session for multiple projects in one query. Returns a map projectId -> session (or null).
 */
export function getLastSessions(projectIds: string[]): Record<string, ProjectSession | null> {
  if (projectIds.length === 0) return {};
  const database = getDb();
  const placeholders = projectIds.map(() => '?').join(',');
  const rows = database
    .prepare(`SELECT * FROM project_sessions WHERE project_id IN (${placeholders})`)
    .all(...projectIds) as Row[];
  const map: Record<string, ProjectSession | null> = {};
  for (const id of projectIds) map[id] = null;
  for (const r of rows) map[r.project_id] = rowToSession(r);
  return map;
}

/**
 * Project IDs that have a session with last_status = 'error' (for Needs Attention).
 */
export function getProjectIdsWithErrorSession(): string[] {
  const database = getDb();
  const rows = database
    .prepare("SELECT project_id FROM project_sessions WHERE last_status = 'error'")
    .all() as { project_id: string }[];
  return rows.map((r) => r.project_id);
}

export type SessionUpsert = Partial<Omit<ProjectSession, 'id'>> & { projectId: string };

/**
 * Upsert session for a project. Only the latest session per project is kept (by project_id).
 */
export function upsertSession(updates: SessionUpsert): void {
  const database = getDb();
  const existing = getLastSession(updates.projectId);
  const merged: ProjectSession = {
    ...DEFAULT_SESSION,
    ...(existing ?? {}),
    ...updates,
    id: updates.projectId,
    projectId: updates.projectId,
  };

  const resolution = merged.lastPortConflictResolution ?? null;
  database
    .prepare(
      `INSERT INTO project_sessions (
        id, project_id, last_started_at, last_stopped_at, last_status,
        last_port, last_command, last_launch_profile_id, last_error, last_opened_at, last_port_conflict_resolution
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET
        last_started_at = excluded.last_started_at,
        last_stopped_at = excluded.last_stopped_at,
        last_status = excluded.last_status,
        last_port = excluded.last_port,
        last_command = excluded.last_command,
        last_launch_profile_id = excluded.last_launch_profile_id,
        last_error = excluded.last_error,
        last_opened_at = excluded.last_opened_at,
        last_port_conflict_resolution = excluded.last_port_conflict_resolution`
    )
    .run(
      merged.projectId,
      merged.projectId,
      merged.lastStartedAt,
      merged.lastStoppedAt,
      merged.lastStatus,
      merged.lastPort,
      merged.lastCommand,
      merged.lastLaunchProfileId ?? null,
      merged.lastError,
      merged.lastOpenedAt,
      resolution
    );
}
