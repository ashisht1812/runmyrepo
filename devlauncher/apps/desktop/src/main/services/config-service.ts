import fs from 'node:fs';
import path from 'node:path';
import { appSettingsSchema, BUILT_IN_EXCLUSIONS, type AppSettings, type AppSettingsOutput } from '@devlauncher/shared';
import { getSettingsPath } from '../infra/paths.js';
import { logger } from '../infra/logger.js';
import { getDb } from '../infra/db.js';

const defaultSettings: AppSettingsOutput = appSettingsSchema.parse({});

let cached: AppSettingsOutput | null = null;

function ensureDirFor(filePath: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Load settings from disk (settings.json). Validates with Zod.
 */
export function loadSettings(): AppSettingsOutput {
  if (cached) return cached;
  const path = getSettingsPath();
  try {
    if (fs.existsSync(path)) {
      const raw = JSON.parse(fs.readFileSync(path, 'utf-8'));
      cached = appSettingsSchema.parse(raw) as AppSettingsOutput;
      return cached;
    }
  } catch (e) {
    logger.warn('Failed to load settings, using defaults', e);
  }
  cached = { ...defaultSettings };
  if (cached.excludePatterns.length === 0) {
    cached = { ...cached, excludePatterns: [...BUILT_IN_EXCLUSIONS] };
  }
  return cached;
}

/**
 * Save settings to disk. Overwrites settings.json (app config only, not project files).
 */
export function saveSettings(settings: AppSettings): void {
  const path = getSettingsPath();
  ensureDirFor(path);
  const parsed = appSettingsSchema.parse(settings) as AppSettingsOutput;
  fs.writeFileSync(path, JSON.stringify(parsed, null, 2), 'utf-8');
  cached = parsed;
  syncScanRootsToDb(parsed);
  logger.debug('Settings saved');
}

/**
 * Sync scan roots to DB for quick load (denormalized).
 */
function syncScanRootsToDb(settings: AppSettingsOutput): void {
  const database = getDb();
  database.exec('DELETE FROM scan_roots');
  const stmt = database.prepare(
    'INSERT INTO scan_roots (path, enabled, max_depth, added_at) VALUES (?, ?, ?, ?)'
  );
  for (const root of settings.scanRoots) {
    stmt.run(root.path, root.enabled ? 1 : 0, root.maxDepth, root.addedAt);
  }
}

/**
 * Get current settings (load from disk if needed).
 */
export function getSettings(): AppSettingsOutput {
  return loadSettings();
}

export interface ScanRootWithMetadata {
  path: string;
  enabled: boolean;
  maxDepth: number;
  addedAt: string;
  lastScannedAt: string | null;
  projectCount: number;
}

/**
 * List scan roots with project count and last scanned time for the Settings UI.
 * Project count includes projects whose root_path equals the scan root or is under it.
 */
export function getScanRootsWithMetadata(): ScanRootWithMetadata[] {
  const settings = getSettings();
  const database = getDb();
  const countStmt = database.prepare(
    'SELECT COUNT(*) as n FROM projects WHERE root_path = ? OR root_path LIKE ?'
  );
  return settings.scanRoots.map((root) => {
    const prefix = root.path.endsWith(path.sep) ? root.path : root.path + path.sep;
    const likePattern = prefix + '%';
    const row = countStmt.get(root.path, likePattern) as { n: number } | undefined;
    return {
      path: root.path,
      enabled: root.enabled,
      maxDepth: root.maxDepth,
      addedAt: root.addedAt,
      lastScannedAt: root.lastScannedAt ?? null,
      projectCount: row?.n ?? 0,
    };
  });
}
