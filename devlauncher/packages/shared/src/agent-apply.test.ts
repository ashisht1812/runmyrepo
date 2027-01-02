import { describe, it, expect } from "vitest";
import { planAgentApply } from "./agent-apply.js";
import type { AgentInstallable, AgentSetupSummary, TrustLevel } from "./models/agent-setup.js";

function inst(id: string, trust: TrustLevel): AgentInstallable {
  return {
    id,
    kind: "skill",
    host: "claude",
    name: id,
    filePath: `${id}/SKILL.md`,
    directoryPath: id,
    scope: "project",
    installabilityConfidence: "high",
    activeCapability: false,
    riskFlagIds: [],
    trust,
  };
}

function summary(...items: AgentInstallable[]): AgentSetupSummary {
  return {
    hasAgentSetup: items.length > 0,
    hosts: ["claude"],
    installables: items,
    riskFlags: [],
    scannedFiles: [],
    readiness: "ready",
    trustBreakdown: { safe: 0, review: 0, elevated: 0, blocked: 0 },
    fingerprint: "x",
  };
}

const s = summary(
  inst("safe1", "safe"),
  inst("review1", "review"),
  inst("elev1", "elevated"),
  inst("block1", "blocked"),
);

describe("planAgentApply", () => {
  it("preview auto-applies nothing", () => {
    const d = planAgentApply(s, "preview", true);
    expect(d.autoApplyIds).toEqual([]);
    expect(d.stopIds).toEqual(["elev1", "block1"]);
  });

  it("safe auto-applies only safe", () => {
    const d = planAgentApply(s, "safe", true);
    expect(d.autoApplyIds).toEqual(["safe1"]);
    expect(d.requiresApprovalIds).toEqual(["review1"]);
    expect(d.stopIds).toEqual(["elev1", "block1"]);
  });

  it("trusted auto-applies safe + review, still stops elevated/blocked", () => {
    const d = planAgentApply(s, "trusted", true);
    expect(d.autoApplyIds).toEqual(["safe1", "review1"]);
    expect(d.stopIds).toEqual(["elev1", "block1"]);
  });

  it.each(["safe", "trusted"] as const)("%s applies nothing until the repo is trusted", (mode) => {
    const d = planAgentApply(s, mode, false);
    expect(d.mode).toBe("preview");
    expect(d.autoApplyIds).toEqual([]);
    expect(d.requiresApprovalIds).toEqual(["safe1", "review1"]);
  });
});
