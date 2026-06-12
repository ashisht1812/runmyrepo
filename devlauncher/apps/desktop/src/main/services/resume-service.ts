/**
 * Resume project: re-run using last session, wait for ready, optional auto-open browser.
 */

import { shell } from 'electron';
import { processService } from './process-service.js';
import { getLastSession } from './session-service.js';
import { listLaunchProfiles } from './inventory-service.js';
import type {
  LaunchProfile,
  ProjectSession,
  RunningInstance,
} from '@devlauncher/shared';

const WAIT_READY_POLL_MS = 400;
const WAIT_READY_TIMEOUT_MS = 60_000;

function profileCommandSignature(p: LaunchProfile): string {
  return `${p.command ?? ''} ${(p.args ?? []).join(' ')}`.trim().toLowerCase();
}

function pickResumeProfile(
  profiles: LaunchProfile[],
  session: ProjectSession | null,
): LaunchProfile | null {
  if (profiles.length === 0) return null;
  const byId = session?.lastLaunchProfileId
    ? profiles.find((p) => p.id === session.lastLaunchProfileId)
    : undefined;
  if (byId) return byId;
  const lastCmd = session?.lastCommand?.trim().toLowerCase();
  if (lastCmd) {
    const hit = profiles.find((p) => {
      const sig = profileCommandSignature(p);
      return (
        sig === lastCmd ||
        (sig.length > 0 && (lastCmd.endsWith(sig) || sig.endsWith(lastCmd)))
      );
    });
    if (hit) return hit;
  }
  return profiles.find((p) => p.isDefault) ?? profiles[0] ?? null;
}

export type ResumeStatus = 'running' | 'starting' | 'error';

export interface ResumeResult {
  status: ResumeStatus;
  port: number | null;
  instanceId: string | null;
  /** When set, UI should show warning before/during resume (last run had errors). */
  lastError?: string;
}

function waitForInstanceReady(projectId: string): Promise<RunningInstance | null> {
  const start = Date.now();
  return new Promise((resolve) => {
    function poll() {
      if (Date.now() - start >= WAIT_READY_TIMEOUT_MS) {
        resolve(null);
        return;
      }
      const all = processService.listAll();
      const inst = all.find((i) => i.projectId === projectId);
      if (!inst) {
        setTimeout(poll, WAIT_READY_POLL_MS);
        return;
      }
      if (inst.status === 'running') {
        resolve(inst);
        return;
      }
      if (inst.status === 'failed' || inst.status === 'stopped') {
        resolve(inst);
        return;
      }
      setTimeout(poll, WAIT_READY_POLL_MS);
    }
    poll();
  });
}

/**
 * Resume a project: fetch last session, re-run last command, optionally open browser when ready.
 * Returns status, port, instanceId (for logs via logs.tail), and lastError when previous run had errors (show warning).
 */
export async function resumeProject(projectId: string): Promise<ResumeResult> {
  const session = getLastSession(projectId);
  const profiles = listLaunchProfiles(projectId);
  const defaultProfile = pickResumeProfile(profiles, session);

  if (!defaultProfile) {
    return {
      status: 'error',
      port: null,
      instanceId: null,
      ...(session?.lastError && { lastError: session.lastError }),
    };
  }

  // Re-run last command (running/stopped → run; error → run but return lastError so UI shows warning)
  const startResult = await processService.start(projectId, defaultProfile.id);
  if (!startResult) {
    return { status: 'error', port: null, instanceId: null };
  }
  if ('error' in startResult) {
    return {
      status: 'error',
      port: null,
      instanceId: null,
      lastError: startResult.error,
    };
  }
  const instanceId = 'instanceId' in startResult ? startResult.instanceId : null;
  if (!instanceId) {
    return {
      status: 'error',
      port: session?.lastPort ?? null,
      instanceId: null,
      ...(session?.lastError && { lastError: session.lastError }),
    };
  }

  const inst = await waitForInstanceReady(projectId);
  const port = inst?.detectedPorts?.[0] ?? session?.lastPort ?? null;
  const status: ResumeStatus =
    inst?.status === 'running' ? 'running' : inst?.status === 'failed' ? 'error' : 'starting';

  if (inst?.status === 'running' && inst.readyUrls?.[0] && session?.lastPort != null) {
    void shell.openExternal(inst.readyUrls[0]);
  }

  return {
    status,
    port,
    instanceId,
    ...(session?.lastError && { lastError: session.lastError }),
  };
}
