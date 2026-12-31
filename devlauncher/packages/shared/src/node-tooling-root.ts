import fs from "node:fs";
import path from "node:path";

const LOCKFILES = [
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
  "bun.lock",
  "bun.lockb",
];

function isWorkspaceRoot(dir: string): boolean {
  if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return true;
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(dir, "package.json"), "utf-8"),
    ) as { workspaces?: unknown };
    return Boolean(pkg.workspaces);
  } catch {
    return false;
  }
}

/**
 * Folder where `npm install` (or pnpm/yarn/bun) must run for this project.
 *
 * Usually the project itself. For an app inside a monorepo it is the workspace
 * root above it. A parent that only has a lockfile does not count, because its
 * install would not include this project. Never looks past the git repository.
 */
export function resolveNodeToolingRoot(projectPath: string): string {
  const project = path.resolve(projectPath);
  if (LOCKFILES.some((file) => fs.existsSync(path.join(project, file)))) {
    return project;
  }
  let dir = project;
  while (!isWorkspaceRoot(dir)) {
    const parent = path.dirname(dir);
    if (parent === dir || fs.existsSync(path.join(dir, ".git"))) return project;
    dir = parent;
  }
  return dir;
}
