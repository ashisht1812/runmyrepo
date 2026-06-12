import fs from "node:fs";
import path from "node:path";

function nodeModulesDirReady(nmPath: string): boolean {
  try {
    if (!fs.existsSync(nmPath) || !fs.statSync(nmPath).isDirectory()) {
      return false;
    }
    if (fs.readdirSync(nmPath).length > 0) return true;
    const pnpmStore = path.join(nmPath, ".pnpm");
    return fs.existsSync(pnpmStore) && fs.statSync(pnpmStore).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Root node_modules, or workspace packages under common monorepo folders
 * with a non-empty node_modules folder (Yarn/npm/pnpm workspaces).
 * Shared by setup analysis and health checks so dependency readiness matches.
 */
export function rootOrWorkspaceNodeModulesPresent(
  projectPath: string,
): boolean {
  if (nodeModulesDirReady(path.join(projectPath, "node_modules"))) {
    return true;
  }
  for (const one of ["frontend", "web", "client"]) {
    if (nodeModulesDirReady(path.join(projectPath, one, "node_modules"))) {
      return true;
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
        if (
          nodeModulesDirReady(path.join(base, e.name, "node_modules"))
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
