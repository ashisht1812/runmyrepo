/**
 * Root signatures and `detect()` orchestration. Authoritative spec: `devlauncher/docs/DETECTORS.md`.
 */
import fs from "node:fs";
import path from "node:path";
import type {
  DetectorResult,
  FileSignature,
  ProjectType,
  RunMyRepoJson,
  SuggestedLaunchProfile,
} from "@devlauncher/shared";
import { runmyrepoJsonSchema } from "@devlauncher/shared";
import {
  analyzeReadmeNodeLibraryCrosscheck,
  detectors,
  pythonScriptFallbackProfiles,
} from "@devlauncher/detectors";
import { classifyProject } from "./project-classifier.js";

async function applyPythonScriptFallbackIfNeeded(
  signature: FileSignature,
  readFile: (relativePath: string) => Promise<string | null>,
  result: DetectorResult,
): Promise<DetectorResult> {
  if ((result.suggestedLaunchProfiles?.length ?? 0) > 0) return result;

  const hasPyRoot =
    signature.hasPyprojectToml ||
    signature.hasRequirementsTxt ||
    signature.hasPipfile ||
    signature.hasManagePy;

  const eligibleType =
    result.type === "unknown" ||
    result.type === "python_web_app" ||
    result.type === "python_web_ui";

  if (!hasPyRoot || !eligibleType) return result;

  const fallback = await pythonScriptFallbackProfiles(signature, readFile);
  if (fallback.length === 0) return result;

  return {
    ...result,
    suggestedLaunchProfiles: fallback,
    type: result.type === "unknown" ? "python_web_app" : result.type,
    language: result.language ?? "Python",
    confidence: Math.max(result.confidence ?? 0, 0.55),
    metadata: {
      ...result.metadata,
      pythonScriptFallback: true,
    },
  };
}

async function enrichNodeWebAppFromReadmeCrosscheck(
  result: DetectorResult,
  readFile: (relativePath: string) => Promise<string | null>,
): Promise<DetectorResult> {
  if (result.type !== "node_web_app") return result;
  const rawPkg = await readFile("package.json");
  let scripts: Record<string, unknown> = {};
  if (rawPkg) {
    try {
      const pkg = JSON.parse(rawPkg) as { scripts?: Record<string, unknown> };
      scripts = pkg.scripts ?? {};
    } catch {
      /* ignore */
    }
  }
  let readme: string | null = null;
  for (const name of ["README.md", "Readme.md", "readme.md"]) {
    readme = await readFile(name);
    if (readme) break;
  }
  const cross = analyzeReadmeNodeLibraryCrosscheck(readme, scripts);
  if (!cross) return result;
  return {
    ...result,
    confidence: Math.min(
      cross.suggestedConfidenceCap,
      result.confidence * 0.55,
    ),
    metadata: {
      ...result.metadata,
      readmeNodeLibraryCrosscheck: { note: cross.note },
    },
  };
}

function buildSignature(folderPath: string): FileSignature {
  const keyFiles: string[] = [];
  let hasPackageJson = false;
  let hasPnpmLock = false;
  let hasYarnLock = false;
  let hasPackageLock = false;
  let hasBunLock = false;
  let hasPyprojectToml = false;
  let hasRequirementsTxt = false;
  let hasPipfile = false;
  let hasManagePy = false;
  let hasPubspecYaml = false;
  let hasSln = false;
  let hasCsproj = false;
  let hasGit = false;
  let hasPomXml = false;
  let hasBuildGradle = false;
  let hasBuildGradleKts = false;
  let hasGradlew = false;
  let hasGoMod = false;
  let hasCargoToml = false;
  let hasGemfile = false;
  let hasRakefile = false;
  let hasComposerJson = false;
  let hasArtisan = false;
  let hasDockerCompose = false;

  try {
    const entries = fs.readdirSync(folderPath);
    for (const e of entries) {
      const lower = e.toLowerCase();
      if (e === "package.json") {
        hasPackageJson = true;
        keyFiles.push(e);
      } else if (e === "pnpm-lock.yaml") hasPnpmLock = true;
      else if (e === "yarn.lock") hasYarnLock = true;
      else if (e === "package-lock.json") hasPackageLock = true;
      else if (e === "bun.lock" || e === "bun.lockb") hasBunLock = true;
      else if (e === "pyproject.toml") {
        hasPyprojectToml = true;
        keyFiles.push(e);
      } else if (e === "requirements.txt") hasRequirementsTxt = true;
      else if (e === "Pipfile") hasPipfile = true;
      else if (e === "manage.py") hasManagePy = true;
      else if (e === ".git") {
        try {
          const st = fs.statSync(path.join(folderPath, e));
          if (st.isDirectory()) hasGit = true;
        } catch {
          /* ignore */
        }
      } else if (lower === "pubspec.yaml") {
        hasPubspecYaml = true;
        keyFiles.push(e);
      } else if (lower.endsWith(".sln")) hasSln = true;
      else if (lower.endsWith(".csproj")) {
        hasCsproj = true;
        keyFiles.push(e);
      } else if (e === "pom.xml") {
        hasPomXml = true;
        keyFiles.push(e);
      } else if (e === "build.gradle") {
        hasBuildGradle = true;
        keyFiles.push(e);
      } else if (e === "build.gradle.kts") {
        hasBuildGradleKts = true;
        keyFiles.push(e);
      } else if (e === "gradlew" || e === "gradlew.bat") hasGradlew = true;
      else if (e === "go.mod") {
        hasGoMod = true;
        keyFiles.push(e);
      } else if (e === "Cargo.toml") {
        hasCargoToml = true;
        keyFiles.push(e);
      } else if (e === "Gemfile") {
        hasGemfile = true;
        keyFiles.push(e);
      } else if (e === "Rakefile" || lower === "rakefile") hasRakefile = true;
      else if (e === "composer.json") {
        hasComposerJson = true;
        keyFiles.push(e);
      } else if (e === "artisan") hasArtisan = true;
      else if (
        e === "docker-compose.yml" ||
        e === "docker-compose.yaml" ||
        e === "compose.yml" ||
        e === "compose.yaml"
      ) {
        hasDockerCompose = true;
        keyFiles.push(e);
      } else if (/^main_.+\.py$/i.test(e) || /^run_.+\.py$/i.test(e)) {
        // ViMax-style entrypoints: main_idea2video.py, run_server.py, etc.
        keyFiles.push(e);
      }
    }
  } catch {
    return {
      hasPackageJson: false,
      hasPnpmLock: false,
      hasYarnLock: false,
      hasPackageLock: false,
      hasBunLock: false,
      hasPyprojectToml: false,
      hasRequirementsTxt: false,
      hasPipfile: false,
      hasManagePy: false,
      hasPubspecYaml: false,
      hasSln: false,
      hasCsproj: false,
      hasGit: false,
      hasPomXml: false,
      hasBuildGradle: false,
      hasBuildGradleKts: false,
      hasGradlew: false,
      hasGoMod: false,
      hasCargoToml: false,
      hasGemfile: false,
      hasRakefile: false,
      hasComposerJson: false,
      hasArtisan: false,
      hasDockerCompose: false,
      hasRoutesRb: false,
      keyFiles: [],
    };
  }

  const hasRoutesRb = fs.existsSync(
    path.join(folderPath, "config", "routes.rb"),
  );

  return {
    hasPackageJson,
    hasPnpmLock,
    hasYarnLock,
    hasPackageLock,
    hasBunLock,
    hasPyprojectToml,
    hasRequirementsTxt,
    hasPipfile,
    hasManagePy,
    hasPubspecYaml,
    hasSln,
    hasCsproj,
    hasGit,
    hasPomXml,
    hasBuildGradle,
    hasBuildGradleKts,
    hasGradlew,
    hasGoMod,
    hasCargoToml,
    hasGemfile,
    hasRakefile,
    hasComposerJson,
    hasArtisan,
    hasDockerCompose,
    hasRoutesRb,
    keyFiles,
  };
}

function isProjectRoot(sig: FileSignature): boolean {
  return (
    sig.hasPackageJson ||
    sig.hasPnpmLock ||
    sig.hasYarnLock ||
    sig.hasPackageLock ||
    sig.hasPyprojectToml ||
    sig.hasRequirementsTxt ||
    sig.hasPipfile ||
    sig.hasManagePy ||
    sig.hasPubspecYaml ||
    sig.hasSln ||
    sig.hasCsproj ||
    sig.hasGit ||
    sig.hasPomXml ||
    sig.hasBuildGradle ||
    sig.hasBuildGradleKts ||
    sig.hasGoMod ||
    sig.hasCargoToml ||
    sig.hasGemfile ||
    sig.hasComposerJson ||
    sig.hasDockerCompose
  );
}

const FLUTTER_RN_PLATFORM_DIR = new Set([
  "android",
  "ios",
  "macos",
  "windows",
  "linux",
  "web",
]);

/**
 * True when this folder is a Flutter/RN platform subfolder (android/, ios/, …) whose parent is the real app.
 * Those paths must not become separate catalog projects. See docs/DETECTORS.md.
 */
export function isFlutterOrRNPlatformChildFolder(folderPath: string): boolean {
  const base = path.basename(folderPath).toLowerCase();
  if (!FLUTTER_RN_PLATFORM_DIR.has(base)) return false;
  const parent = path.dirname(folderPath);
  if (!fs.existsSync(parent)) return false;
  const sig = buildSignature(parent);
  if (sig.hasPubspecYaml) return true;
  if (fs.existsSync(path.join(parent, "react-native.config.js"))) return true;
  const appJsonPath = path.join(parent, "app.json");
  if (fs.existsSync(appJsonPath)) {
    try {
      const raw = fs.readFileSync(appJsonPath, "utf8");
      const j = JSON.parse(raw) as Record<string, unknown>;
      if (j && typeof j === "object" && "expo" in j) return true;
    } catch {
      /* ignore */
    }
  }
  return false;
}

/**
 * Project roots that imply a concrete manifest (excludes git-only: .git without stack files).
 * Used so scans continue into monorepos under a bare `.git` root until a real manifest is found.
 */
export function hasStrongRootSignal(sig: FileSignature): boolean {
  return (
    sig.hasPackageJson ||
    sig.hasPnpmLock ||
    sig.hasYarnLock ||
    sig.hasPackageLock ||
    sig.hasPyprojectToml ||
    sig.hasRequirementsTxt ||
    sig.hasPipfile ||
    sig.hasManagePy ||
    sig.hasPubspecYaml ||
    sig.hasSln ||
    sig.hasCsproj ||
    sig.hasPomXml ||
    sig.hasBuildGradle ||
    sig.hasBuildGradleKts ||
    sig.hasGoMod ||
    sig.hasCargoToml ||
    sig.hasGemfile ||
    sig.hasComposerJson ||
    sig.hasArtisan ||
    sig.hasDockerCompose
  );
}

export function getFileSignature(folderPath: string): FileSignature {
  return buildSignature(folderPath);
}

export function isProjectRootFolder(folderPath: string): boolean {
  if (isFlutterOrRNPlatformChildFolder(folderPath)) return false;
  return isProjectRoot(buildSignature(folderPath));
}

export async function detect(
  folderPath: string,
): Promise<DetectorResult | null> {
  const signature = buildSignature(folderPath);
  if (!isProjectRoot(signature)) return null;

  const readFile = async (relativePath: string): Promise<string | null> => {
    const full = path.join(folderPath, relativePath);
    try {
      return fs.readFileSync(full, "utf-8");
    } catch {
      return null;
    }
  };

  for (const detector of detectors) {
    const result = await detector({ folderPath, signature, readFile });
    if (result) {
      const patched = await applyPythonScriptFallbackIfNeeded(
        signature,
        readFile,
        result,
      );
      return enrichNodeWebAppFromReadmeCrosscheck(patched, readFile);
    }
  }
  if (hasStrongRootSignal(signature)) {
    const unknownResult: DetectorResult = {
      type: "unknown",
      framework: null,
      language: null,
      confidence: 0.35,
      suggestedLaunchProfiles: [],
      metadata: {},
    };
    const patched = await applyPythonScriptFallbackIfNeeded(
      signature,
      readFile,
      unknownResult,
    );
    return enrichNodeWebAppFromReadmeCrosscheck(patched, readFile);
  }
  return null;
}

const NESTED_SCAN_SKIP = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "coverage",
  ".venv",
  "venv",
  "bin",
  "obj",
  ".turbo",
  ".nx",
  "out",
  ".output",
  "target",
  ".dart_tool",
  ".gradle",
  "__MACOSX",
  "$RECYCLE.BIN",
]);

const MAX_NEST_SCAN_DEPTH = 4;
const PROJECT_CONFIG_FILES = [".runmyrepo.json", ".devlauncher.json"] as const;
const PROJECT_TYPES = new Set<ProjectType>([
  "node_web_app",
  "node_api",
  "flutter_app",
  "python_web_app",
  "python_web_ui",
  "dotnet_web_app",
  "dotnet_desktop_app",
  "java_web_app",
  "java_api",
  "go_web_app",
  "go_cli",
  "rust_web_app",
  "rust_cli",
  "docker_compose",
  "ruby_web_app",
  "php_web_app",
  "generic_desktop_app",
  "docs_playbook",
  "unknown",
]);
const NESTED_EXAMPLE_SEGMENTS = new Set([
  "example",
  "examples",
  "sample",
  "samples",
  "demo",
  "demos",
  "benchmark",
  "benchmarks",
  "playground",
  "playgrounds",
  "fixture",
  "fixtures",
  "template",
  "templates",
  "docs",
  "doc",
  "website",
  "site",
  "test",
  "tests",
]);

function scoreDetectorResult(result: DetectorResult): number {
  let score = (result.confidence ?? 0.5) * 40;
  const profiles = result.suggestedLaunchProfiles ?? [];
  if (profiles.length === 0) return score * 0.2;

  const primary = profiles.find((p) => p.isDefault) ?? profiles[0]!;
  const name = (primary.name ?? "").toLowerCase();

  if (name === "test" || name === "lint") {
    const hasBetter = profiles.some(
      (p) =>
        !["test", "lint"].includes((p.name ?? "").toLowerCase()) &&
        (p.expectedPorts?.length ?? 0) > 0,
    );
    if (!hasBetter) score -= 50;
  }

  if (
    ["dev", "start", "serve", "develop", "run", "runserver"].some((k) =>
      name.includes(k),
    ) ||
    profiles.some((p) =>
      ["dev", "start", "serve"].some((k) =>
        (p.name ?? "").toLowerCase().includes(k),
      ),
    )
  ) {
    score += 35;
  }

  if ((primary.expectedPorts?.length ?? 0) > 0) score += 25;
  if (result.type === "node_web_app" || result.type === "python_web_app")
    score += 5;
  if (result.type === "node_api") score += 3;

  return score;
}

function pathDepthRelative(root: string, folder: string): number {
  const rel = path.relative(path.normalize(root), path.normalize(folder));
  if (!rel || rel === ".") return 0;
  return rel.split(path.sep).filter(Boolean).length;
}

function nestedPathPenalty(root: string, folder: string): number {
  const rel = path.relative(path.normalize(root), path.normalize(folder));
  if (!rel || rel === ".") return 0;
  const segments = rel
    .split(path.sep)
    .filter(Boolean)
    .map((seg) => seg.toLowerCase());
  let penalty = 0;
  for (const segment of segments) {
    if (NESTED_EXAMPLE_SEGMENTS.has(segment)) penalty += 60;
  }
  return penalty;
}

function shouldPreferRepoRoot(
  repoRoot: string,
  candidatePath: string,
): boolean {
  if (path.normalize(candidatePath) === path.normalize(repoRoot)) return false;
  const rootClassification = classifyProject(repoRoot);
  if (rootClassification.type === "monorepo") return true;
  if (rootClassification.type !== "library") return false;
  return nestedPathPenalty(repoRoot, candidatePath) > 0;
}

function isRunnablePythonSurface(result: DetectorResult | null): boolean {
  if (!result) return false;
  if (
    result.type !== "python_web_app" &&
    result.type !== "python_web_ui"
  ) {
    return false;
  }
  return (result.suggestedLaunchProfiles ?? []).some(
    (profile) =>
      (profile.expectedPorts?.length ?? 0) > 0 ||
      (profile.expectedUrls?.length ?? 0) > 0,
  );
}

function isNestedNodeImplementation(
  result: DetectorResult | null,
  repoRoot: string,
  candidatePath: string,
): boolean {
  if (!result || result.type !== "node_web_app") return false;
  if (path.normalize(candidatePath) === path.normalize(repoRoot)) return false;
  const rel = path
    .relative(path.normalize(repoRoot), path.normalize(candidatePath))
    .split(path.sep)
    .map((segment) => segment.toLowerCase());
  return rel.some((segment) =>
    [
      "frontend",
      "client",
      "web",
      "ui",
      "component",
      "components",
      "static",
      "assets",
    ].includes(segment),
  );
}

function collectNestedStrongRoots(repoRoot: string): string[] {
  const roots = new Set<string>();
  const normRoot = path.normalize(repoRoot).replace(/[/\\]+$/, "");

  if (isProjectRootFolder(normRoot)) {
    const sig = buildSignature(normRoot);
    if (hasStrongRootSignal(sig)) roots.add(normRoot);
  }

  const visit = (dir: string, depth: number) => {
    if (depth > MAX_NEST_SCAN_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (NESTED_SCAN_SKIP.has(ent.name)) continue;
      if (ent.name.toLowerCase() === "$recycle.bin") continue;
      const next = path.join(dir, ent.name);
      if (isFlutterOrRNPlatformChildFolder(next)) continue;
      if (isProjectRootFolder(next)) {
        const sig = buildSignature(next);
        if (hasStrongRootSignal(sig)) roots.add(path.normalize(next));
      }
      visit(next, depth + 1);
    }
  };

  visit(normRoot, 0);
  return [...roots];
}

export type ResolvedDetection = { projectPath: string; result: DetectorResult };

function readProjectConfig(repoRoot: string): RunMyRepoJson | null {
  for (const fileName of PROJECT_CONFIG_FILES) {
    const fullPath = path.join(repoRoot, fileName);
    try {
      if (!fs.existsSync(fullPath)) continue;
      const parsed = runmyrepoJsonSchema.safeParse(
        JSON.parse(fs.readFileSync(fullPath, "utf8")),
      );
      if (parsed.success) return parsed.data;
    } catch {
      continue;
    }
  }
  return null;
}

function resolveSafeSubdirectory(root: string, subdirectory: string): string | null {
  const trimmed = subdirectory.trim();
  if (!trimmed || path.isAbsolute(trimmed)) return null;
  const normalizedSub = path.normalize(trimmed).replace(/^[/\\]+/, "");
  if (
    normalizedSub === ".." ||
    normalizedSub.startsWith(`..${path.sep}`) ||
    normalizedSub.includes(`${path.sep}..${path.sep}`)
  ) {
    return null;
  }
  const joined = path.normalize(path.join(root, normalizedSub));
  const relative = path.relative(root, joined);
  if (relative === ".." || relative.startsWith(`..${path.sep}`)) return null;
  return joined;
}

function applyProjectConfig(
  result: DetectorResult,
  config: RunMyRepoJson | null,
): DetectorResult {
  if (!config) return result;
  const launch = config.launch;
  const configuredType = config.type;
  const profile: SuggestedLaunchProfile | null =
    launch?.command || launch?.exePath
      ? {
          name: "Configured launch",
          kind: launch.exePath ? "exe" : "command",
          command: launch.command ?? null,
          args: launch.args ?? [],
          exePath: launch.exePath ?? null,
          workingDirectory: launch.workingDirectory ?? ".",
          env: launch.env ?? {},
          expectedPorts: launch.expectedPorts ?? [],
          expectedUrls: launch.expectedUrls ?? [],
          isDefault: true,
        }
      : null;

  return {
    ...result,
    type:
      configuredType && PROJECT_TYPES.has(configuredType as ProjectType)
        ? (configuredType as ProjectType)
        : result.type,
    framework:
      typeof config.framework === "string" ? config.framework : result.framework,
    suggestedLaunchProfiles: profile
      ? [
          profile,
          ...(result.suggestedLaunchProfiles ?? []).map((p) => ({
            ...p,
            isDefault: false,
          })),
        ]
      : result.suggestedLaunchProfiles,
    metadata: {
      ...result.metadata,
      ...(config.name ? { configuredName: config.name } : {}),
      projectConfig: true,
    },
  };
}

/**
 * After clone, pick the best runnable folder: optional GitHub tree subdirectory first
 * (when that path detects as a project, use it — do not lose to the monorepo root score),
 * then highest-scoring strong-root candidate under the repo (monorepos).
 */
export async function resolveBestDetectionTarget(
  repoRoot: string,
  options?: { preferredSubdirectory?: string | null },
): Promise<ResolvedDetection | null> {
  const rootNorm = path.normalize(repoRoot).replace(/[/\\]+$/, "");
  if (!fs.existsSync(rootNorm)) return null;
  const projectConfig = readProjectConfig(rootNorm);

  const preferred = options?.preferredSubdirectory?.trim();
  if (preferred) {
    const joined = resolveSafeSubdirectory(rootNorm, preferred);
    if (joined && fs.existsSync(joined) && fs.statSync(joined).isDirectory()) {
      const normalizedJoined = path.normalize(joined);
      const preferredDetect = await detect(normalizedJoined);
      if (preferredDetect) {
        return {
          projectPath: normalizedJoined,
          result: applyProjectConfig(preferredDetect, projectConfig),
        };
      }
    }
  }

  const configuredSubdirectory =
    projectConfig?.projectRoot ?? projectConfig?.preferredSubdirectory;
  if (configuredSubdirectory) {
    const configuredPath = resolveSafeSubdirectory(
      rootNorm,
      configuredSubdirectory,
    );
    if (
      configuredPath &&
      fs.existsSync(configuredPath) &&
      fs.statSync(configuredPath).isDirectory()
    ) {
      const configuredDetect = await detect(configuredPath);
      if (configuredDetect) {
        return {
          projectPath: path.normalize(configuredPath),
          result: applyProjectConfig(configuredDetect, projectConfig),
        };
      }
    }
  }

  const tryPaths: string[] = [rootNorm];
  const nested = collectNestedStrongRoots(rootNorm);
  for (const p of nested) {
    if (!tryPaths.includes(p)) tryPaths.push(p);
  }

  let best: ResolvedDetection | null = null;
  let bestScore = -Infinity;

  for (const folderPath of tryPaths) {
    const res = await detect(folderPath);
    if (!res) continue;
    let score = scoreDetectorResult(res);
    score -= pathDepthRelative(rootNorm, folderPath) * 2;
    score -= nestedPathPenalty(rootNorm, folderPath);
    if (score > bestScore) {
      bestScore = score;
      best = { projectPath: folderPath, result: res };
    }
  }

  if (
    best &&
    path.normalize(best.projectPath) !== rootNorm &&
    shouldPreferRepoRoot(rootNorm, best.projectPath)
  ) {
    const rootResult = await detect(rootNorm);
    if (rootResult) {
      return {
        projectPath: rootNorm,
        result: applyProjectConfig(rootResult, projectConfig),
      };
    }
  }

  if (best && path.normalize(best.projectPath) !== rootNorm) {
    const rootResult = await detect(rootNorm);
    if (
      isRunnablePythonSurface(rootResult) &&
      isNestedNodeImplementation(best.result, rootNorm, best.projectPath)
    ) {
      return {
        projectPath: rootNorm,
        result: applyProjectConfig(rootResult, projectConfig),
      };
    }
  }

  return best
    ? { ...best, result: applyProjectConfig(best.result, projectConfig) }
    : best;
}
