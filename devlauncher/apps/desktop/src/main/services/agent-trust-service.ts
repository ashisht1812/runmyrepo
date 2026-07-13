/**
 * Persist the user's trust decision for a project's agent setup.
 * Trusting a repo allows safe + review agent steps to auto-apply after approval;
 * elevated/blocked steps still never auto-run.
 */

import { getDb } from "../infra/db.js";
import type { AgentTrustPref } from "@devlauncher/shared";

export function getAgentTrust(projectId: string): AgentTrustPref {
  const db = getDb();
  const row = db
    .prepare(
      "SELECT project_id, trusted, decided_at FROM agent_trust_prefs WHERE project_id = ?",
    )
    .get(projectId) as
    | { project_id: string; trusted: number; decided_at: string | null }
    | undefined;
  return {
    projectId,
    trusted: row ? row.trusted === 1 : false,
    decidedAt: row?.decided_at ?? null,
  };
}

export function setAgentTrust(
  projectId: string,
  trusted: boolean,
): AgentTrustPref {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO agent_trust_prefs (project_id, trusted, decided_at)
     VALUES (?, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET trusted = excluded.trusted, decided_at = excluded.decided_at`,
  ).run(projectId, trusted ? 1 : 0, now);
  return { projectId, trusted, decidedAt: now };
}
