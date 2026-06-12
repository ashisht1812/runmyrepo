import type {
  SetupPlan,
  PrerequisiteStep,
  DependencyStep,
  BlockerStep,
} from "./models/setup.js";

/** Active setup blockers (e.g. DB not listening) — soft warnings; use before launch for confirm UX. */
export function getActiveBlockerWarnings(plan: SetupPlan): BlockerStep[] {
  return plan.steps.filter(
    (s): s is BlockerStep => s.kind === "blocker" && s.status === "fail",
  );
}

/**
 * Launch gating aligned with `runAutomatedStep` / setup UI:
 * - Prerequisites: required steps must be pass or warning (warning = still runnable).
 * - Dependencies: pass or warning allows Run; fail or waiting blocks.
 * - Blocker steps: never block here (soft guidance only); env gaps never block.
 */
export function getLaunchBlockedReason(plan: SetupPlan): string | null {
  for (const s of plan.steps) {
    if (s.kind === "blocker") continue;
    if (s.kind === "prerequisite") {
      const p = s as PrerequisiteStep;
      if (p.isRequired === false) continue;
      if (p.status === "pass" || p.status === "warning") continue;
      const extra = p.description?.trim();
      if (extra) {
        return `${p.title} is not ready. ${extra}`;
      }
      return `${p.title} is not ready. Finish setup (install or fix prerequisites) before running.`;
    }
    if (s.kind === "dependency") {
      const d = s as DependencyStep;
      if (d.status === "pass" || d.status === "warning") continue;
      return `Dependencies are not ready (${d.label}). Install them from the setup panel before running.`;
    }
    // Env / API keys: never block Run. Many apps (e.g. Vite) start fine while optional AI keys are unset;
    // .env.example placeholders are not a reliable "must fix before launch" contract. Setup panel still
    // lists missing vars; runtime errors remain visible in logs if something is truly required.
    if (s.kind === "env") {
      continue;
    }
  }
  return null;
}
