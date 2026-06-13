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

/** Lockfiles whose presence means the install target is *this* directory's root. */
const ROOT_LOCKFILES = [
  "bun.lock",
  "bun.lockb",
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
];

function hasRootLockfile(dir: string): boolean {
  return ROOT_LOCKFILES.some((f) => fs.existsSync(path.join(dir, f)));
}

/** Yarn PnP installs have no node_modules at all — `.pnp.cjs` is the install stamp. */
function isYarnPnpInstalled(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, ".pnp.cjs")) ||
    fs.existsSync(path.join(dir, ".pnp.loader.mjs"))
  );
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
  if (isYarnPnpInstalled(projectPath)) {
    return true;
  }
  // When this directory has a root lockfile, package managers hoist the install
  // into ./node_modules — so an empty root means "not installed", full stop.
  // A stray node_modules inside one workspace package must NOT mark the whole
  // tree installed (this produced a false "all dependencies installed" / "ready
  // to run" banner on bun and pnpm monorepos before the deps were ever fetched).
  if (hasRootLockfile(projectPath)) {
    return false;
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
