/**
 * Executable trust rules for the agent setup apply flow. Pure (no fs / no exec)
 * so it runs in renderer and main and is unit-tested in CI.
 *
 * Modes:
 * - preview: nothing auto-applies (read-only).
 * - safe: only `safe` installables auto-apply; review/elevated/blocked held.
 * - trusted: `safe` + `review` auto-apply; `elevated`/`blocked` always stop and
 *   require explicit per-step action.
 *
 * Until the user trusts the repo, every mode acts as `preview`: the scan is only a
 * heuristic, so "safe" is not enough to copy files into the user's agent folder.
 */

import type { AgentSetupSummary } from "./models/agent-setup.js";

export type AgentApplyMode = "preview" | "safe" | "trusted";

export interface AgentApplyDecision {
  mode: AgentApplyMode;
  /** Installable ids that may auto-apply in this mode. */
  autoApplyIds: string[];
  /** Installable ids held for explicit user approval. */
  requiresApprovalIds: string[];
  /** Installable ids that never auto-run (elevated/blocked). */
  stopIds: string[];
}

export function planAgentApply(
  summary: AgentSetupSummary,
  mode: AgentApplyMode,
  repoTrusted: boolean,
): AgentApplyDecision {
  const effective: AgentApplyMode = repoTrusted ? mode : "preview";

  const autoApplyIds: string[] = [];
  const requiresApprovalIds: string[] = [];
  const stopIds: string[] = [];

  for (const item of summary.installables) {
    if (item.trust === "elevated" || item.trust === "blocked") {
      stopIds.push(item.id);
      continue;
    }
    const canAuto =
      effective === "safe"
        ? item.trust === "safe"
        : effective === "trusted"
          ? item.trust === "safe" || item.trust === "review"
          : false; // preview
    if (canAuto) autoApplyIds.push(item.id);
    else requiresApprovalIds.push(item.id);
  }

  return { mode: effective, autoApplyIds, requiresApprovalIds, stopIds };
}
