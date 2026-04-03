import { ipcMain, dialog } from 'electron';
import { getMainWindow } from '../window.js';
import { getSettings, saveSettings, getScanRootsWithMetadata } from '../services/config-service.js';
import { startWatching } from '../services/watch-service.js';
import { removeProjectsByRootPath } from '../services/inventory-service.js';
import { clearAllCache, getCacheStats } from '../services/cache-service.js';
import type { AppSettings } from '@devlauncher/shared';

function isBareDriveRoot(p: string): boolean {
  const normalized = p.replace(/[/\\]+$/, '').trim();
  return /^[A-Z]:$/i.test(normalized) || normalized.length <= 3;
}

/** True only for the Windows system drive (C:\). Other drives like D:\, E:\ are not blocked. */
function isSystemDriveRoot(p: string): boolean {
  const normalized = p.replace(/[/\\]+$/, '').trim().toUpperCase();
  return normalized === 'C' || normalized === 'C:';
}

function isCloudSyncedPath(p: string): boolean {
  const lower = p.toLowerCase();
  return lower.includes('onedrive') || lower.includes('dropbox') || lower.includes('google drive') || lower.includes('icloud');
}

export function registerSettingsIpc(): void {
  ipcMain.handle('settings:get', async () => {
    return getSettings();
  });

  ipcMain.handle('settings:save', async (_event, settings: AppSettings) => {
    const warnings: string[] = [];
    for (const root of settings.scanRoots) {
      if (isBareDriveRoot(root.path) && isSystemDriveRoot(root.path)) {
        return {
          error: 'Scanning the system drive (C:\\) is not allowed. It contains Windows, Program Files, and AppData. Use a specific folder on another drive (e.g. E:\\Projects).',
        };
      }
      if (isCloudSyncedPath(root.path)) {
        warnings.push(`"${root.path}" is in a cloud-synced folder (OneDrive, Dropbox, etc.). Scanning may be slower.`);
      }
    }
    saveSettings(settings);
    startWatching();
    const result = getSettings();
    return warnings.length > 0 ? { ...result, warnings } : result;
  });

  ipcMain.handle('scan-roots:list', async () => {
    return getScanRootsWithMetadata();
  });

  ipcMain.handle('scan-roots:remove', async (_event, rootPath: string) => {
    const settings = getSettings();
    const next = {
      ...settings,
      scanRoots: settings.scanRoots.filter((r) => r.path !== rootPath),
    };
    saveSettings(next);
    const remainingPaths = next.scanRoots.map((r) => r.path);
    removeProjectsByRootPath(rootPath, remainingPaths);
    startWatching();
    return getScanRootsWithMetadata();
  });

  ipcMain.handle('dialog:showOpenDirectory', async () => {
    const win = getMainWindow();
    const result = await dialog.showOpenDialog(win ?? undefined, {
      properties: ['openDirectory'],
      title: 'Add folder to scan',
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { cancelled: true as const };
    }
    return { path: result.filePaths[0], cancelled: false as const };
  });

  ipcMain.handle('cache:clear', async () => {
    clearAllCache();
    return { success: true };
  });

  ipcMain.handle('cache:stats', async () => {
    return getCacheStats();
  });
}
