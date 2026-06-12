import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const roots = ["apps", "packages", "scripts", "tests"];
const extensions = new Set([".js", ".jsx", ".mjs", ".mts", ".ts", ".tsx"]);
const prunedDirectories = new Set([
  ".claude",
  ".git",
  ".pnpm-store",
  ".turbo",
  ".vite",
  "dist",
  "node_modules",
  "out",
  "release",
]);
const prunedRelativePaths = new Set([
  "tests/e2e-real/repos",
  "tests/e2e/.e2e-work",
  "tests/performance/.perf-work",
  "tests/validation/.electron-userData",
  "tests/validation/.repos",
  "tests/validation/.runs",
  "tests/validation/.userdata",
]);

function toPosixPath(filePath) {
  return filePath.split(path.sep).join("/");
}

function shouldPrune(dir) {
  const name = path.basename(dir);
  const relative = toPosixPath(path.relative(process.cwd(), dir));
  return prunedDirectories.has(name) || prunedRelativePaths.has(relative);
}

function collectFiles(dir, files) {
  if (!fs.existsSync(dir) || shouldPrune(dir)) return;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(fullPath, files);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name === "vitest.config.ts") continue;
    if (extensions.has(path.extname(entry.name))) {
      files.push(toPosixPath(fullPath));
    }
  }
}

const files = [];
for (const root of roots) {
  collectFiles(root, files);
}

const eslintBin = path.join("node_modules", "eslint", "bin", "eslint.js");
const result = spawnSync(
  process.execPath,
  ["--max-old-space-size=4096", eslintBin, ...files, ...process.argv.slice(2)],
  { stdio: "inherit" },
);

process.exit(result.status ?? 1);
