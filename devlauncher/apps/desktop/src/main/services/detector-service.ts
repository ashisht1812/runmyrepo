/**
 * Root signatures and `detect()` orchestration. Authoritative spec: `devlauncher/docs/DETECTORS.md`.
 */
import fs from "node:fs";
import path from "node:path";
import type { DetectorResult, FileSignature } from "@devlauncher/shared";
import {
  analyzeReadmeNodeLibraryCrosscheck,
  detectors,
} from "@devlauncher/detectors";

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
      }
    }
  } catch {
    return {
      hasPackageJson: false,
      hasPnpmLock: false,
      hasYarnLock: false,
      hasPackageLock: false,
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
      return enrichNodeWebAppFromReadmeCrosscheck(result, readFile);
    }
  }
  if (hasStrongRootSignal(signature)) {
    return {
      type: "unknown",
      framework: null,
      language: null,
      confidence: 0.35,
      suggestedLaunchProfiles: [],
      metadata: {},
    };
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

/**
 * After clone, pick the best runnable folder: optional GitHub tree subdirectory first,
 * then highest-scoring strong-root candidate under the repo (monorepos).
 */
export async function resolveBestDetectionTarget(
  repoRoot: string,
  options?: { preferredSubdirectory?: string | null },
): Promise<ResolvedDetection | null> {
  const rootNorm = path.normalize(repoRoot).replace(/[/\\]+$/, "");
  if (!fs.existsSync(rootNorm)) return null;

  const tryPaths: string[] = [];
  const preferred = options?.preferredSubdirectory?.trim();
  if (preferred) {
    const sub = path.normalize(preferred).replace(/^[/\\]+/, "");
    const joined = path.join(rootNorm, sub);
    if (fs.existsSync(joined) && fs.statSync(joined).isDirectory()) {
      tryPaths.push(path.normalize(joined));
    }
  }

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
    if (score > bestScore) {
      bestScore = score;
      best = { projectPath: folderPath, result: res };
    }
  }

  return best;
}
