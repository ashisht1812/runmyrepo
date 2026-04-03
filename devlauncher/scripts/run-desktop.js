#!/usr/bin/env node
/**
 * Run desktop app script with cwd = apps/desktop so electron-vite
 * resolves root correctly and writes main/preload to apps/desktop/out.
 * Sets ELECTRON_EXEC_PATH when electron's path.txt is missing (e.g. postinstall failed).
 */
const path = require('node:path');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const desktopDir = path.join(repoRoot, 'apps', 'desktop');
const [command = 'dev', ...args] = process.argv.slice(2);

// Use repo's pnpm so we don't rely on PATH
const pnpmName = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const pnpmPath = path.join(repoRoot, 'node_modules', '.bin', pnpmName);
const pnpm = fs.existsSync(pnpmPath) ? pnpmPath : 'pnpm';

// Ensure electron-vite can find Electron when path.txt is missing (e.g. postinstall failed)
const env = { ...process.env };
if (!env.ELECTRON_EXEC_PATH) {
  try {
    const desktopRequire = createRequire(path.join(desktopDir, 'package.json'));
    const electronDir = path.dirname(desktopRequire.resolve('electron'));
    const exeName = process.platform === 'win32' ? 'electron.exe' : 'electron';
    const electronExe = path.join(electronDir, 'dist', exeName);
    if (fs.existsSync(electronExe)) {
      env.ELECTRON_EXEC_PATH = electronExe;
    }
  } catch (_) {
    // electron not installed; pnpm run will fail with a clearer error
  }
}

const result = spawnSync(
  pnpm,
  ['run', command, ...args],
  {
    cwd: desktopDir,
    stdio: 'inherit',
    shell: true,
    env,
  }
);
process.exit(result.status ?? 1);
