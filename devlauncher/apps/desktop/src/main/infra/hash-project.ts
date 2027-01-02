import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const KEY_FILES = ['package.json', 'pyproject.toml'];

/**
 * Compute a stable hash for a project folder to avoid duplicate entries.
 * Uses rootPath (normalized) and presence/mtime of key files: package.json, pyproject.toml, *.csproj.
 */
export function hashProject(folderPath: string): string {
  const normalized = path.normalize(folderPath);
  const parts: string[] = [normalized.toLowerCase()];

  for (const file of KEY_FILES) {
    const full = path.join(normalized, file);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        parts.push(file, String(stat.mtimeMs));
      }
    } catch {
      // file missing
    }
  }

  try {
    const entries = fs.readdirSync(normalized);
    const csproj = entries.find((e) => e.endsWith('.csproj'));
    if (csproj) {
      const full = path.join(normalized, csproj);
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        parts.push(csproj, String(stat.mtimeMs));
      }
    }
  } catch {
    // ignore
  }

  const input = parts.join('|');
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

// These tools can install outside the project, leaving no local output to verify.
const INSTALL_FILES: Record<string, string[]> = {
  dep_ruby: ['Gemfile', 'Gemfile.lock'],
  dep_go: ['go.mod', 'go.sum'],
  dep_rust: ['Cargo.toml', 'Cargo.lock'],
};

export function installsOutsideProject(id: string): boolean {
  return Object.hasOwn(INSTALL_FILES, id);
}

// Fingerprint after install because the tool may have created a lockfile.
export function completedStepKey(folder: string, id: string): string {
  if (!installsOutsideProject(id)) return id;
  const files = INSTALL_FILES[id];
  try {
    if (!fs.statSync(path.join(folder, files[0])).isFile()) return id;
    return `${id}:${configFingerprint(folder, files)}`;
  } catch {
    return id; // No readable root manifest: don't reuse this step.
  }
}

const CONFIG_FILES = [
  ...Object.values(INSTALL_FILES).flat(),
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'yarn.lock',
  'package-lock.json',
  'pyproject.toml',
  'requirements.txt',
  'Pipfile',
];

/**
 * Fast mtime+size fingerprint of key config files (no file content read).
 * Used for cache invalidation; stat is ~100x faster than readFileSync.
 */
export function contentHashProject(folderPath: string): string {
  return configFingerprint(folderPath, CONFIG_FILES, true);
}

function configFingerprint(folderPath: string, files: string[], includeCsproj = false): string {
  const normalized = path.normalize(folderPath);
  const parts: string[] = [normalized.toLowerCase()];

  for (const file of files) {
    const full = path.join(normalized, file);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        parts.push(file, String(stat.mtimeMs), String(stat.size));
      }
    } catch {
      parts.push(file, 'missing');
    }
  }

  if (includeCsproj) {
    try {
      const csproj = fs.readdirSync(normalized).find((e) => e.endsWith('.csproj'));
      if (csproj) {
        const stat = fs.statSync(path.join(normalized, csproj));
        parts.push(csproj, String(stat.mtimeMs), String(stat.size));
      }
    } catch {
      // ignore
    }
  }

  const input = parts.join('|');
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}
