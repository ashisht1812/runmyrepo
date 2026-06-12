/**
 * Build ClonePreview from GitHub API (no clone). Used by clone:preview IPC.
 */

import type { ClonePreview } from '@devlauncher/shared';
import { SERVICES_DICTIONARY } from '@devlauncher/shared';
import {
  fetchRepoMeta,
  fetchDirectoryListing,
  fetchFileContent,
} from './github-api-service.js';
import {
  collectPipPackageNamesFromFileContents,
  paidServiceHintsFromPipPackages,
} from './setup-services-detection.js';

const NODE_FRAMEWORKS: Record<string, string> = {
  react: 'React',
  next: 'Next.js',
  'next.js': 'Next.js',
  vite: 'Vite',
  vue: 'Vue',
  express: 'Express',
  nuxt: 'Nuxt',
  svelte: 'Svelte',
  remix: 'Remix',
  angular: 'Angular',
};

const PYTHON_FRAMEWORKS: Record<string, string> = {
  django: 'Django',
  flask: 'Flask',
  fastapi: 'FastAPI',
};

function detectFrameworksFromPackageJson(content: string): string[] {
  const seen = new Set<string>();
  try {
    const pkg = JSON.parse(content) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
    };
    for (const name of Object.keys(deps)) {
      const lower = name.toLowerCase();
      const framework = NODE_FRAMEWORKS[lower] ?? NODE_FRAMEWORKS[lower.replace(/^@[^/]+\//, '')];
      if (framework && !seen.has(framework)) {
        seen.add(framework);
      }
    }
  } catch {
    // ignore
  }
  return Array.from(seen);
}

function detectFrameworksFromRequirements(content: string): string[] {
  const seen = new Set<string>();
  const lines = content.split(/\n/).map((l) => l.replace(/#.*$/, '').trim().split(/[>=<]/)[0].toLowerCase());
  for (const name of lines) {
    if (!name) continue;
    const framework = PYTHON_FRAMEWORKS[name];
    if (framework && !seen.has(framework)) seen.add(framework);
  }
  return Array.from(seen);
}

function countEnvVarsAndDetectServices(content: string): { count: number; paidServices: { name: string; freeTierDescription: string | null }[] } {
  let count = 0;
  const paidServices: { name: string; freeTierDescription: string | null }[] = [];
  const seenIds = new Set<string>();
  const lines = content.split(/\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    count += 1;
    const keyUpper = key.toUpperCase();
    for (const entry of SERVICES_DICTIONARY) {
      if (seenIds.has(entry.id)) continue;
      for (const pattern of entry.envPatterns) {
        if (keyUpper !== pattern.toUpperCase()) continue;
        seenIds.add(entry.id);
        paidServices.push({
          name: entry.name,
          freeTierDescription: entry.freeTierDescription,
        });
        break;
      }
    }
  }
  return { count, paidServices };
}

function normalizeRepoPath(subdirectory?: string | null): string {
  if (!subdirectory?.trim()) return '';
  return subdirectory.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

export async function buildClonePreview(
  owner: string,
  repo: string,
  branch?: string,
  subdirectory?: string | null,
): Promise<ClonePreview> {
  const meta = await fetchRepoMeta(owner, repo);
  const ref = branch ?? meta.defaultBranch;
  const basePath = normalizeRepoPath(subdirectory);
  const rel = (name: string) => (basePath ? `${basePath}/${name}` : name);

  const [
    fileList,
    packageJsonContent,
    envExampleContent,
    requirementsContent,
    pyprojectContent,
    uvLockContent,
  ] = await Promise.all([
    fetchDirectoryListing(owner, repo, basePath, ref),
    fetchFileContent(owner, repo, rel('package.json'), ref).catch(() => null),
    fetchFileContent(owner, repo, rel('.env.example'), ref).catch(() => null),
    fetchFileContent(owner, repo, rel('requirements.txt'), ref).catch(() => null),
    fetchFileContent(owner, repo, rel('pyproject.toml'), ref).catch(() => null),
    fetchFileContent(owner, repo, rel('uv.lock'), ref).catch(() => null),
  ]);

  const hasPackageJson = fileList.includes('package.json');
  const hasRequirements = fileList.includes('requirements.txt');
  const hasPyproject = fileList.includes('pyproject.toml');
  const hasDockerfile = fileList.includes('Dockerfile') || meta.hasDockerfile;
  const hasDockerCompose =
    fileList.includes('docker-compose.yml') ||
    fileList.includes('docker-compose.yaml') ||
    fileList.includes('compose.yml');
  const hasEnvExample = fileList.includes('.env.example') || fileList.includes('.env.sample');

  const detectedStack: string[] = [];
  if (hasPackageJson) detectedStack.push('Node');
  if (hasRequirements || hasPyproject) detectedStack.push('Python');
  if (hasDockerfile || hasDockerCompose) detectedStack.push('Docker');

  const detectedFrameworks: string[] = [];
  if (packageJsonContent) {
    detectedFrameworks.push(...detectFrameworksFromPackageJson(packageJsonContent));
  }
  if (requirementsContent) {
    detectedFrameworks.push(...detectFrameworksFromRequirements(requirementsContent));
  }

  const prerequisites: { name: string; required: boolean }[] = [
    { name: 'Git', required: true },
  ];
  if (hasPackageJson) prerequisites.push({ name: 'Node', required: true });
  if (hasRequirements || hasPyproject) prerequisites.push({ name: 'Python', required: true });
  if (hasDockerfile || hasDockerCompose) prerequisites.push({ name: 'Docker', required: false });

  let envVarCount = 0;
  const paidServices: { name: string; freeTierDescription: string | null }[] = [];
  if (envExampleContent) {
    const envResult = countEnvVarsAndDetectServices(envExampleContent);
    envVarCount = envResult.count;
    paidServices.push(...envResult.paidServices);
  }
  const pipNames = collectPipPackageNamesFromFileContents({
    requirementsTxt: requirementsContent,
    pyprojectToml: pyprojectContent,
    uvLock: uvLockContent,
  });
  for (const s of paidServiceHintsFromPipPackages(pipNames)) {
    if (!paidServices.some((p) => p.name === s.name)) paidServices.push(s);
  }

  const costTier =
    paidServices.some((s) => s.freeTierDescription === null)
      ? 'paid'
      : paidServices.length > 0
        ? 'free_tier'
        : 'free';

  let estimatedSetupComplexity: 'simple' | 'moderate' | 'complex' = 'simple';
  const stepCount =
    (hasPackageJson ? 1 : 0) +
    (hasRequirements || hasPyproject ? 1 : 0) +
    (envVarCount > 0 ? 1 : 0) +
    (hasDockerfile || hasDockerCompose ? 1 : 0);
  if (stepCount > 3 || envVarCount > 5) estimatedSetupComplexity = 'complex';
  else if (stepCount > 1 || envVarCount > 0) estimatedSetupComplexity = 'moderate';

  const blockers: string[] = [];
  if ((hasDockerfile || hasDockerCompose) && detectedStack.includes('Docker')) {
    blockers.push('This project may require Docker Desktop.');
  }

  return {
    repoMeta: meta,
    detectedStack,
    detectedFrameworks,
    prerequisites,
    hasEnvExample: hasEnvExample,
    envVarCount,
    estimatedSetupComplexity,
    costTier,
    paidServices,
    blockers,
  };
}
