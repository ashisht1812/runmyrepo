import { describe, expect, it } from "vitest";
import {
  getActiveBlockerWarnings,
  getLaunchBlockedReason,
} from "./setup-launch-guard.js";
import type { SetupPlan } from "./models/setup.js";

const basePlan = (): Omit<SetupPlan, "steps"> => ({
  projectId: "p1",
  totalSteps: 1,
  automatableCount: 0,
  analyzedAt: new Date().toISOString(),
});

describe("getLaunchBlockedReason", () => {
  it("does not block when dependency step is warning", () => {
    const plan: SetupPlan = {
      ...basePlan(),
      steps: [
        {
          id: "dep_rust",
          kind: "dependency",
          title: "Rust",
          label: "crates",
          status: "warning",
          actionType: "auto",
          installCommand: "cargo fetch",
          workingDirectory: ".",
        },
      ],
    };
    expect(getLaunchBlockedReason(plan)).toBeNull();
  });

  it("blocks when dependency step fails", () => {
    const plan: SetupPlan = {
      ...basePlan(),
      steps: [
        {
          id: "dep_node",
          kind: "dependency",
          title: "Node",
          label: "npm",
          status: "fail",
          actionType: "auto",
          installCommand: "npm install",
          workingDirectory: ".",
        },
      ],
    };
    expect(getLaunchBlockedReason(plan)).toContain(
      "Dependencies are not ready",
    );
  });

  it("does not block when optional Ruby prereq fails but Node dep passes and Ruby gems are warning (hybrid repo)", () => {
    const plan: SetupPlan = {
      ...basePlan(),
      steps: [
        {
          id: "prereq_ruby",
          kind: "prerequisite",
          title: "Ruby",
          status: "fail",
          actionType: "guide",
          verifyCommand: "ruby --version",
          isRequired: false,
        },
        {
          id: "dep_node",
          kind: "dependency",
          title: "Node packages",
          label: "npm",
          status: "pass",
          actionType: "auto",
          installCommand: "npm install",
          workingDirectory: ".",
        },
        {
          id: "dep_ruby",
          kind: "dependency",
          title: "Ruby gems",
          label: "Ruby gems (Gemfile)",
          status: "warning",
          actionType: "auto",
          installCommand: "bundle install",
          workingDirectory: ".",
        },
      ],
    };
    expect(getLaunchBlockedReason(plan)).toBeNull();
  });

  it("returns active blocker steps for confirm UX", () => {
    const plan: SetupPlan = {
      ...basePlan(),
      steps: [
        {
          id: "b1",
          kind: "blocker",
          title: "Postgres",
          status: "fail",
          actionType: "blocker",
          message: "DB not running",
          severity: "soft",
        },
      ],
    };
    const w = getActiveBlockerWarnings(plan);
    expect(w).toHaveLength(1);
    expect(w[0]!.title).toBe("Postgres");
  });

  it("ignores blocker rows for launch gating", () => {
    const plan: SetupPlan = {
      ...basePlan(),
      steps: [
        {
          id: "b1",
          kind: "blocker",
          title: "Postgres",
          status: "fail",
          actionType: "blocker",
          message: "DB not running",
          severity: "soft",
        },
      ],
    };
    expect(getLaunchBlockedReason(plan)).toBeNull();
  });
});
