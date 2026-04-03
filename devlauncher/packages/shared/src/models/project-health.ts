/**
 * Project health: in-memory analysis (missing deps, broken path, failed run, inactive).
 */

export type HealthIssue = 'broken_path' | 'missing_deps' | 'failed_run' | 'inactive';

export interface ProjectHealth {
  projectId: string;
  issues: HealthIssue[];
}

/** Detailed health check result (post-setup monitoring). Not persisted. */
export interface HealthCheckIssue {
  type: string;
  severity: 'error' | 'warning' | 'info';
  title: string;
  detail: string;
  fixAction: string;
  fixLabel: string;
  detectedAt: string;
}
