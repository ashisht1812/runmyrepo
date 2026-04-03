import path from 'node:path';

/**
 * Normalize path for consistent storage and comparison (Windows).
 */
export function normalizePath(p: string): string {
  return path.normalize(p).replace(/\//g, path.sep);
}

/**
 * Get project "name" from path (last segment).
 */
export function nameFromPath(p: string): string {
  const normalized = normalizePath(p);
  const base = path.basename(normalized);
  return base || normalized;
}

/** True if the string is a meaningful display name (not empty, ".", or drive letter like "e:"). */
export function isReadableProjectName(s: string): boolean {
  const t = s.trim();
  if (!t) return false;
  if (t === '.') return false;
  if (/^[a-z]:\.?$/i.test(t)) return false;
  return true;
}

/** Folder name from path; never returns drive-only. */
function folderFromPathSegments(pathStr: string): string {
  const parts = pathStr.replace(/[/\\]+/g, '/').split('/').filter(Boolean);
  const last = parts[parts.length - 1];
  if (last && !/^[a-z]:$/i.test(last)) return last;
  return parts.join(' › ') || 'Project';
}

/**
 * Ensure a project name is never meaningless (e.g. ".", "e:").
 * Use when persisting: if chosen name is not readable, fall back to path-derived name.
 */
export function ensureReadableProjectName(name: string, projectPath: string): string {
  if (isReadableProjectName(name)) return name;
  return folderFromPathSegments(projectPath) || 'Project';
}
