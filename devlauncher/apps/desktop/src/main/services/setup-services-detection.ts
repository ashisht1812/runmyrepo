/**
 * Detect paid/free service requirements from .env, package.json, docker-compose.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { SetupPlan, ServiceRequirement, EnvConfigStep } from '@devlauncher/shared';
import { SERVICES_DICTIONARY } from '@devlauncher/shared';

type DetectedFrom = 'env' | 'dependency' | 'docker';

interface DetectedService {
  entry: (typeof SERVICES_DICTIONARY)[number];
  envVarName: string;
  detectedFrom: DetectedFrom;
  isRequired: boolean;
}

function matchEnvVar(key: string, value: string): { entry: (typeof SERVICES_DICTIONARY)[number]; envVarName: string } | null {
  const keyUpper = key.toUpperCase();
  for (const entry of SERVICES_DICTIONARY) {
    for (const pattern of entry.envPatterns) {
      if (keyUpper !== pattern.toUpperCase()) continue;
      if (pattern === 'DATABASE_URL' && entry.id !== 'planetscale' && entry.id !== 'neon') continue;
      if (entry.id === 'planetscale' && (!value || !value.toLowerCase().includes('planetscale'))) continue;
      if (entry.id === 'neon' && (!value || !value.toLowerCase().includes('neon'))) continue;
      return { entry, envVarName: key };
    }
  }
  if (keyUpper === 'DATABASE_URL' && value) {
    const v = value.toLowerCase();
    if (v.includes('planetscale')) return { entry: SERVICES_DICTIONARY.find((e) => e.id === 'planetscale')!, envVarName: key };
    if (v.includes('neon.tech') || v.includes('neon')) return { entry: SERVICES_DICTIONARY.find((e) => e.id === 'neon')!, envVarName: key };
  }
  return null;
}

function pass1Env(envStep: EnvConfigStep | undefined): DetectedService[] {
  const out: DetectedService[] = [];
  if (!envStep) return out;
  for (const v of envStep.variables) {
    const match = matchEnvVar(v.key, v.value);
    if (!match) continue;
    const isOptional = (v.comment ?? '').toLowerCase().includes('optional');
    out.push({
      entry: match.entry,
      envVarName: match.envVarName,
      detectedFrom: 'env',
      isRequired: !isOptional && match.entry.isRequired,
    });
  }
  return out;
}

function pass2Npm(projectPath: string): DetectedService[] {
  const out: DetectedService[] = [];
  const pkgPath = path.join(projectPath, 'package.json');
  if (!fs.existsSync(pkgPath)) return out;
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  } catch {
    return out;
  }
  const deps = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]);
  const devOnly = new Set(Object.keys(pkg.devDependencies ?? {}));
  for (const entry of SERVICES_DICTIONARY) {
    for (const p of entry.npmPackages) {
      if (!deps.has(p)) continue;
      const envVar = entry.envPatterns[0] ?? entry.id.toUpperCase().replace(/-/g, '_') + '_KEY';
      out.push({
        entry,
        envVarName: envVar,
        detectedFrom: 'dependency',
        isRequired: entry.isRequired && !devOnly.has(p),
      });
      break;
    }
  }
  return out;
}

/**
 * Used for local setup plans and GitHub clone preview: derive pip names from
 * requirements / pyproject / uv.lock text (no filesystem).
 */
export function collectPipPackageNamesFromFileContents(sources: {
  requirementsTxt?: string | null;
  pyprojectToml?: string | null;
  uvLock?: string | null;
}): string[] {
  const names: string[] = [];
  if (sources.requirementsTxt) {
    names.push(
      ...sources.requirementsTxt
        .split(/\n/)
        .map((l) => l.replace(/#.*$/, '').trim().split(/[>=<]/)[0])
        .filter(Boolean),
    );
  }
  if (sources.pyprojectToml) {
    try {
      const pyContent = sources.pyprojectToml;
      const depMatch = pyContent.match(/dependencies\s*=\s*\[([\s\S]*?)\]/);
      if (depMatch) {
        const deps =
          depMatch[1].match(/["']([^"']+)["']/g)?.map((s) => s.slice(1, -1).split(/[>=<]/)[0]) ?? [];
        names.push(...deps);
      }
      const lower = pyContent.toLowerCase();
      for (const entry of SERVICES_DICTIONARY) {
        for (const p of entry.pipPackages) {
          const pl = p.toLowerCase();
          if (
            lower.includes(`"${pl}"`) ||
            lower.includes(`'${pl}'`) ||
            lower.includes(`"${pl}[`) ||
            lower.includes(`'${pl}[`)
          ) {
            names.push(p);
          }
        }
      }
    } catch {
      /* ignore */
    }
  }
  if (sources.uvLock) {
    try {
      for (const m of sources.uvLock.matchAll(/^name = "([^"]+)"$/gm)) {
        names.push(m[1]);
      }
    } catch {
      /* ignore */
    }
  }
  return [...new Set(names.map((n) => n.trim()).filter(Boolean))];
}

function collectPipPackageNames(projectPath: string): string[] {
  const reqPath = path.join(projectPath, 'requirements.txt');
  const pyPath = path.join(projectPath, 'pyproject.toml');
  const lockPath = path.join(projectPath, 'uv.lock');
  let requirementsTxt: string | null = null;
  let pyprojectToml: string | null = null;
  let uvLock: string | null = null;
  if (fs.existsSync(reqPath)) {
    try {
      requirementsTxt = fs.readFileSync(reqPath, 'utf-8');
    } catch {
      /* ignore */
    }
  }
  if (fs.existsSync(pyPath)) {
    try {
      pyprojectToml = fs.readFileSync(pyPath, 'utf-8');
    } catch {
      /* ignore */
    }
  }
  if (fs.existsSync(lockPath)) {
    try {
      uvLock = fs.readFileSync(lockPath, 'utf-8');
    } catch {
      /* ignore */
    }
  }
  return collectPipPackageNamesFromFileContents({
    requirementsTxt,
    pyprojectToml,
    uvLock,
  });
}

/** Clone preview: map pip deps to user-facing service names (OpenAI, etc.). */
export function paidServiceHintsFromPipPackages(
  packages: string[],
): { name: string; freeTierDescription: string | null }[] {
  const seen = new Set<string>();
  const out: { name: string; freeTierDescription: string | null }[] = [];
  for (const entry of SERVICES_DICTIONARY) {
    for (const p of entry.pipPackages) {
      if (!packages.some((i) => i.toLowerCase() === p.toLowerCase())) continue;
      if (seen.has(entry.id)) break;
      seen.add(entry.id);
      out.push({
        name: entry.name,
        freeTierDescription: entry.freeTierDescription,
      });
      break;
    }
  }
  return out;
}

function pass3Pip(projectPath: string): DetectedService[] {
  const out: DetectedService[] = [];
  const packages = collectPipPackageNames(projectPath);
  for (const entry of SERVICES_DICTIONARY) {
    for (const p of entry.pipPackages) {
      if (!packages.some((installed) => installed.toLowerCase() === p.toLowerCase())) continue;
      const envVar = entry.envPatterns[0] ?? entry.id.toUpperCase().replace(/-/g, '_') + '_KEY';
      out.push({
        entry,
        envVarName: envVar,
        detectedFrom: 'dependency',
        isRequired: entry.isRequired,
      });
      break;
    }
  }
  return out;
}

function pass4Docker(projectPath: string): DetectedService[] {
  const out: DetectedService[] = [];
  for (const name of ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml']) {
    const p = path.join(projectPath, name);
    if (!fs.existsSync(p)) continue;
    let content: string;
    try {
      content = fs.readFileSync(p, 'utf-8');
    } catch {
      continue;
    }
    const imageMatch = content.matchAll(/(?:image|^\s*-\s*)\s*[:]?\s*["']?([a-zA-Z0-9./_-]+)["']?/g);
    const images = new Set<string>();
    for (const m of imageMatch) {
      const img = (m[1] ?? '').trim().toLowerCase();
      if (img) images.add(img);
    }
    for (const entry of SERVICES_DICTIONARY) {
      if (entry.dockerImages.length === 0) continue;
      const found = entry.dockerImages.some((img) =>
        Array.from(images).some((i) => i === img || i.includes(img))
      );
      if (!found) continue;
      out.push({
        entry,
        envVarName: entry.envPatterns[0] ?? '',
        detectedFrom: 'docker',
        isRequired: entry.isRequired,
      });
      break;
    }
    break;
  }
  return out;
}

function toServiceRequirement(d: DetectedService): ServiceRequirement {
  return {
    id: d.entry.id,
    name: d.entry.name,
    category: d.entry.category,
    costTier: d.entry.costTier,
    freeTierDescription: d.entry.freeTierDescription,
    estimatedMonthlyCost: d.entry.estimatedMonthlyCost,
    signupUrl: d.entry.signupUrl,
    envVarName: d.envVarName,
    detectedFrom: d.detectedFrom,
    isRequired: d.isRequired,
  };
}

function buildCostSummary(services: ServiceRequirement[]): SetupPlan['costSummary'] {
  const freeCount = services.filter((s) => s.costTier === 'free').length;
  const freeTierCount = services.filter((s) => s.costTier === 'free_tier').length;
  const paidCount = services.filter((s) => s.costTier === 'paid').length;
  let tier: 'free' | 'free_tier' | 'paid' = 'free';
  if (paidCount > 0) tier = 'paid';
  else if (freeTierCount > 0) tier = 'free_tier';
  return {
    tier,
    freeCount,
    freeTierCount,
    paidCount,
    totalServices: services.length,
  };
}

export function detectServiceRequirements(projectPath: string, plan: SetupPlan): ServiceRequirement[] {
  const envStep = plan.steps.find((s) => s.kind === 'env') as EnvConfigStep | undefined;
  const fromEnv = pass1Env(envStep);
  const fromNpm = pass2Npm(projectPath);
  const fromPip = pass3Pip(projectPath);
  const fromDocker = pass4Docker(projectPath);

  const byId = new Map<string, DetectedService>();
  for (const d of fromEnv) byId.set(d.entry.id, d);
  for (const d of fromDocker) {
    if (!byId.has(d.entry.id)) byId.set(d.entry.id, d);
    else byId.set(d.entry.id, d);
  }
  for (const d of fromNpm) {
    if (!byId.has(d.entry.id)) byId.set(d.entry.id, d);
  }
  for (const d of fromPip) {
    if (!byId.has(d.entry.id)) byId.set(d.entry.id, d);
  }

  return Array.from(byId.values()).map(toServiceRequirement);
}

export function buildSetupPlanCostSummary(services: ServiceRequirement[]): SetupPlan['costSummary'] {
  return buildCostSummary(services);
}
