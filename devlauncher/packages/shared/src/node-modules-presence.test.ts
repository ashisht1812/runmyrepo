import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { rootOrWorkspaceNodeModulesPresent } from "./node-modules-presence.js";

function mkdirp(p: string) {
  fs.mkdirSync(p, { recursive: true });
}

describe("rootOrWorkspaceNodeModulesPresent", () => {
  it("returns true when root node_modules has at least one entry (small install)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rwnm-"));
    mkdirp(path.join(dir, "node_modules", "a"));
    expect(rootOrWorkspaceNodeModulesPresent(dir)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("returns false when node_modules is missing", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rwnm-"));
    expect(rootOrWorkspaceNodeModulesPresent(dir)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("returns false when root node_modules is empty", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rwnm-"));
    mkdirp(path.join(dir, "node_modules"));
    expect(rootOrWorkspaceNodeModulesPresent(dir)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("returns false when root lockfile exists but root node_modules is empty", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rwnm-"));
    fs.writeFileSync(path.join(dir, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
    mkdirp(path.join(dir, "apps", "web", "node_modules", "react"));
    expect(rootOrWorkspaceNodeModulesPresent(dir)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("returns true for Yarn PnP via .pnp.cjs without node_modules", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rwnm-"));
    fs.writeFileSync(path.join(dir, ".pnp.cjs"), "module.exports = {};\n");
    expect(rootOrWorkspaceNodeModulesPresent(dir)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
