/**
 * Renderer utilities.
 */
export function noop(): void {}

/** Names that are project types, not real project names — don't use as display name. */
const GENERIC_TYPE_NAMES = new Set([
  'node', 'python', '.net', 'desktop', 'unknown', 'api', 'web',
  'node web', 'node api', 'python web', 'python ui', 'frontend', 'backend',
]);

/** Whether a stored name is meaningful (not empty, ".", drive letter, or generic type). */
function isReadableName(s: string): boolean {
  const t = s.trim();
  if (!t) return false;
  if (t === '.') return false;
  if (/^[a-z]:$/i.test(t)) return false;
  if (/^[a-z]:\.$/i.test(t)) return false;
  if (t.length <= 2 && /^[a-z]:?$/i.test(t)) return false;
  if (GENERIC_TYPE_NAMES.has(t.toLowerCase())) return false;
  return true;
}

/** Last path segment (folder name), or cleaned path; never returns drive-only like "e:". */
function folderFromPath(pathStr: string): string {
  const parts = pathStr.replace(/[/\\]+/g, '/').split('/').filter(Boolean);
  const last = parts[parts.length - 1];
  if (last && !/^[a-z]:$/i.test(last)) return last;
  const joined = parts.join(' › ');
  return joined || 'Project';
}

/**
 * Display name for a project with priority:
 * (a) Saved project name if readable — but if it looks like "parent — folder" (folder
 *     redundant with path), show only the folder/project part so the folder name isn't
 *     duplicated in the display.
 * (b) Otherwise folder name from path
 * (c) Otherwise "Project"
 */
export function getProjectDisplayName(project: { name: string; path: string }): string {
  const folder = folderFromPath(project.path);
  const name = project.name.trim();
  // Monorepo scan names like "workspace — app" or "repo — pkg — ui": prefer the last segment when it matches the folder on disk.
  const dashParts = name.split(/\s+[-—]\s+/).map((s) => s.trim()).filter(Boolean);
  if (dashParts.length >= 2) {
    const suffix = dashParts[dashParts.length - 1];
    if (isReadableName(suffix) && (suffix === folder || folder.toLowerCase() === suffix.toLowerCase())) {
      return suffix;
    }
  }
  if (isReadableName(project.name)) return project.name;
  return folder || 'Project';
}

/** True if project is a bare drive root or ghost entry (e.g. "e:.") — hide from lists and attention. */
export function isBareDriveOrGhostProject(project: { path: string; name: string }): boolean {
  const pathNorm = project.path.replace(/[/\\]+$/, '').trim();
  if (/^[a-z]:[\\/]?$/i.test(pathNorm)) return true;
  if (pathNorm.length <= 3 && /^[a-z]:/i.test(pathNorm)) return true;
  if (project.name.length <= 2 && /^[a-z]:?\.?$/i.test(project.name.trim())) return true;
  return false;
}

/** Truncate with ellipsis; maxLength includes the "…". */
export function truncateWithEllipsis(str: string, maxLength: number): string {
  if (str.length <= maxLength) return str;
  if (maxLength <= 1) return '…';
  return str.slice(0, maxLength - 1) + '…';
}

/** e.g. "2h ago", "3 days ago" */
export function relativeTime(iso: string | null | undefined): string {
  if (iso == null || iso === '') return '—';
  const d = new Date(iso);
  const t = d.getTime();
  if (Number.isNaN(t)) return '—';
  const n = Date.now();
  const diffMs = n - t;
  const diffM = Math.floor(diffMs / 60000);
  const diffH = Math.floor(diffMs / 3600000);
  const diffD = Math.floor(diffMs / 86400000);
  if (diffM < 1) return 'just now';
  if (diffM < 60) return `${diffM}m ago`;
  if (diffH < 24) return `${diffH}h ago`;
  if (diffD < 7) return `${diffD} days ago`;
  return d.toLocaleDateString(undefined, { dateStyle: 'short' });
}
