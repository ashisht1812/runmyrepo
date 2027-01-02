/**
 * GitHub REST API client (unauthenticated). Used for repo metadata, directory listing, and file content.
 */

import type { ClonePreflight, GitHubRepoMeta } from '@devlauncher/shared';

const USER_AGENT = 'runmyrepo';
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface CacheEntry {
  data: GitHubRepoMeta;
  timestamp: number;
}

const repoMetaCache = new Map<string, CacheEntry>();

function cacheKey(owner: string, repo: string): string {
  return `${owner}/${repo}`;
}

function getCached(owner: string, repo: string): GitHubRepoMeta | null {
  const key = cacheKey(owner, repo);
  const entry = repoMetaCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
    repoMetaCache.delete(key);
    return null;
  }
  return entry.data;
}

function setCached(owner: string, repo: string, data: GitHubRepoMeta): void {
  repoMetaCache.set(cacheKey(owner, repo), { data, timestamp: Date.now() });
}

export class GitHubApiError extends Error {
  constructor(
    message: string,
    public code: 'REPO_NOT_FOUND' | 'RATE_LIMITED' | 'AUTH_REQUIRED' | 'NETWORK_ERROR' | 'FILE_TOO_LARGE',
    public retryAfter?: number
  ) {
    super(message);
    this.name = 'GitHubApiError';
  }
}

export function clonePreviewFailure(error: unknown, transport: 'https' | 'ssh'):
  Pick<ClonePreflight, 'githubReachable' | 'authLikelyRequired' | 'canProceed' | 'error'> {
  const code = error instanceof GitHubApiError ? error.code : undefined;
  if (code === 'REPO_NOT_FOUND' || code === 'AUTH_REQUIRED') {
    return {
      githubReachable: true,
      authLikelyRequired: true,
      canProceed: transport === 'ssh',
      error: transport === 'ssh'
        ? 'GitHub could not verify this repository. Git can still try your local SSH key.'
        : 'Repository not found or private. Check the URL and your GitHub credentials.',
    };
  }
  return {
    githubReachable: code === 'RATE_LIMITED',
    authLikelyRequired: transport === 'ssh',
    canProceed: true,
    error: 'GitHub preview is unavailable. Git will try to clone the repository directly.',
  };
}

function authHeaders(): Record<string, string> {
  const t = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  return t ? { Authorization: `Bearer ${t}` } : {};
}

function encodePathSegments(filePath: string): string {
  return filePath.split('/').map(encodeURIComponent).join('/');
}

async function ghFetch(url: string): Promise<Response> {
  return fetch(url, {
    method: 'GET',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/vnd.github.v3+json',
      ...authHeaders(),
    },
  });
}

export async function fetchRepoTree(
  owner: string,
  repo: string,
  branch: string,
): Promise<Array<{ path: string; type: "blob" | "tree"; size?: number }>> {
  const url = `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
  const res = await ghFetch(url);
  if (res.status === 404) return [];
  if (!res.ok) {
    if (res.status === 403 && res.headers.get("X-RateLimit-Remaining") === "0") {
      const reset = res.headers.get("X-RateLimit-Reset");
      const retryAfter = reset
        ? Math.max(0, parseInt(reset, 10) - Math.floor(Date.now() / 1000))
        : 3600;
      throw new GitHubApiError("Rate limited", "RATE_LIMITED", retryAfter);
    }
    throw new GitHubApiError(res.statusText || "Request failed", "NETWORK_ERROR");
  }
  const obj = (await res.json()) as {
    tree?: Array<{ path: string; type: "blob" | "tree"; size?: number }>;
  };
  return Array.isArray(obj.tree) ? obj.tree : [];
}

/**
 * Fetch repo metadata, languages, and Dockerfile presence in parallel. Cached 5 minutes.
 */
export async function fetchRepoMeta(owner: string, repo: string): Promise<GitHubRepoMeta> {
  const cached = getCached(owner, repo);
  if (cached) return cached;

  const repoUrl = `https://api.github.com/repos/${owner}/${repo}`;
  const langUrl = `https://api.github.com/repos/${owner}/${repo}/languages`;
  const dockerUrl = `https://api.github.com/repos/${owner}/${repo}/contents/Dockerfile`;

  const [repoRes, langRes, dockerRes] = await Promise.all([
    ghFetch(repoUrl),
    ghFetch(langUrl),
    ghFetch(dockerUrl),
  ]);

  if (!repoRes.ok) {
    if (repoRes.status === 404) throw new GitHubApiError('Repository not found', 'REPO_NOT_FOUND');
    if (repoRes.status === 403) {
      const remaining = repoRes.headers.get('X-RateLimit-Remaining');
      if (remaining === '0') {
        const reset = repoRes.headers.get('X-RateLimit-Reset');
        const retryAfter = reset ? Math.max(0, parseInt(reset, 10) - Math.floor(Date.now() / 1000)) : 3600;
        throw new GitHubApiError('Rate limited by GitHub', 'RATE_LIMITED', retryAfter);
      }
    }
    if (repoRes.status === 401) throw new GitHubApiError('Authentication required', 'AUTH_REQUIRED');
    throw new GitHubApiError(repoRes.statusText || 'Request failed', 'NETWORK_ERROR');
  }

  const repoJson = (await repoRes.json()) as {
    full_name: string;
    description: string | null;
    stargazers_count: number;
    forks_count: number;
    language: string | null;
    license: { spdx_id: string } | null;
    default_branch: string;
    size: number;
    updated_at: string;
    private: boolean;
    topics?: string[];
  };

  let languages: string[] = [];
  if (langRes.ok) {
    const langObj = (await langRes.json()) as Record<string, number>;
    languages = Object.entries(langObj)
      .sort(([, a], [, b]) => b - a)
      .map(([name]) => name);
  }

  const hasDockerfile = dockerRes.status === 200;

  const meta: GitHubRepoMeta = {
    owner,
    repo,
    fullName: repoJson.full_name,
    description: repoJson.description,
    stars: repoJson.stargazers_count,
    forks: repoJson.forks_count,
    primaryLanguage: repoJson.language,
    languages,
    license: repoJson.license?.spdx_id ?? null,
    defaultBranch: repoJson.default_branch,
    sizeKB: repoJson.size,
    updatedAt: repoJson.updated_at,
    isPrivate: repoJson.private,
    topics: repoJson.topics ?? [],
    hasDockerfile,
  };

  setCached(owner, repo, meta);
  return meta;
}

/**
 * List filenames in a directory. Not cached.
 */
export async function fetchDirectoryListing(
  owner: string,
  repo: string,
  path: string = '',
  branch?: string
): Promise<string[]> {
  const pathPart = path ? `/${encodePathSegments(path)}` : '';
  const ref = branch ? `?ref=${encodeURIComponent(branch)}` : '';
  const url = `https://api.github.com/repos/${owner}/${repo}/contents${pathPart}${ref}`;
  const res = await ghFetch(url);
  if (res.status === 404) return [];
  if (!res.ok) {
    if (res.status === 403 && res.headers.get('X-RateLimit-Remaining') === '0') {
      const reset = res.headers.get('X-RateLimit-Reset');
      const retryAfter = reset ? Math.max(0, parseInt(reset, 10) - Math.floor(Date.now() / 1000)) : 3600;
      throw new GitHubApiError('Rate limited', 'RATE_LIMITED', retryAfter);
    }
    throw new GitHubApiError(res.statusText || 'Request failed', 'NETWORK_ERROR');
  }
  const arr = (await res.json()) as { name: string }[];
  return Array.isArray(arr) ? arr.map((e) => e.name) : [];
}

const MAX_FILE_SIZE = 1024 * 1024; // 1MB

/**
 * Fetch file content (decoded from base64). Returns content or throws. Not cached.
 * Throws FILE_TOO_LARGE if file size > 1MB.
 */
export async function fetchFileContent(
  owner: string,
  repo: string,
  filePath: string,
  branch?: string
): Promise<string | null> {
  const pathPart = encodePathSegments(filePath);
  const ref = branch ? `?ref=${encodeURIComponent(branch)}` : '';
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${pathPart}${ref}`;
  const res = await ghFetch(url);
  if (res.status === 404) return null;
  if (!res.ok) {
    if (res.status === 403 && res.headers.get('X-RateLimit-Remaining') === '0') {
      const reset = res.headers.get('X-RateLimit-Reset');
      const retryAfter = reset ? Math.max(0, parseInt(reset, 10) - Math.floor(Date.now() / 1000)) : 3600;
      throw new GitHubApiError('Rate limited', 'RATE_LIMITED', retryAfter);
    }
    throw new GitHubApiError(res.statusText || 'Request failed', 'NETWORK_ERROR');
  }
  const obj = (await res.json()) as { content?: string; encoding?: string; size?: number };
  if (obj.size != null && obj.size > MAX_FILE_SIZE) {
    throw new GitHubApiError('File too large', 'FILE_TOO_LARGE');
  }
  if (obj.encoding === 'base64' && obj.content) {
    return Buffer.from(obj.content, 'base64').toString('utf-8');
  }
  return null;
}
