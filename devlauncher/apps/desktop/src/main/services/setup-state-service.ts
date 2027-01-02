/**
 * Persist and read setup state per project (needs_setup, complete, dismissed).
 */

import { getDb } from '../infra/db.js';
import type { ProjectSetupState, SetupStatus } from '@devlauncher/shared';

function rowToState(r: {
  project_id: string;
  status: string;
  completed_step_ids: string;
  last_analyzed_at: string | null;
  setup_complete_dismissed_at: string | null;
  has_failing_steps?: number;
}): ProjectSetupState {
  return {
    projectId: r.project_id,
    status: r.status as SetupStatus,
    completedStepIds: JSON.parse(r.completed_step_ids || '[]') as string[],
    lastAnalyzedAt: r.last_analyzed_at,
    setupCompleteDismissedAt: r.setup_complete_dismissed_at,
  };
}

/** Persist has_failing_steps from a setup plan (call after analyzeSetup). */
export function persistSetupPlanResult(projectId: string, hasFailingSteps: boolean): void {
  const db = getDb();
  const now = new Date().toISOString();
  const existing = db.prepare('SELECT project_id FROM project_setup_state WHERE project_id = ?').get(projectId);
  if (existing) {
    db.prepare(
      'UPDATE project_setup_state SET has_failing_steps = ?, last_analyzed_at = ? WHERE project_id = ?'
    ).run(hasFailingSteps ? 1 : 0, now, projectId);
  } else {
    db.prepare(
      `INSERT INTO project_setup_state (project_id, status, completed_step_ids, last_analyzed_at, has_failing_steps) VALUES (?, 'needs_setup', '[]', ?, ?)`
    ).run(projectId, now, hasFailingSteps ? 1 : 0);
  }
}

/** Project IDs that should appear in the "Needs setup" sidebar section. */
export function getProjectIdsNeedingSetup(): string[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT project_id FROM project_setup_state WHERE has_failing_steps = 1 AND (setup_complete_dismissed_at IS NULL OR setup_complete_dismissed_at = '')`
    )
    .all() as { project_id: string }[];
  return rows.map((r) => r.project_id);
}

/** Clear persisted setup progress so the project can go through setup again without re-importing. */
export function resetProjectSetupState(projectId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM project_setup_state WHERE project_id = ?').run(projectId);
}

export function getSetupState(projectId: string): ProjectSetupState | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM project_setup_state WHERE project_id = ?').get(projectId) as
    | {
        project_id: string;
        status: string;
        completed_step_ids: string;
        last_analyzed_at: string | null;
        setup_complete_dismissed_at: string | null;
      }
    | undefined;
  return row ? rowToState(row) : null;
}

export function setSetupStatus(
  projectId: string,
  status: SetupStatus,
  completedStepIds?: string[]
): void {
  const db = getDb();
  const now = new Date().toISOString();
  const existing = db.prepare('SELECT project_id FROM project_setup_state WHERE project_id = ?').get(projectId);
  const ids = completedStepIds ?? (getSetupState(projectId)?.completedStepIds ?? []);
  if (existing) {
    db.prepare(
      `UPDATE project_setup_state SET status = ?, completed_step_ids = ?, last_analyzed_at = ? WHERE project_id = ?`
    ).run(status, JSON.stringify(ids), now, projectId);
  } else {
    db.prepare(
      `INSERT INTO project_setup_state (project_id, status, completed_step_ids, last_analyzed_at) VALUES (?, ?, ?, ?)`
    ).run(projectId, status, JSON.stringify(ids), now);
  }
}

export function addCompletedStep(projectId: string, stepId: string): void {
  const current = getSetupState(projectId);
  const ids = current?.completedStepIds ?? [];
  if (ids.includes(stepId)) return;
  const base = stepId.split(':')[0];
  const kept = ids.filter(id => id !== base && !id.startsWith(`${base}:`));
  setSetupStatus(projectId, current?.status ?? 'in_progress', [...kept, stepId]);
}

export function dismissSetupComplete(projectId: string): void {
  const db = getDb();
  const now = new Date().toISOString();
  const existing = db.prepare('SELECT project_id FROM project_setup_state WHERE project_id = ?').get(projectId);
  if (existing) {
    db.prepare(
      'UPDATE project_setup_state SET setup_complete_dismissed_at = ? WHERE project_id = ?'
    ).run(now, projectId);
  } else {
    db.prepare(
      `INSERT INTO project_setup_state (project_id, status, completed_step_ids, setup_complete_dismissed_at) VALUES (?, 'complete', '[]', ?)`
    ).run(projectId, now);
  }
}

const installInProgressIds = new Set<string>();

export function setInstallInProgress(projectId: string, inProgress: boolean): void {
  if (inProgress) installInProgressIds.add(projectId);
  else installInProgressIds.delete(projectId);
}

export function getInstallInProgressProjectIds(): string[] {
  return Array.from(installInProgressIds);
}
