import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveNodeToolingRoot } from "./node-tooling-root.js";

describe("resolveNodeToolingRoot", () => {
  let repo: string;
  let app: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "rmr-tooling-root-"));
    app = path.join(repo, "apps", "web");
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(path.join(app, "package.json"), "{}");
  });
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  it("uses the pnpm workspace root for an app inside it", () => {
    fs.writeFileSync(path.join(repo, "pnpm-workspace.yaml"), "packages: [apps/*]");
    expect(resolveNodeToolingRoot(app)).toBe(repo);
  });

  it("uses the npm/yarn workspace root for an app inside it", () => {
    fs.writeFileSync(path.join(repo, "package.json"), '{"workspaces":["apps/*"]}');
    expect(resolveNodeToolingRoot(app)).toBe(repo);
  });

  it("keeps non-members and excluded packages local", () => {
    fs.writeFileSync(path.join(repo, "package.json"), '{"workspaces":["packages/*"]}');
    expect(resolveNodeToolingRoot(app)).toBe(app);
    fs.writeFileSync(path.join(repo, "pnpm-workspace.yaml"), "packages: ['apps/*', '!apps/web']");
    expect(resolveNodeToolingRoot(app)).toBe(app);
  });

  it("recognizes Yarn's packages object", () => {
    fs.writeFileSync(path.join(repo, "package.json"), '{"workspaces":{"packages":["./apps/*"]}}');
    expect(resolveNodeToolingRoot(app)).toBe(repo);
  });

  it("ignores a parent that only has a lockfile", () => {
    fs.writeFileSync(path.join(repo, "package.json"), "{}");
    fs.writeFileSync(path.join(repo, "package-lock.json"), "{}");
    expect(resolveNodeToolingRoot(app)).toBe(app);
  });

  it("does not look past the project's own git repository", () => {
    fs.writeFileSync(path.join(repo, "pnpm-workspace.yaml"), "packages: [apps/*]");
    fs.mkdirSync(path.join(app, ".git"));
    expect(resolveNodeToolingRoot(app)).toBe(app);
  });

  it("stays in a project that has its own lockfile", () => {
    fs.writeFileSync(path.join(repo, "pnpm-workspace.yaml"), "packages: [apps/*]");
    fs.writeFileSync(path.join(app, "package-lock.json"), "{}");
    expect(resolveNodeToolingRoot(app)).toBe(app);
  });
});
