/**
 * Project health analyzer. Results are cached in SQLite by a quick fingerprint
 * (path + node_modules/.env existence) with 5-minute TTL.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ProjectHealth, HealthIssue } from '@devlauncher/shared';
import type { Project } from '@devlauncher/shared';
import { getProject } from './inventory-service.js';
import { nodeModulesPresentForProject } from './setup-analysis-service.js';
import { getLastSession } from './session-service.js';
import { getCached, setCache } from './cache-service.js';

const INACTIVE_DAYS = 30;
const INACTIVE_MS = INACTIVE_DAYS * 24 * 60 * 60 * 1000;
const HEALTH_TTL_MS = 5 * 60 * 1000; // 5 minutes

function isNodeProject(type: string): boolean {
  return type.startsWith('node');
}

function healthFingerprint(project: Project): string {
  const parts: string[] = [project.path];
  try {
    parts.push(nodeModulesPresentForProject(project.path) ? '1' : '0');
    parts.push(fs.existsSync(path.join(project.path, '.env')) ? '1' : '0');
    parts.push(fs.existsSync(project.path) ? '1' : '0');
  } catch {
    parts.push('0', '0', '0');
  }
  return parts.join('|');
}

function computeProjectHealth(projectId: string, project: NonNullable<ReturnType<typeof getProject>>): ProjectHealth {
  const issues: HealthIssue[] = [];

  const dirExists = fs.existsSync(project.path);
  if (!dirExists) {
    issues.push('broken_path');
    return { projectId, issues };
  }

  if (isNodeProject(project.type)) {
    if (!nodeModulesPresentForProject(project.path)) {
      issues.push('missing_deps');
    }
  }

  const session = getLastSession(projectId);
  if (session?.lastStatus === 'error') {
    issues.push('failed_run');
  }

  const cutoff = Date.now() - INACTIVE_MS;
  const lastOpened = project.lastOpenedAt ? new Date(project.lastOpenedAt).getTime() : 0;
  const lastSeen = project.lastSeenAt ? new Date(project.lastSeenAt).getTime() : 0;
  const lastActivity = Math.max(lastOpened, lastSeen);
  if (lastActivity > 0 && lastActivity < cutoff) {
    issues.push('inactive');
  }

  return { projectId, issues };
}

export function getProjectHealth(projectId: string): ProjectHealth | null {
  const project = getProject(projectId);
  if (!project) return null;

  const fp = healthFingerprint(project);
  const cached = getCached<ProjectHealth>(`health:${projectId}`, fp);
  if (cached) return cached;

  const result = computeProjectHealth(projectId, project);
  setCache(`health:${projectId}`, 'health', fp, result, HEALTH_TTL_MS);
  return result;
}

export function getHealthForProjects(projectIds: string[]): Record<string, ProjectHealth> {
  const out: Record<string, ProjectHealth> = {};
  for (const id of projectIds) {
    const health = getProjectHealth(id);
    if (health) out[id] = health;
  }
  return out;
}
