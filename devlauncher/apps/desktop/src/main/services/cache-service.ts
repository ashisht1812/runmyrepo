/**
 * Persistent SQLite cache keyed by content fingerprint.
 * Used for version checks, setup plans, README summaries, and health to avoid
 * recomputing identical results on every startup.
 */

import { getDb } from '../infra/db.js';
import { logger } from '../infra/logger.js';

export interface CacheEntry<T = unknown> {
  value: T;
  fingerprint: string;
  createdAt: string;
}

export function getCached<T>(key: string, currentFingerprint: string): T | null {
  const db = getDb();
  const row = db
    .prepare('SELECT value, fingerprint, expires_at FROM cache_entries WHERE cache_key = ?')
    .get(key) as { value: string; fingerprint: string; expires_at: string | null } | undefined;

  if (!row) return null;

  if (row.expires_at && new Date(row.expires_at) < new Date()) {
    db.prepare('DELETE FROM cache_entries WHERE cache_key = ?').run(key);
    return null;
  }

  if (row.fingerprint !== currentFingerprint) return null;

  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

export function setCache<T>(
  key: string,
  type: string,
  fingerprint: string,
  value: T,
  ttlMs?: number
): void {
  const db = getDb();
  const now = new Date().toISOString();
  const expiresAt = ttlMs ? new Date(Date.now() + ttlMs).toISOString() : null;

  db.prepare(
    `
    INSERT OR REPLACE INTO cache_entries (cache_key, cache_type, fingerprint, value, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `
  ).run(key, type, fingerprint, JSON.stringify(value), now, expiresAt);
}

export function invalidateByType(type: string): void {
  const db = getDb();
  db.prepare('DELETE FROM cache_entries WHERE cache_type = ?').run(type);
  logger.debug('Cache invalidated:', type);
}

export function invalidateByKey(key: string): void {
  const db = getDb();
  db.prepare('DELETE FROM cache_entries WHERE cache_key = ?').run(key);
}

export function clearAllCache(): void {
  const db = getDb();
  db.prepare('DELETE FROM cache_entries').run();
  logger.info('All cache cleared');
}

export function getCacheStats(): { total: number; byType: Record<string, number> } {
  const db = getDb();
  const total = (db.prepare('SELECT COUNT(*) as n FROM cache_entries').get() as { n: number }).n;
  const types = db
    .prepare('SELECT cache_type, COUNT(*) as n FROM cache_entries GROUP BY cache_type')
    .all() as { cache_type: string; n: number }[];
  const byType: Record<string, number> = {};
  for (const t of types) byType[t.cache_type] = t.n;
  return { total, byType };
}
