import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  hasNoNodeDependencies,
  rootOrWorkspaceNodeModulesPresent,
} from "./node-modules-presence.js";

function mkdirp(p: string) {
  fs.mkdirSync(p, { recursive: true });
}

describe("hasNoNodeDependencies", () => {
  it.each([
    ['{"scripts":{"start":"node server.js"}}', true],
    ['{"dependencies":{}}', true],
    ['{"devDependencies":{"vite":"5"}}', false],
    ['{"workspaces":["apps/*"]}', false],
    ['{"scripts":{"postinstall":"cd client && npm install"}}', false],
    ["not json", false],
  ])("%s -> %s", (packageJson, expected) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rwnm-"));
    fs.writeFileSync(path.join(dir, "package.json"), packageJson);
    expect(hasNoNodeDependencies(dir)).toBe(expected);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

it("a pnpm workspace root always has something to install", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rwnm-"));
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  fs.writeFileSync(path.join(dir, "pnpm-workspace.yaml"), "packages: [apps/*]");
  expect(hasNoNodeDependencies(dir)).toBe(false);
  fs.rmSync(dir, { recursive: true, force: true });
});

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

  it("returns true for apps/<pkg>/node_modules with content", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rwnm-"));
    mkdirp(path.join(dir, "apps", "web", "node_modules", "react"));
    expect(rootOrWorkspaceNodeModulesPresent(dir)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
