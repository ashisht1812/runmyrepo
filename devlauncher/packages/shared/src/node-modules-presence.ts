import fs from "node:fs";
import path from "node:path";

/**
 * Root node_modules, or workspace packages under common monorepo folders
 * with a non-empty node_modules folder (Yarn/npm/pnpm workspaces).
 * Shared by setup analysis and health checks so dependency readiness matches.
 */
export function rootOrWorkspaceNodeModulesPresent(
  projectPath: string,
): boolean {
  const rootNm = path.join(projectPath, "node_modules");
  try {
    if (fs.existsSync(rootNm) && fs.statSync(rootNm).isDirectory()) {
      if (fs.readdirSync(rootNm).length > 0) return true;
    }
  } catch {
    // ignore
  }
  for (const one of ["frontend", "web", "client"]) {
    try {
      const wsNm = path.join(projectPath, one, "node_modules");
      if (
        fs.existsSync(wsNm) &&
        fs.statSync(wsNm).isDirectory() &&
        fs.readdirSync(wsNm).length > 0
      ) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  for (const seg of [
    "apps",
    "packages",
    "libs",
    "services",
    "examples",
    "clients",
    "demos",
  ]) {
    const base = path.join(projectPath, seg);
    try {
      if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) continue;
      const entries = fs.readdirSync(base, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith(".")) continue;
        const wsNm = path.join(base, e.name, "node_modules");
        if (
          fs.existsSync(wsNm) &&
          fs.statSync(wsNm).isDirectory() &&
          fs.readdirSync(wsNm).length > 0
        ) {
          return true;
        }
      }
    } catch {
      continue;
    }
  }
  return false;
}
