import type { GitHubRepoRef } from '../models/clone.js';

const VALID_SEGMENT = /^[a-zA-Z0-9._-]+$/;

function stripTrailingSlash(s: string): string {
  return s.replace(/\/+$/, '');
}

function validateOwnerRepo(owner: string, repo: string): boolean {
  const o = stripTrailingSlash(owner).replace(/^\/+/, '');
  const r = stripTrailingSlash(repo).replace(/\/+$/, '');
  return o.length > 0 && r.length > 0 && VALID_SEGMENT.test(o) && VALID_SEGMENT.test(r);
}

/**
 * Parse a GitHub URL into owner, repo, optional branch and subdirectory.
 * Returns null if the input is not a valid GitHub URL.
 */
export function parseGitHubUrl(input: string): GitHubRepoRef | null {
  const raw = input.trim();
  if (!raw) return null;
  // GitHub share links often include query/hash (e.g. ?tab=readme-ov-file).
  // Strip suffixes for matching while keeping the original URL in the result.
  const rawNoSuffix = raw.replace(/[?#].*$/, '');

  let owner = '';
  let repo = '';
  let branch: string | null = null;
  let subdirectory: string | null = null;
  const url = raw;

  // https://github.com/{owner}/{repo}/tree/{branch}/{path...}
  const treeWithPath = rawNoSuffix.match(
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/tree\/([^/]+)\/(.+)$/i
  );
  if (treeWithPath) {
    owner = treeWithPath[1]!;
    repo = treeWithPath[2]!;
    branch = treeWithPath[3]!;
    subdirectory = treeWithPath[4]!;
    if (!validateOwnerRepo(owner, repo)) return null;
    const cloneUrl = `https://github.com/${owner}/${repo}.git`;
    return {
      owner,
      repo,
      branch,
      subdirectory,
      url,
      cloneUrl,
      cloneTransport: 'https',
    };
  }

  // https://github.com/{owner}/{repo}/tree/{branch}
  const treeOnly = rawNoSuffix.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/tree\/([^/]+)\/?$/i);
  if (treeOnly) {
    owner = treeOnly[1]!;
    repo = treeOnly[2]!;
    branch = treeOnly[3]!;
    subdirectory = null;
    if (!validateOwnerRepo(owner, repo)) return null;
    const cloneUrl = `https://github.com/${owner}/${repo}.git`;
    return {
      owner,
      repo,
      branch,
      subdirectory,
      url,
      cloneUrl,
      cloneTransport: 'https',
    };
  }

  // github.com/{owner}/{repo}.git (optional scheme)
  const withDotGit = rawNoSuffix.match(
    /^(?:https?:\/\/)?github\.com\/([^/]+)\/([^/]+?)\.git\/?$/i
  );
  if (withDotGit) {
    owner = withDotGit[1]!;
    repo = withDotGit[2]!;
    if (!validateOwnerRepo(owner, repo)) return null;
    const cloneUrl = `https://github.com/${owner}/${repo}.git`;
    return {
      owner,
      repo,
      branch: null,
      subdirectory: null,
      url,
      cloneUrl,
      cloneTransport: 'https',
    };
  }

  // github.com/{owner}/{repo} (optional scheme)
  const standard = rawNoSuffix.match(
    /^(?:https?:\/\/)?github\.com\/([^/]+)\/([^/]+)\/?$/i
  );
  if (standard) {
    owner = standard[1]!;
    repo = standard[2]!;
    if (!validateOwnerRepo(owner, repo)) return null;
    const cloneUrl = `https://github.com/${owner}/${repo}.git`;
    return {
      owner,
      repo,
      branch: null,
      subdirectory: null,
      url,
      cloneUrl,
      cloneTransport: 'https',
    };
  }

  // git@github.com:{owner}/{repo}.git
  const ssh = raw.match(/^git@github\.com:([^/]+)\/([^/]+?)\.git\/?$/i);
  if (ssh) {
    owner = ssh[1]!;
    repo = ssh[2]!;
    if (!validateOwnerRepo(owner, repo)) return null;
    const cloneUrl = `git@github.com:${owner}/${repo}.git`;
    return {
      owner,
      repo,
      branch: null,
      subdirectory: null,
      url,
      cloneUrl,
      cloneTransport: 'ssh',
    };
  }

  // owner/repo shorthand (e.g. calcom/cal.com)
  const shorthand = rawNoSuffix.match(/^([^/]+)\/([^/]+)$/);
  if (
    shorthand &&
    !/^https?:\/\//i.test(rawNoSuffix) &&
    !rawNoSuffix.startsWith('git@')
  ) {
    owner = shorthand[1]!;
    repo = shorthand[2]!;
    if (!validateOwnerRepo(owner, repo)) return null;
    const normalizedUrl = `https://github.com/${owner}/${repo}`;
    return {
      owner,
      repo,
      branch: null,
      subdirectory: null,
      url: normalizedUrl,
      cloneUrl: `https://github.com/${owner}/${repo}.git`,
      cloneTransport: 'https',
    };
  }

  return null;
}

/**
 * Returns true if the input is a valid GitHub URL (parseGitHubUrl returns non-null).
 * Used by the command palette to detect URL mode.
 */
export function isGitHubUrl(input: string): boolean {
  return parseGitHubUrl(input) !== null;
}
