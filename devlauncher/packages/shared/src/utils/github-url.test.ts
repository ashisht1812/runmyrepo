import { describe, it, expect } from 'vitest';
import { parseGitHubUrl, isGitHubUrl } from './github-url.js';

describe('parseGitHubUrl', () => {
  it('parses https://github.com/open-webui/open-webui', () => {
    const r = parseGitHubUrl('https://github.com/open-webui/open-webui');
    expect(r).not.toBeNull();
    expect(r!.owner).toBe('open-webui');
    expect(r!.repo).toBe('open-webui');
    expect(r!.branch).toBeNull();
    expect(r!.subdirectory).toBeNull();
    expect(r!.cloneUrl).toBe('https://github.com/open-webui/open-webui.git');
    expect(r!.cloneTransport).toBe('https');
  });

  it('parses tree with branch and subdirectory', () => {
    const r = parseGitHubUrl(
      'https://github.com/vercel/next.js/tree/canary/examples/with-tailwindcss'
    );
    expect(r).not.toBeNull();
    expect(r!.owner).toBe('vercel');
    expect(r!.repo).toBe('next.js');
    expect(r!.branch).toBe('canary');
    expect(r!.subdirectory).toBe('examples/with-tailwindcss');
    expect(r!.cloneUrl).toBe('https://github.com/vercel/next.js.git');
    expect(r!.cloneTransport).toBe('https');
  });

  it('parses https://github.com/user/repo.git', () => {
    const r = parseGitHubUrl('https://github.com/user/repo.git');
    expect(r).not.toBeNull();
    expect(r!.owner).toBe('user');
    expect(r!.repo).toBe('repo');
    expect(r!.branch).toBeNull();
    expect(r!.subdirectory).toBeNull();
    expect(r!.cloneUrl).toBe('https://github.com/user/repo.git');
    expect(r!.cloneTransport).toBe('https');
  });

  it('parses git@github.com:user/repo.git', () => {
    const r = parseGitHubUrl('git@github.com:user/repo.git');
    expect(r).not.toBeNull();
    expect(r!.owner).toBe('user');
    expect(r!.repo).toBe('repo');
    expect(r!.branch).toBeNull();
    expect(r!.subdirectory).toBeNull();
    expect(r!.cloneUrl).toBe('git@github.com:user/repo.git');
    expect(r!.cloneTransport).toBe('ssh');
  });

  it('parses https://github.com/user/repo/ (trailing slash)', () => {
    const r = parseGitHubUrl('https://github.com/user/repo/');
    expect(r).not.toBeNull();
    expect(r!.owner).toBe('user');
    expect(r!.repo).toBe('repo');
    expect(r!.cloneUrl).toBe('https://github.com/user/repo.git');
    expect(r!.cloneTransport).toBe('https');
  });

  it('parses github.com/owner/repo without scheme', () => {
    const r = parseGitHubUrl('github.com/OpenCut-app/OpenCut');
    expect(r).not.toBeNull();
    expect(r!.owner).toBe('OpenCut-app');
    expect(r!.repo).toBe('OpenCut');
    expect(r!.cloneUrl).toBe('https://github.com/OpenCut-app/OpenCut.git');
    expect(r!.cloneTransport).toBe('https');
  });

  it('parses github.com/owner/repo.git without scheme', () => {
    const r = parseGitHubUrl('github.com/user/repo.git');
    expect(r).not.toBeNull();
    expect(r!.owner).toBe('user');
    expect(r!.repo).toBe('repo');
    expect(r!.cloneUrl).toBe('https://github.com/user/repo.git');
    expect(r!.cloneTransport).toBe('https');
  });

  it('parses repo URL with query string (GitHub tab links)', () => {
    const r = parseGitHubUrl('https://github.com/Super-Maker-AI/awesome-nano-banana?tab=readme-ov-file');
    expect(r).not.toBeNull();
    expect(r!.owner).toBe('Super-Maker-AI');
    expect(r!.repo).toBe('awesome-nano-banana');
    expect(r!.cloneUrl).toBe('https://github.com/Super-Maker-AI/awesome-nano-banana.git');
    expect(r!.cloneTransport).toBe('https');
  });

  it('parses repo URL with hash fragment', () => {
    const r = parseGitHubUrl('https://github.com/user/repo#readme');
    expect(r).not.toBeNull();
    expect(r!.owner).toBe('user');
    expect(r!.repo).toBe('repo');
    expect(r!.cloneUrl).toBe('https://github.com/user/repo.git');
    expect(r!.cloneTransport).toBe('https');
  });

  it('returns null for non-URL', () => {
    expect(parseGitHubUrl('not a url')).toBeNull();
  });

  it('returns null for GitLab URL', () => {
    expect(parseGitHubUrl('https://gitlab.com/user/repo')).toBeNull();
  });

  it('returns null for github.com with no repo', () => {
    expect(parseGitHubUrl('https://github.com/')).toBeNull();
  });

  it('trims whitespace', () => {
    const r = parseGitHubUrl('  https://github.com/user/repo  ');
    expect(r).not.toBeNull();
    expect(r!.owner).toBe('user');
    expect(r!.repo).toBe('repo');
  });
});

describe('isGitHubUrl', () => {
  it('returns true for valid GitHub URLs', () => {
    expect(isGitHubUrl('https://github.com/open-webui/open-webui')).toBe(true);
    expect(isGitHubUrl('https://github.com/user/repo.git')).toBe(true);
    expect(isGitHubUrl('github.com/OpenCut-app/OpenCut')).toBe(true);
    expect(isGitHubUrl('git@github.com:user/repo.git')).toBe(true);
  });

  it('returns false for invalid input', () => {
    expect(isGitHubUrl('not a url')).toBe(false);
    expect(isGitHubUrl('https://gitlab.com/user/repo')).toBe(false);
    expect(isGitHubUrl('')).toBe(false);
  });
});
