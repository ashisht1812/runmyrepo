import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { getDbPath } from './paths.js';
import { logger } from './logger.js';

let db: Database.Database | null = null;

function ensureDirFor(filePath: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Get the singleton SQLite database. Creates and migrates on first use.
 * Throws if creation or migration fails (callers should handle).
 */
export function getDb(): Database.Database {
  if (db) return db;
  const dbPath = getDbPath();
  try {
    ensureDirFor(dbPath);
    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    migrate(db);
    logger.info('SQLite initialized at', dbPath);
    return db;
  } catch (err) {
    logger.error('Database initialization failed', dbPath, err);
    db = null;
    throw err;
  }
}

function migrate(database: Database.Database): void {
  database.exec(`
    -- Projects (inventory)
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      root_path TEXT NOT NULL,
      type TEXT NOT NULL,
      framework TEXT,
      language TEXT,
      favorite INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      tags TEXT NOT NULL DEFAULT '[]',
      notes TEXT NOT NULL DEFAULT '',
      detected_port INTEGER,
      detected_url TEXT,
      config_source TEXT NOT NULL DEFAULT 'detected',
      size_bytes INTEGER,
      last_scanned_at TEXT,
      last_opened_at TEXT,
      last_run_at TEXT,
      run_count INTEGER NOT NULL DEFAULT 0,
      git_branch TEXT,
      last_commit_at TEXT,
      has_uncommitted_changes INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_projects_path ON projects(path);
    CREATE INDEX IF NOT EXISTS idx_projects_root_path ON projects(root_path);
    CREATE INDEX IF NOT EXISTS idx_projects_type ON projects(type);
    CREATE INDEX IF NOT EXISTS idx_projects_favorite ON projects(favorite);
    CREATE INDEX IF NOT EXISTS idx_projects_hidden ON projects(hidden);
    CREATE INDEX IF NOT EXISTS idx_projects_archived ON projects(archived);
    CREATE INDEX IF NOT EXISTS idx_projects_last_opened ON projects(last_opened_at);

    -- Launch profiles
    CREATE TABLE IF NOT EXISTS launch_profiles (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      command TEXT,
      args TEXT NOT NULL DEFAULT '[]',
      exe_path TEXT,
      working_directory TEXT NOT NULL,
      env TEXT NOT NULL DEFAULT '{}',
      expected_ports TEXT NOT NULL DEFAULT '[]',
      expected_urls TEXT NOT NULL DEFAULT '[]',
      is_default INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );
    CREATE INDEX IF NOT EXISTS idx_launch_profiles_project ON launch_profiles(project_id);

    -- Scan roots (also in settings; denormalized for quick load)
    CREATE TABLE IF NOT EXISTS scan_roots (
      path TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      max_depth INTEGER NOT NULL DEFAULT 3,
      added_at TEXT NOT NULL
    );

    -- Running instances (ephemeral; log path and exit stored for history)
    CREATE TABLE IF NOT EXISTS running_instances (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      launch_profile_id TEXT NOT NULL,
      pid INTEGER NOT NULL,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      exited_at TEXT,
      exit_code INTEGER,
      detected_ports TEXT NOT NULL DEFAULT '[]',
      ready_urls TEXT NOT NULL DEFAULT '[]',
      log_file_path TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id),
      FOREIGN KEY (launch_profile_id) REFERENCES launch_profiles(id)
    );
    CREATE INDEX IF NOT EXISTS idx_running_instances_project ON running_instances(project_id);

    -- Project sessions (one row per project, updated on run/stop/error)
    CREATE TABLE IF NOT EXISTS project_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL UNIQUE,
      last_started_at TEXT,
      last_stopped_at TEXT,
      last_status TEXT NOT NULL DEFAULT 'stopped',
      last_port INTEGER,
      last_command TEXT NOT NULL DEFAULT '',
      last_launch_profile_id TEXT,
      last_error TEXT,
      last_opened_at TEXT,
      last_port_conflict_resolution TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );
    CREATE INDEX IF NOT EXISTS idx_project_sessions_project ON project_sessions(project_id);
  `);
  migrateV2Projects(database);
  migrateV2ProjectSessions(database);
  migrateV6ProjectSessionsLastProfile(database);
  migrateV3SetupState(database);
  migrateV4GitHubUrl(database);
  migrateV5Cache(database);
  migrateV7AgentTrust(database);
}

function migrateV7AgentTrust(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS agent_trust_prefs (
      project_id TEXT PRIMARY KEY,
      trusted INTEGER NOT NULL DEFAULT 0,
      decided_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );
    CREATE TABLE IF NOT EXISTS agent_setup_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      applied_ids TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );
    CREATE INDEX IF NOT EXISTS idx_agent_runs_project ON agent_setup_runs(project_id);
  `);
}

function migrateV5Cache(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS cache_entries (
      cache_key TEXT PRIMARY KEY,
      cache_type TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      value TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_cache_type ON cache_entries(cache_type);
  `);
}

function migrateV2Projects(database: Database.Database): void {
  const columns = (database.pragma('table_info(projects)') as { name: string }[]).map(
    (c) => c.name
  );
  const add = (name: string, def: string): void => {
    if (columns.includes(name)) return;
    database.exec(`ALTER TABLE projects ADD COLUMN ${name} ${def}`);
  };
  add('project_hash', 'TEXT');
  add('status', 'TEXT NOT NULL DEFAULT \'active\'');
  add('last_seen_at', 'TEXT');
  add('icon_path', 'TEXT');
  add('config_fingerprint', 'TEXT');
  add('last_opened_config_hash', 'TEXT');
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_projects_project_hash ON projects(project_hash);
    CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);
  `);
}

function migrateV2ProjectSessions(database: Database.Database): void {
  const cols = (database.pragma('table_info(project_sessions)') as { name: string }[]).map((c) => c.name);
  if (cols.includes('last_port_conflict_resolution')) return;
  database.exec('ALTER TABLE project_sessions ADD COLUMN last_port_conflict_resolution TEXT');
}

function migrateV6ProjectSessionsLastProfile(database: Database.Database): void {
  const cols = (database.pragma('table_info(project_sessions)') as { name: string }[]).map((c) => c.name);
  if (cols.includes('last_launch_profile_id')) return;
  database.exec('ALTER TABLE project_sessions ADD COLUMN last_launch_profile_id TEXT');
}

function migrateV3SetupState(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS project_setup_state (
      project_id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'needs_setup',
      completed_step_ids TEXT NOT NULL DEFAULT '[]',
      last_analyzed_at TEXT,
      setup_complete_dismissed_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );
    CREATE INDEX IF NOT EXISTS idx_setup_state_status ON project_setup_state(status);
  `);
  const cols = (database.pragma('table_info(project_setup_state)') as { name: string }[]).map((c) => c.name);
  if (!cols.includes('has_failing_steps')) {
    database.exec('ALTER TABLE project_setup_state ADD COLUMN has_failing_steps INTEGER NOT NULL DEFAULT 0');
    database.exec('CREATE INDEX IF NOT EXISTS idx_setup_state_has_failing ON project_setup_state(has_failing_steps)');
  }
}

function migrateV4GitHubUrl(database: Database.Database): void {
  const cols = (database.pragma('table_info(projects)') as { name: string }[]).map((c) => c.name);
  if (!cols.includes('github_url')) {
    database.exec('ALTER TABLE projects ADD COLUMN github_url TEXT DEFAULT NULL');
    database.exec('CREATE INDEX IF NOT EXISTS idx_projects_github_url ON projects(github_url)');
  }
}

/**
 * Close the database (e.g. on app quit).
 */
export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
    logger.info('SQLite closed');
  }
}
