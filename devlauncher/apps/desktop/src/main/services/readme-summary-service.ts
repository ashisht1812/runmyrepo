import fs from 'node:fs';
import path from 'node:path';
import { getCached, setCache } from './cache-service.js';

export interface ProjectSummary {
  title: string | null;
  description: string | null;
}

const README_NAMES = ['README.md', 'Readme.md', 'readme.md'];
const CACHE = new Map<string, ProjectSummary>();

/** Strip markdown formatting for plain text (links, bold, code). */
function stripMarkdown(s: string): string {
  return s
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#+\s*/, '')
    .trim();
}

/** True if line looks like badge, URL-only, or metadata (skip for description). */
function isNoiseLine(plain: string): boolean {
  const t = plain.trim();
  if (!t) return true;
  if (/^https?:\/\//i.test(t) && t.length < 120) return true;
  if (/^!\[.*\]\(.*\)$/.test(plain)) return true;
  if (/^\[.*\]\(https?:\/\/.*\)\s*$/.test(plain)) return true;
  if (t.length < 10 && /^(url|link|see|deploy)/i.test(t)) return true;
  return false;
}

/** Parse README: first # as title, first paragraph (max 2 lines) as description; skip URLs/badges. */
function parseReadme(content: string): ProjectSummary {
  const lines = content.split(/\r?\n/);
  let title: string | null = null;
  const descriptionLines: string[] = [];
  let afterTitle = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!title && /^#\s+/.test(trimmed)) {
      title = stripMarkdown(trimmed).trim();
      afterTitle = true;
      continue;
    }

    if (afterTitle && trimmed === '') {
      if (descriptionLines.length > 0) break;
      continue;
    }

    if (afterTitle && trimmed && !trimmed.startsWith('#')) {
      const plain = stripMarkdown(trimmed);
      if (plain && descriptionLines.length < 2 && !isNoiseLine(plain)) {
        descriptionLines.push(plain);
      }
      if (descriptionLines.length >= 2) break;
    }
  }

  let description: string | null =
    descriptionLines.length > 0
      ? descriptionLines.join(' ').slice(0, 200)
      : null;
  if (description && /^https?:\/\/\S+$/.test(description.trim())) description = null;

  return {
    title: title || null,
    description: description || null,
  };
}

/**
 * Get a short project summary from README (first heading + first paragraph, max 2 lines).
 * Result is cached in memory and in SQLite by README mtime.
 */
export function getProjectSummary(projectPath: string): ProjectSummary {
  const normalized = path.normalize(projectPath);
  const memCached = CACHE.get(normalized);
  if (memCached !== undefined) return memCached;

  let readmeMtime = '0';
  for (const name of README_NAMES) {
    try {
      const filePath = path.join(normalized, name);
      if (fs.existsSync(filePath)) {
        const stat = fs.statSync(filePath);
        readmeMtime = String(stat.mtimeMs);
        break;
      }
    } catch {
      // ignore
    }
  }

  const cacheKey = `summary:${normalized}`;
  const persistCached = getCached<ProjectSummary>(cacheKey, readmeMtime);
  if (persistCached) {
    CACHE.set(normalized, persistCached);
    return persistCached;
  }

  const README_MAX_BYTES = 100 * 1024;
  let content: string | null = null;
  for (const name of README_NAMES) {
    const filePath = path.join(normalized, name);
    try {
      if (fs.existsSync(filePath)) {
        const stat = fs.statSync(filePath);
        if (stat.size > README_MAX_BYTES) break;
        content = fs.readFileSync(filePath, 'utf-8');
        break;
      }
    } catch {
      // ignore
    }
  }

  let result: ProjectSummary = content ? parseReadme(content) : { title: null, description: null };

  try {
    const pkgPath = path.join(normalized, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { description?: string };
      const desc = typeof pkg.description === 'string' ? pkg.description.trim() : '';
      if (desc.length >= 10 && !/^https?:\/\//i.test(desc)) {
        result = { ...result, description: desc.slice(0, 200) };
      }
    }
  } catch {
    // ignore
  }

  setCache(cacheKey, 'summary', readmeMtime, result);
  CACHE.set(normalized, result);
  return result;
}
