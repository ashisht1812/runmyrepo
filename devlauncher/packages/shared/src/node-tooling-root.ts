import fs from "node:fs";
import path from "node:path";
import micromatch from "micromatch";
import { parse } from "yaml";

const LOCKFILES = [
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
  "bun.lock",
  "bun.lockb",
];

function includesProject(dir: string, project: string): boolean {
  const yaml = path.join(dir, "pnpm-workspace.yaml");
  const manifest = path.join(dir, "package.json");
  const pnpm = fs.existsSync(yaml);
  if (!pnpm && !fs.existsSync(manifest)) return false;
  try {
    const workspaces = pnpm
      ? parse(fs.readFileSync(yaml, "utf8"))?.packages ?? ["**"]
      : JSON.parse(fs.readFileSync(manifest, "utf8")).workspaces;
    const patterns = Array.isArray(workspaces) ? workspaces : workspaces?.packages;
    if (!Array.isArray(patterns) || !patterns.every((p) => typeof p === "string")) return false;
    const relative = path.relative(dir, project).split(path.sep).join("/");
    const globs = patterns.map((p) => p.replace(/^(!?)\.\//, "$1").replace(/\/$/, ""));
    return micromatch([relative], globs).length > 0;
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
  while (true) {
    const parent = path.dirname(dir);
    if (parent === dir || fs.existsSync(path.join(dir, ".git"))) return project;
    if (includesProject(parent, project)) return parent;
    dir = parent;
  }
}
