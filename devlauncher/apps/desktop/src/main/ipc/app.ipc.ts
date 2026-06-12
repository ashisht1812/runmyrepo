import { ipcMain, shell, app } from 'electron';
import { execSync } from 'node:child_process';
import { getDbPath, getSettingsPath } from '../infra/paths.js';
import { getDb } from '../infra/db.js';
import { saveSettings } from '../services/config-service.js';
import { clearAllCache, getCacheStats } from '../services/cache-service.js';
import { appSettingsSchema } from '@devlauncher/shared';
import { getMainWindow } from '../window.js';
import { processService } from '../services/process-service.js';
import { resolveCargoExe } from '../services/setup-analysis-service.js';

async function stopAllRunningProcesses(): Promise<void> {
  for (const inst of processService.listRunning()) {
    try {
      await processService.stop(inst.id);
    } catch {
      // ignore
    }
  }
}

function deleteProjectCatalogRows(database: ReturnType<typeof getDb>): void {
  database.exec(`
    DELETE FROM running_instances;
    DELETE FROM launch_profiles;
    DELETE FROM project_sessions;
    DELETE FROM project_setup_state;
    DELETE FROM projects;
  `);
}

function notifyCatalogChanged(): void {
  const win = getMainWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send('inventory:changed', {});
  }
}

// In a packaged build app.getVersion() reads apps/desktop/package.json; in dev
// (electron run as defaultApp) it reports Electron's own version, so fall back.
const APP_VERSION = app.isPackaged ? app.getVersion() : '0.1.0';

export function registerAppIpc(): void {
  ipcMain.handle('app:setWindowTitle', (_event, title: string) => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) win.setTitle(title || 'runmyrepo');
  });

  ipcMain.handle('app:getInfo', async () => {
    const versions = process.versions;
    const dbPath = getDbPath();
    const configPath = getSettingsPath();
    return {
      version: APP_VERSION,
      electron: versions.electron ?? '—',
      node: versions.node ?? '—',
      chromium: versions.chrome ?? '—',
      sqlite: 'better-sqlite3',
      os: process.platform,
      dbPath,
      configPath,
    };
  });

  ipcMain.handle('app:resolveCargoExe', async () => {
    return resolveCargoExe();
  });

  ipcMain.handle('app:checkGit', async () => {
    try {
      const version = execSync('git --version', {
        encoding: 'utf-8',
        timeout: 5000,
        windowsHide: true,
      }).trim();
      return { available: true, version: version || null };
    } catch {
      return { available: false, version: null };
    }
  });

  ipcMain.handle('app:openDataFolder', async () => {
    const dir = app.getPath('userData');
    await shell.openPath(dir);
  });

  ipcMain.handle('app:clearProjectCatalog', async () => {
    await stopAllRunningProcesses();
    const database = getDb();
    deleteProjectCatalogRows(database);
    clearAllCache();
    notifyCatalogChanged();
    return { ok: true };
  });

  ipcMain.handle('app:resetAll', async () => {
    await stopAllRunningProcesses();
    const database = getDb();
    deleteProjectCatalogRows(database);
    database.exec(`DELETE FROM scan_roots;`);
    clearAllCache();
    const defaults = appSettingsSchema.parse({});
    saveSettings(defaults);
    notifyCatalogChanged();
    return { ok: true };
  });

  ipcMain.handle('app:clearCache', () => {
    clearAllCache();
  });

  ipcMain.handle('app:getCacheStats', () => {
    return getCacheStats();
  });

  ipcMain.handle('app:checkUpdates', async () => {
    try {
      const res = await fetch(
        'https://api.github.com/repos/ashisht1812/runmyrepo/releases/latest',
        { headers: { Accept: 'application/vnd.github.v3+json' } }
      );
      if (!res.ok) return { current: APP_VERSION, latest: APP_VERSION, downloadUrl: null };
      const data = (await res.json()) as { tag_name?: string; html_url?: string };
      const latest = data.tag_name?.replace(/^v/, '') ?? APP_VERSION;
      return {
        current: APP_VERSION,
        latest,
        downloadUrl: latest !== APP_VERSION ? data.html_url ?? null : null,
      };
    } catch {
      return { current: APP_VERSION, latest: APP_VERSION, downloadUrl: null };
    }
  });
}
