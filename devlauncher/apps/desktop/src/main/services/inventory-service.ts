import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import type { Project, LaunchProfile } from '@devlauncher/shared';
import { projectId, launchProfileId, parseGitHubUrl } from '@devlauncher/shared';
import { getDb } from '../infra/db.js';
import { contentHashProject } from '../infra/hash-project.js';
import { withoutEditedProfiles } from './readme-launch-merge.js';
import { nowISO } from '@devlauncher/shared';

export interface ListProjectsOptions {
  search?: string;
  type?: Project['type'];
  favorite?: boolean;
  hidden?: boolean;
  archived?: boolean;
  /** If undefined, only 'active' (non-missing) projects are returned so the catalog reflects current scan. Pass 'missing' or omit filter to include missing. */
  status?: Project['status'];
  sort?: 'name' | 'lastOpened' | 'lastSeen';
}

/**
 * List projects with optional search, filter, and sort.
 */
export function listProjects(options: ListProjectsOptions = {}): Project[] {
  const database = getDb();
  let sql = 'SELECT * FROM projects WHERE 1=1';
  const params: unknown[] = [];

  if (options.search != null && options.search.trim() !== '') {
    sql += ' AND (name LIKE ? OR path LIKE ? OR notes LIKE ?)';
    const term = `%${options.search.trim()}%`;
    params.push(term, term, term);
  }
  if (options.type != null) {
    sql += ' AND type = ?';
    params.push(options.type);
  }
  if (options.favorite != null) {
    sql += ' AND favorite = ?';
    params.push(options.favorite ? 1 : 0);
  }
  if (options.hidden != null) {
    sql += ' AND hidden = ?';
    params.push(options.hidden ? 1 : 0);
  }
  if (options.archived != null) {
    sql += ' AND archived = ?';
    params.push(options.archived ? 1 : 0);
  }
  if (options.status !== undefined) {
    sql += ' AND status = ?';
    params.push(options.status);
  } else {
    sql += " AND status = 'active'";
  }
  if (options.hidden === undefined) {
    sql += ' AND hidden = 0';
  }

  const sort = options.sort ?? 'lastOpened';
  if (sort === 'name') sql += ' ORDER BY name COLLATE NOCASE';
  else if (sort === 'lastOpened') sql += ' ORDER BY last_opened_at IS NULL, last_opened_at DESC, name COLLATE NOCASE';
  else sql += ' ORDER BY last_seen_at IS NULL, last_seen_at DESC, name COLLATE NOCASE';

  const rows = database.prepare(sql).all(...params) as Row[];
  return rows.map(rowToProject);
}

interface Row {
  id: string;
  name: string;
  path: string;
  root_path: string;
  project_hash: string | null;
  type: string;
  framework: string | null;
  language: string | null;
  config_source: string;
  status: string;
  favorite: number;
  hidden: number;
  archived: number;
  tags: string;
  notes: string;
  detected_port: number | null;
  detected_url: string | null;
  size_bytes: number | null;
  last_scanned_at: string | null;
  last_seen_at: string | null;
  last_opened_at: string | null;
  last_run_at: string | null;
  run_count: number;
  git_branch: string | null;
  last_commit_at: string | null;
  has_uncommitted_changes: number | null;
  icon_path: string | null;
  config_fingerprint: string | null;
  last_opened_config_hash: string | null;
  github_url: string | null;
  created_at: string;
  updated_at: string;
}

function rowToProject(r: Row): Project {
  return {
    id: r.id,
    name: r.name,
    path: r.path,
    rootPath: r.root_path,
    projectHash: r.project_hash ?? null,
    type: r.type as Project['type'],
    framework: r.framework,
    language: r.language,
    configSource: (r.config_source as Project['configSource']) ?? 'detected',
    status: (r.status as Project['status']) ?? 'active',
    favorite: r.favorite === 1,
    hidden: r.hidden === 1,
    archived: r.archived === 1,
    tags: JSON.parse(r.tags || '[]') as string[],
    notes: r.notes || '',
    detectedPort: r.detected_port,
    detectedUrl: r.detected_url,
    githubUrl: r.github_url ?? null,
    sizeBytes: r.size_bytes,
    lastScannedAt: r.last_scanned_at,
    lastSeenAt: r.last_seen_at ?? null,
    lastOpenedAt: r.last_opened_at,
    lastRunAt: r.last_run_at,
    runCount: r.run_count,
    gitBranch: r.git_branch,
    lastCommitAt: r.last_commit_at,
    hasUncommittedChanges: r.has_uncommitted_changes === 1 ? true : r.has_uncommitted_changes === 0 ? false : null,
    iconPath: r.icon_path ?? null,
    changedSinceLastOpened:
      r.config_fingerprint != null &&
      r.last_opened_config_hash != null &&
      r.config_fingerprint !== r.last_opened_config_hash,
  };
}

export function getProject(id: string): Project | null {
  const database = getDb();
  const row = database.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
  return row ? rowToProject(row) : null;
}

/** Get project id for a given path (normalized). Returns null if no project at that path. */
export function getProjectIdByPath(dirPath: string): string | null {
  const database = getDb();
  const norm = path.normalize(dirPath).replace(/[/\\]+$/, '').toLowerCase();
  const rows = database.prepare('SELECT id, path FROM projects').all() as { id: string; path: string }[];
  const found = rows.find((r) => path.normalize(r.path).replace(/[/\\]+$/, '').toLowerCase() === norm);
  return found?.id ?? null;
}

export function getProjectByHash(projectHash: string): Project | null {
  const database = getDb();
  const row = database.prepare('SELECT * FROM projects WHERE project_hash = ?').get(projectHash) as Row | undefined;
  return row ? rowToProject(row) : null;
}

export interface ProjectInsert {
  name: string;
  path: string;
  rootPath: string;
  projectHash: string;
  type: Project['type'];
  framework: string | null;
  language: string | null;
  configSource: Project['configSource'];
  detectedPort: number | null;
  detectedUrl: string | null;
  sizeBytes: number | null;
  /** Content hash of key config files; if omitted, computed from path. */
  configFingerprint?: string;
  /** Set when project was cloned from this GitHub URL (for duplicate check). */
  githubUrl?: string | null;
}

function normalizePathForMatch(p: string): string {
  return path.normalize(p).replace(/[/\\]+$/, '');
}

/**
 * Upsert project: insert if new (by projectHash or path), else update metadata but preserve user fields.
 * Matching by path avoids duplicate entries when the project hash changes (e.g. after file edits).
 * Returns the project id and whether it was inserted.
 */
/**
 * Add a project, or refresh what detection found for one we already have.
 * An existing project keeps its name (the user may have renamed it) and, when
 * `githubUrl` is not given, its GitHub URL.
 */
export function upsertProject(
  data: ProjectInsert
): { id: string; inserted: boolean } {
  const database = getDb();
  const now = nowISO();
  const existingByHash = database.prepare('SELECT id, notes, tags, favorite, hidden, archived FROM projects WHERE project_hash = ?').get(data.projectHash) as
    | { id: string; notes: string; tags: string; favorite: number; hidden: number; archived: number }
    | undefined;

  const configFp = data.configFingerprint ?? contentHashProject(data.path);

  if (existingByHash) {
    database
      .prepare(
        `UPDATE projects SET
        path = ?, root_path = ?, project_hash = ?, type = ?, framework = ?, language = ?,
        config_source = ?, detected_port = ?, detected_url = ?, size_bytes = ?,
        config_fingerprint = ?, github_url = COALESCE(?, github_url),
        last_scanned_at = ?, last_seen_at = ?, status = 'active', updated_at = ?
        WHERE id = ?`
      )
      .run(
        data.path,
        data.rootPath,
        data.projectHash,
        data.type,
        data.framework,
        data.language,
        data.configSource,
        data.detectedPort,
        data.detectedUrl,
        data.sizeBytes,
        configFp,
        data.githubUrl ?? null,
        now,
        now,
        now,
        existingByHash.id
      );
    return { id: existingByHash.id, inserted: false };
  }

  const normalizedPath = normalizePathForMatch(data.path);
  const allRows = database.prepare('SELECT id, path, notes, tags, favorite, hidden, archived FROM projects').all() as {
    id: string;
    path: string;
    notes: string;
    tags: string;
    favorite: number;
    hidden: number;
    archived: number;
  }[];
  const normLower = normalizedPath.toLowerCase();
  const existingByPath = allRows.find((row) => normalizePathForMatch(row.path).toLowerCase() === normLower);

  if (existingByPath) {
    database
      .prepare(
        `UPDATE projects SET
        path = ?, root_path = ?, project_hash = ?, type = ?, framework = ?, language = ?,
        config_source = ?, detected_port = ?, detected_url = ?, size_bytes = ?,
        config_fingerprint = ?, github_url = COALESCE(?, github_url),
        last_scanned_at = ?, last_seen_at = ?, status = 'active', updated_at = ?
        WHERE id = ?`
      )
      .run(
        data.path,
        data.rootPath,
        data.projectHash,
        data.type,
        data.framework,
        data.language,
        data.configSource,
        data.detectedPort,
        data.detectedUrl,
        data.sizeBytes,
        configFp,
        data.githubUrl ?? null,
        now,
        now,
        now,
        existingByPath.id
      );
    return { id: existingByPath.id, inserted: false };
  }

  // No existing by hash or path — insert new project

  const id = projectId();
  database
    .prepare(
      `INSERT INTO projects (
      id, name, path, root_path, project_hash, type, framework, language,
      config_source, status, favorite, hidden, archived, tags, notes,
      detected_port, detected_url, size_bytes, config_fingerprint, github_url,
      last_scanned_at, last_seen_at, run_count, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0, 0, 0, '[]', '', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    )
    .run(
      id,
      data.name,
      data.path,
      data.rootPath,
      data.projectHash,
      data.type,
      data.framework,
      data.language,
      data.configSource,
      data.detectedPort,
      data.detectedUrl,
      data.sizeBytes,
      configFp,
      data.githubUrl ?? null,
      now,
      now,
      now,
      now
    );
  return { id, inserted: true };
}

/** Normalize GitHub URL for case-insensitive duplicate check (https://GitHub.com/User/Repo -> https://github.com/user/repo). */
export function normalizeGitHubUrl(url: string): string {
  const raw = url.trim();
  const ssh = raw.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  if (ssh) {
    return `https://github.com/${ssh[1].toLowerCase()}/${ssh[2].toLowerCase()}`;
  }
  try {
    const u = new URL(raw);
    if (u.hostname.toLowerCase() !== "github.com") return url;
    const pathname = u.pathname.replace(/\.git$/i, "").replace(/\/+$/, "").trim();
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length < 2) return url;
    const owner = parts[0].toLowerCase();
    const repo = parts[1].toLowerCase();
    return `https://github.com/${owner}/${repo}`;
  } catch {
    return url;
  }
}

/** Resolved GitHub source: URL stored at clone time and/or `git remote get-url origin`. */
export interface ProjectSourceUrlInfo {
  catalogUrl: string | null;
  gitRemoteUrl: string | null;
  /** Normalized https://github.com/owner/repo for display / open in browser. */
  displayUrl: string | null;
  /** True when `origin` points at a different repo than the catalog URL. */
  remoteDiffersFromCatalog: boolean;
}

function tryGetGitOriginRemote(projectPath: string): string | null {
  try {
    if (!fs.existsSync(path.join(projectPath, ".git"))) return null;
  } catch {
    return null;
  }
  try {
    const out = execFileSync(
      "git",
      ["-C", projectPath, "remote", "get-url", "origin"],
      {
        encoding: "utf8",
        timeout: 8000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    return out || null;
  } catch {
    return null;
  }
}

function githubHttpsFromRemote(remote: string): string | null {
  const parsed = parseGitHubUrl(remote.trim());
  if (parsed) return `https://github.com/${parsed.owner}/${parsed.repo}`;
  try {
    const n = normalizeGitHubUrl(remote);
    if (n.startsWith("https://github.com/")) return n;
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Prefer the catalog URL from runmyrepo (clone flow); fall back to git `origin` for folder scans.
 */
export function getProjectSourceUrlInfo(projectId: string): ProjectSourceUrlInfo {
  const project = getProject(projectId);
  if (!project?.path) {
    return {
      catalogUrl: null,
      gitRemoteUrl: null,
      displayUrl: null,
      remoteDiffersFromCatalog: false,
    };
  }
  const catalogUrl = project.githubUrl?.trim() || null;
  const gitRemoteUrl = tryGetGitOriginRemote(project.path);
  const fromRemote = gitRemoteUrl ? githubHttpsFromRemote(gitRemoteUrl) : null;
  const fromCatalog = catalogUrl ? normalizeGitHubUrl(catalogUrl) : null;

  const displayUrl = fromCatalog ?? fromRemote ?? null;
  let remoteDiffersFromCatalog = false;
  if (fromCatalog && fromRemote) {
    remoteDiffersFromCatalog = fromCatalog !== fromRemote;
  }

  return {
    catalogUrl,
    gitRemoteUrl,
    displayUrl,
    remoteDiffersFromCatalog,
  };
}

/** Get project by GitHub URL for clone duplicate check (case-insensitive). Returns id and path if found. */
export function getProjectByGitHubUrl(githubUrl: string): { id: string; path: string } | null {
  const normalized = normalizeGitHubUrl(githubUrl);
  const database = getDb();
  const rows = database.prepare('SELECT id, path, github_url FROM projects WHERE github_url IS NOT NULL').all() as {
    id: string;
    path: string;
    github_url: string | null;
  }[];
  const match = rows.find((r) => r.github_url && normalizeGitHubUrl(r.github_url) === normalized);
  return match ? { id: match.id, path: match.path } : null;
}

/**
 * Tables whose rows belong to a project. They must be emptied before the project
 * itself, or SQLite refuses the delete. Add new project tables here.
 */
const PROJECT_CHILD_TABLES = [
  'running_instances', // also points at launch_profiles, so it goes first
  'launch_profiles',
  'project_sessions',
  'project_setup_state',
  'agent_trust_prefs',
  'agent_setup_runs',
];

function deleteProject(id: string): void {
  const database = getDb();
  database.transaction(() => {
    for (const table of PROJECT_CHILD_TABLES) {
      database.prepare(`DELETE FROM ${table} WHERE project_id = ?`).run(id);
    }
    database.prepare('DELETE FROM projects WHERE id = ?').run(id);
  })();
}

export function deleteAllProjects(): void {
  const database = getDb();
  database.transaction(() => {
    for (const table of [...PROJECT_CHILD_TABLES, 'projects']) {
      database.prepare(`DELETE FROM ${table}`).run();
    }
  })();
}

/**
 * Remove duplicate projects that share the same normalized path (keeps one per path).
 * Fixes the case where hash changes created a second row and the old one was marked missing.
 */
export function removeDuplicateProjectsByPath(): void {
  const database = getDb();
  const rows = database.prepare('SELECT id, path, status FROM projects').all() as {
    id: string;
    path: string;
    status: string;
  }[];
  const byPath = new Map<string, { id: string; status: string }[]>();
  for (const row of rows) {
    const norm = path.normalize(row.path).replace(/[/\\]+$/, '').toLowerCase();
    const list = byPath.get(norm) ?? [];
    list.push({ id: row.id, status: row.status });
    byPath.set(norm, list);
  }
  for (const list of byPath.values()) {
    if (list.length <= 1) continue;
    const keep = list.find((p) => p.status === 'active') ?? list[0];
    for (const { id } of list) {
      if (id === keep.id) continue;
      deleteProject(id);
    }
  }
}

/**
 * Remove projects whose path is exactly one of the given paths (e.g. scan roots).
 * Used so we don't keep a project entry for "E:\" when E:\ is only a scan root.
 */
export function removeProjectsAtPaths(paths: string[]): void {
  if (paths.length === 0) return;
  const database = getDb();
  const normalized = new Set(paths.map((p) => path.normalize(p).replace(/[/\\]+$/, '')));
  const rows = database.prepare('SELECT id, path FROM projects').all() as { id: string; path: string }[];
  for (const { id, path: projectPath } of rows) {
    const norm = path.normalize(projectPath).replace(/[/\\]+$/, '');
    if (normalized.has(norm)) {
      deleteProject(id);
    }
  }
}

/**
 * When user removes a scan root: remove projects that were only under that root.
 * Projects whose path is under another remaining scan root are reassigned to that root (not deleted).
 */
export function removeProjectsByRootPath(rootPath: string, remainingRootPaths: string[] = []): void {
  const database = getDb();
  const normalized = path.normalize(rootPath).replace(/[/\\]+$/, '');
  const remaining = remainingRootPaths.map((r) => path.normalize(r).replace(/[/\\]+$/, ''));
  const rows = database.prepare('SELECT id, path FROM projects WHERE root_path = ?').all(normalized) as {
    id: string;
    path: string;
  }[];
  for (const { id, path: projectPath } of rows) {
    const projectNorm = path.normalize(projectPath);
    const underOther = remaining.find((r) => projectNorm === r || projectNorm.startsWith(r + path.sep));
    if (underOther != null) {
      database.prepare('UPDATE projects SET root_path = ?, updated_at = ? WHERE id = ?').run(underOther, nowISO(), id);
    } else {
      deleteProject(id);
    }
  }
}

/**
 * After a scan, update the projects it did not find. One is "missing" when its folder
 * is gone, or when it sits inside a root that was fully scanned (e.g. now excluded).
 * Projects kept outside the scanned roots, such as clones, stay active.
 */
export function updateStatusOfUnseenProjects(seenProjectIds: Set<string>, scannedRoots: string[]): void {
  const database = getDb();
  const all = database.prepare('SELECT id, path FROM projects').all() as { id: string; path: string }[];
  for (const { id, path: projectPath } of all) {
    if (seenProjectIds.has(id)) continue;
    const insideScannedRoot = scannedRoots.some((root) => {
      const relative = path.relative(root, projectPath);
      return !relative.startsWith('..') && !path.isAbsolute(relative);
    });
    const status = insideScannedRoot || !fs.existsSync(projectPath) ? 'missing' : 'active';
    database.prepare('UPDATE projects SET status = ?, updated_at = ? WHERE id = ?').run(status, nowISO(), id);
  }
}

/** Mark a single project as missing by id (e.g. when its folder was deleted). */
export function markProjectMissing(id: string): void {
  const database = getDb();
  database.prepare("UPDATE projects SET status = 'missing', updated_at = ? WHERE id = ?").run(nowISO(), id);
}

/**
 * Update favorite/hidden/archived/notes/tags/name for a project (user edits).
 */
export function updateProjectUserFields(
  id: string,
  updates: Partial<Pick<Project, 'favorite' | 'hidden' | 'archived' | 'notes' | 'tags' | 'name'>>
): void {
  const database = getDb();
  const project = getProject(id);
  if (!project) return;

  const favorite = updates.favorite ?? project.favorite;
  const hidden = updates.hidden ?? project.hidden;
  const archived = updates.archived ?? project.archived;
  const notes = updates.notes ?? project.notes;
  const tags = updates.tags ?? project.tags;
  const name =
    updates.name !== undefined
      ? (updates.name ?? '').trim() || project.name
      : project.name;

  database
    .prepare(
      'UPDATE projects SET name = ?, favorite = ?, hidden = ?, archived = ?, notes = ?, tags = ?, updated_at = ? WHERE id = ?'
    )
    .run(name, favorite ? 1 : 0, hidden ? 1 : 0, archived ? 1 : 0, notes, JSON.stringify(tags), nowISO(), id);
}

/**
 * Record that the user opened (viewed) this project — used for "Resume project".
 * Updates last_opened_config_hash so "changed since last opened" can be computed.
 */
export function recordProjectOpened(id: string): void {
  const database = getDb();
  const project = getProject(id);
  if (!project) return;
  const now = nowISO();
  try {
    const configHash = contentHashProject(project.path);
    database
      .prepare(
        'UPDATE projects SET last_opened_at = ?, last_opened_config_hash = ?, updated_at = ? WHERE id = ?'
      )
      .run(now, configHash, now, id);
  } catch {
    database.prepare('UPDATE projects SET last_opened_at = ?, updated_at = ? WHERE id = ?').run(now, now, id);
  }
}

export function listLaunchProfiles(projectId: string): LaunchProfile[] {
  const database = getDb();
  const rows = database
    .prepare('SELECT * FROM launch_profiles WHERE project_id = ? ORDER BY is_default DESC, name')
    .all(projectId) as LaunchProfileRow[];
  return rows.map(rowToLaunchProfile);
}

interface LaunchProfileRow {
  id: string;
  project_id: string;
  name: string;
  kind: string;
  command: string | null;
  args: string;
  exe_path: string | null;
  working_directory: string;
  env: string;
  expected_ports: string;
  expected_urls: string;
  is_default: number;
  source: string;
}

function rowToLaunchProfile(r: LaunchProfileRow): LaunchProfile {
  return {
    id: r.id,
    projectId: r.project_id,
    name: r.name,
    kind: r.kind as LaunchProfile['kind'],
    command: r.command,
    args: JSON.parse(r.args || '[]'),
    exePath: r.exe_path,
    workingDirectory: r.working_directory,
    env: JSON.parse(r.env || '{}'),
    expectedPorts: JSON.parse(r.expected_ports || '[]'),
    expectedUrls: JSON.parse(r.expected_urls || '[]'),
    isDefault: r.is_default === 1,
    source: r.source as LaunchProfile['source'],
  };
}

export interface LaunchProfileInsert {
  projectId: string;
  name: string;
  kind: LaunchProfile['kind'];
  command: string | null;
  args: string[];
  exePath: string | null;
  workingDirectory: string;
  env: Record<string, string>;
  expectedPorts: number[];
  expectedUrls: string[];
  isDefault: boolean;
  source: LaunchProfile['source'];
}

/**
 * Parse full command string (e.g. "npm run dev") into command + args for storage.
 */
function parseFullCommand(full: string | null): { command: string | null; args: string[] } {
  if (!full || !full.trim()) return { command: null, args: [] };
  const parts = full.trim().split(/\s+/);
  if (parts.length === 0) return { command: null, args: [] };
  return { command: parts[0]!, args: parts.slice(1) };
}

/**
 * Update a single launch profile's command (for inline edit without .devlauncher.json).
 * Accepts full command string (e.g. "npm run dev"); parses into command + args and updates both.
 */
export function updateLaunchProfileCommand(
  projectId: string,
  profileId: string,
  fullCommand: string | null
): LaunchProfile | null {
  const database = getDb();
  const profile = listLaunchProfiles(projectId).find((p) => p.id === profileId);
  if (!profile) return null;
  const { command, args } = parseFullCommand(fullCommand);
  const argsJson = JSON.stringify(args.length ? args : (profile.args?.length ? profile.args : ['run', 'dev']));
  const cmd = command ?? profile.command ?? 'npm';
  database
    .prepare(
      'UPDATE launch_profiles SET command = ?, args = ?, source = ?, updated_at = ? WHERE id = ? AND project_id = ?'
    )
    .run(cmd, argsJson, 'manual', nowISO(), profileId, projectId);
  return listLaunchProfiles(projectId).find((p) => p.id === profileId) ?? null;
}

/**
 * Replace all launch profiles for a project with the given list.
 */
/** Replace all of a project's launch profiles. */
export function saveLaunchProfiles(projectId: string, profiles: LaunchProfileInsert[]): void {
  getDb().prepare('DELETE FROM launch_profiles WHERE project_id = ?').run(projectId);
  insertLaunchProfiles(projectId, profiles);
}

/** Replace the detected launch profiles, keeping the ones the user edited (source 'manual'). */
export function saveDetectedLaunchProfiles(projectId: string, detected: LaunchProfileInsert[]): void {
  const edited = listLaunchProfiles(projectId).filter((p) => p.source === 'manual');
  getDb()
    .prepare("DELETE FROM launch_profiles WHERE project_id = ? AND source != 'manual'")
    .run(projectId);
  insertLaunchProfiles(projectId, withoutEditedProfiles(detected, edited));
}

function insertLaunchProfiles(projectId: string, profiles: LaunchProfileInsert[]): void {
  const database = getDb();
  const now = nowISO();
  const stmt = database.prepare(
    `INSERT INTO launch_profiles (
      id, project_id, name, kind, command, args, exe_path, working_directory, env,
      expected_ports, expected_urls, is_default, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const p of profiles) {
    stmt.run(
      launchProfileId(),
      projectId,
      p.name,
      p.kind,
      p.command,
      JSON.stringify(p.args),
      p.exePath,
      p.workingDirectory,
      JSON.stringify(p.env),
      JSON.stringify(p.expectedPorts),
      JSON.stringify(p.expectedUrls),
      p.isDefault ? 1 : 0,
      p.source,
      now,
      now
    );
  }
}
