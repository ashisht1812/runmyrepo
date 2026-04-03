import path from 'node:path';
import { app } from 'electron';

/**
 * App data and user data paths for runmyrepo (Windows).
 */

function getAppDataRoot(): string {
  return app.getPath('userData');
}

export function getDbPath(): string {
  return path.join(getAppDataRoot(), 'runmyrepo.db');
}

export function getLogsDir(): string {
  return path.join(getAppDataRoot(), 'logs');
}

export function getSettingsPath(): string {
  return path.join(getAppDataRoot(), 'settings.json');
}
