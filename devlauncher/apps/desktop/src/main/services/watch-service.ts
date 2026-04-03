/**
 * File watcher for live catalog sync.
 * Watches scan roots; on add/remove of project directories, updates the SQLite inventory
 * in real time. Debounced and ignores node_modules / .venv churn.
 * Unlink and add are both debounced; the renderer gets a single batched refresh.
 */

import path from 'node:path';
import chokidar from 'chokidar';
import { getSettings } from './config-service.js';
import { getProjectIdByPath, markProjectMissing, getProject } from './inventory-service.js';
import { getInstallInProgressProjectIds } from './setup-state-service.js';
import { syncSingleProject } from './scan-service.js';
import { isProjectRootFolder } from './detector-service.js';
import { isSdkOrSystemPath, pathIncludesRecycleBin } from './scan-service.js';
import { invalidateByKey } from './cache-service.js';
import { getMainWindow } from '../window.js';
import { logger } from '../infra/logger.js';
import type { Project } from '@devlauncher/shared';

const DEBOUNCE_MS = 2000;
const NOTIFY_DEBOUNCE_MS = 300;
const WATCH_IGNORED = [
  '**/node_modules',
  '**/.git',
  '**/dist',
  '**/build',
  '**/.next',
  '**/coverage',
  '**/__pycache__/**',
  '**/.venv',
  '**/venv',
  '**/bin',
  '**/obj',
  '**/.turbo/**',
  '**/.nx/**',
  '**/out',
  '**/.output/**',
  '**/target',
  '**/.dart_tool/**',
  '**/.gradle/**',
  '**/__MACOSX/**',
  '**/Thumbs.db',
  '**/$RECYCLE.BIN/**',
];

let watchers: chokidar.FSWatcher[] = [];
let addDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let unlinkDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let notifyDebounceTimer: ReturnType<typeof setTimeout> | null = null;
const pendingAddDirs = new Set<string>();
const pendingUnlinkDirs = new Set<string>();
let pendingNotify = false;

function scheduleNotify() {
  pendingNotify = true;
  if (notifyDebounceTimer) return;
  notifyDebounceTimer = setTimeout(() => {
    notifyDebounceTimer = null;
    pendingNotify = false;
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('inventory:changed', {});
    }
  }, NOTIFY_DEBOUNCE_MS);
}

function flushUnlinkQueue() {
  unlinkDebounceTimer = null;
  const dirs = [...pendingUnlinkDirs];
  pendingUnlinkDirs.clear();
  let count = 0;
  for (const normalized of dirs) {
    if (!normalized) continue;
    if (isPathUnderInstallingProject(normalized)) continue;
    try {
      const id = getProjectIdByPath(normalized);
      if (id) {
        markProjectMissing(id);
        count += 1;
      }
    } catch {
      // ignore
    }
  }
  if (count > 0) {
    logger.info('Watch: marked', count, 'project(s) missing (folders removed)');
    scheduleNotify();
  }
}

function flushAddQueue() {
  addDebounceTimer = null;
  const dirs = [...pendingAddDirs];
  pendingAddDirs.clear();
  if (dirs.length === 0) return;

  const toSync: string[] = [];
  for (const dir of dirs) {
    const normalized = path.normalize(dir).replace(/[/\\]+$/, '');
    if (!normalized) continue;
    if (isPathUnderInstallingProject(normalized)) continue;
    try {
      if (!isProjectRootFolder(normalized)) continue;
      if (isSdkOrSystemPath(normalized)) continue;
      toSync.push(normalized);
    } catch {
      // skip
    }
  }

  let index = 0;
  const runNext = () => {
    if (index >= toSync.length) {
      if (toSync.length > 0) {
        scheduleNotify();
        logger.info('Watch: sync complete —', toSync.length, 'project(s) in catalog');
      }
      return;
    }
    const dir = toSync[index++];
    syncSingleProject(dir)
      .then((project) => {
        if (project) {
          invalidateByKey(`setup:${project.id}`);
          invalidateByKey(`health:${project.id}`);
          invalidateByKey(`summary:${path.normalize(project.path)}`);
          logger.info('Watch: added/updated project', project.name, project.path);
        }
      })
      .catch((e) => logger.warn('Watch: sync failed for', dir, e))
      .finally(() => runNext());
  };
  runNext();
}

function scheduleAdd(dirPath: string) {
  const normalized = path.normalize(dirPath).replace(/[/\\]+$/, '');
  if (!normalized) return;
  pendingAddDirs.add(normalized);
  if (addDebounceTimer) clearTimeout(addDebounceTimer);
  addDebounceTimer = setTimeout(flushAddQueue, DEBOUNCE_MS);
}

function scheduleUnlink(dirPath: string) {
  const normalized = path.normalize(dirPath).replace(/[/\\]+$/, '');
  if (!normalized) return;
  pendingUnlinkDirs.add(normalized);
  if (unlinkDebounceTimer) clearTimeout(unlinkDebounceTimer);
  unlinkDebounceTimer = setTimeout(flushUnlinkQueue, DEBOUNCE_MS);
}

/** True if the given path is under a project that is currently running an install (suppress watcher events). */
function isPathUnderInstallingProject(dirPath: string): boolean {
  const normalized = path.normalize(dirPath).replace(/[/\\]+$/, '');
  const ids = getInstallInProgressProjectIds();
  for (const id of ids) {
    const proj = getProject(id);
    if (!proj?.path) continue;
    const projectRoot = path.normalize(proj.path).replace(/[/\\]+$/, '');
    if (normalized === projectRoot || normalized.startsWith(projectRoot + path.sep)) return true;
  }
  return false;
}

function handleAddDir(dirPath: string) {
  if (isPathUnderInstallingProject(dirPath)) return;
  scheduleAdd(dirPath);
}

function handleUnlinkDir(dirPath: string) {
  if (isPathUnderInstallingProject(dirPath)) return;
  scheduleUnlink(dirPath);
}

/** Skip watching bare drive roots (e.g. E:\, C:\) to avoid huge event storms and freezes. */
function isBareDriveRoot(p: string): boolean {
  const norm = path.normalize(p).replace(/[/\\]+$/, '');
  const parts = norm.split(path.sep).filter(Boolean);
  const first = parts[0] ?? '';
  return parts.length <= 1 && (first.length <= 2 && /^[a-zA-Z]:?$/.test(first));
}

/**
 * Start watching all enabled scan roots. Replaces any existing watchers.
 */
export function startWatching(): void {
  stopWatching();
  const settings = getSettings();
  const roots = settings.scanRoots.filter((r) => r.enabled && r.path);
  if (roots.length === 0) return;

  for (const root of roots) {
    const normalized = path.normalize(root.path);
    if (isBareDriveRoot(normalized)) {
      logger.warn(
        'Watch: skipping bare drive root (add a folder, e.g. E:\\Projects instead of E:\\):',
        normalized
      );
      continue;
    }
    try {
      const watcher = chokidar.watch(normalized, {
        persistent: true,
        ignoreInitial: true,
        ignored: [
          ...WATCH_IGNORED,
          (watchPath: string) => pathIncludesRecycleBin(watchPath),
        ],
        depth: Math.min(root.maxDepth ?? 3, 4),
        awaitWriteFinish: { stabilityThreshold: 300 },
        usePolling: false,
        ignorePermissionErrors: true,
        atomic: false,
      });
      watcher.on('addDir', handleAddDir);
      watcher.on('unlinkDir', handleUnlinkDir);
      watchers.push(watcher);
      logger.info('Watch: started for', normalized);
    } catch (e) {
      logger.warn('Watch: failed to start for', normalized, e);
    }
  }
}

/**
 * Stop all watchers and clear debounce timer.
 */
export function stopWatching(): void {
  if (addDebounceTimer) {
    clearTimeout(addDebounceTimer);
    addDebounceTimer = null;
  }
  if (unlinkDebounceTimer) {
    clearTimeout(unlinkDebounceTimer);
    unlinkDebounceTimer = null;
  }
  if (notifyDebounceTimer) {
    clearTimeout(notifyDebounceTimer);
    notifyDebounceTimer = null;
  }
  pendingAddDirs.clear();
  pendingUnlinkDirs.clear();
  pendingNotify = false;
  for (const w of watchers) {
    try {
      w.close();
    } catch {
      // ignore
    }
  }
  watchers = [];
  logger.info('Watch: stopped');
}
