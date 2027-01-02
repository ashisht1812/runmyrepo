import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { getSettings, saveSettings } from "./config-service.js";
import {
  detect,
  getFileSignature,
  hasStrongRootSignal,
  isProjectRootFolder,
  resolveBestDetectionTarget,
} from "./detector-service.js";
import {
  upsertProject,
  getProject,
  listProjects,
  saveDetectedLaunchProfiles,
  updateStatusOfUnseenProjects,
  removeProjectsAtPaths,
  removeDuplicateProjectsByPath,
  type LaunchProfileInsert,
} from "./inventory-service.js";
import {
  analyzeSetup,
  planHasFailingRequiredSteps,
  parseReadmeSetupSection,
} from "./setup-analysis-service.js";
import { mergeReadmeLaunchProfileInserts } from "./readme-launch-merge.js";
import {
  getSetupState,
  persistSetupPlanResult,
} from "./setup-state-service.js";
import type { Project } from "@devlauncher/shared";
import { hashProject } from "../infra/hash-project.js";
import { nameFromPath, ensureReadableProjectName } from "@devlauncher/shared/utils/paths";
import { logger } from "../infra/logger.js";
import { getMainWindow } from "../window.js";

const SKIP_DIRS = new Set([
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
  ".flutter-plugins",
  ".gradle",
  "__MACOSX",
  // Windows — never descend into deleted-item store (scanning E:\ etc.)
  "$RECYCLE.BIN",
]);

/** Default scan depth. Large roots (e.g. E:\ at depth 3) can yield hundreds of projects; consider reducing depth or a "workspace" concept so only actively used projects appear in the sidebar. */
const DEFAULT_MAX_DEPTH = 3;
const MAX_DEPTH_CAP = 10;

/** Path substrings that indicate SDK/system/tool installs — never treat as user projects. */
const SKIP_PATH_SUBSTRINGS = [
  "\\Google\\Cloud SDK\\",
  "\\google-cloud-sdk\\",
  "\\Program Files\\",
  "\\Program Files (x86)\\",
  "\\platform\\ext-",
  "\\Android\\Sdk\\",
  "\\Android Studio\\",
  "/Google/Cloud SDK/",
  "/google-cloud-sdk/",
  "/Program Files/",
  "/platform/ext-",
  "/Android/Sdk/",
  "/Android Studio/",
];

/** True if any path segment is the Windows Recycle Bin (any casing). */
export function pathIncludesRecycleBin(dirPath: string): boolean {
  const normalized = path.normalize(dirPath).replace(/\//g, path.sep);
  const parts = normalized.split(path.sep);
  return parts.some((p) => p.toLowerCase() === "$recycle.bin");
}

export function isSdkOrSystemPath(dirPath: string): boolean {
  const normalized = path.normalize(dirPath).replace(/\//g, path.sep);
  const lower = normalized.toLowerCase();
  if (pathIncludesRecycleBin(normalized)) return true;
  return SKIP_PATH_SUBSTRINGS.some((sub) => lower.includes(sub.toLowerCase()));
}

let cancelRequested = false;

export interface ScanProgress {
  foldersScanned: number;
  projectsDetected: number;
  currentPath?: string;
}

function shouldSkipDir(name: string, customExclusions: string[] = []): boolean {
  if (SKIP_DIRS.has(name)) return true;
  if (name.toLowerCase() === "$recycle.bin") return true;
  const match = (p: string) =>
    process.platform === "win32"
      ? p.toLowerCase() === name.toLowerCase()
      : p === name;
  return customExclusions.some(match);
}

/**
 * Pick a unique catalog name from the folder basename; append " (2)", " (3)" if taken.
 */
function chooseUniqueName(candidate: string, usedNames: Set<string>): string {
  if (!usedNames.has(candidate)) {
    return candidate;
  }
  let suffix = 2;
  while (usedNames.has(`${candidate} (${suffix})`)) {
    suffix += 1;
  }
  return `${candidate} (${suffix})`;
}

function persistDocsPlaybookAtPath(
  currentPath: string,
  rootPath: string,
  usedNames: Set<string>,
  seenProjectIds: Set<string>,
  onProgress: (p: ScanProgress) => void,
  priorState: ScanProgress,
): ScanProgress {
  let state = { ...priorState };
  if (isSdkOrSystemPath(currentPath)) return state;
  const projectHash = hashProject(currentPath);
  const folderName = nameFromPath(currentPath);
  let name = chooseUniqueName(folderName, usedNames);
  name = ensureReadableProjectName(name, currentPath);

  const { id } = upsertProject({
    name,
    path: currentPath,
    rootPath,
    projectHash,
    type: "docs_playbook",
    framework: null,
    language: null,
    configSource: "detected",
    detectedPort: null,
    detectedUrl: null,
    sizeBytes: null,
  });
  seenProjectIds.add(id);
  usedNames.add(getProject(id)?.name ?? name);
  saveDetectedLaunchProfiles(id, []);

  state = {
    ...state,
    projectsDetected: state.projectsDetected + 1,
  };
  onProgress(state);
  const project = getProject(id);
  if (project) {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send("scan:project", project);
    }
  }
  return state;
}

/**
 * Recursively scan from a root. When a folder is a project root, detect and persist, then skip deeper recursion.
 */
async function scanDir(
  rootPath: string,
  currentPath: string,
  depth: number,
  maxDepth: number,
  onProgress: (p: ScanProgress) => void,
  seenProjectIds: Set<string>,
  usedNames: Set<string>,
): Promise<ScanProgress> {
  let state: ScanProgress = { foldersScanned: 0, projectsDetected: 0 };

  if (cancelRequested) return state;
  if (depth > maxDepth) return state;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(currentPath, { withFileTypes: true });
  } catch {
    return state;
  }

  const excludePatterns = getSettings().excludePatterns ?? [];
  const dirs: string[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (shouldSkipDir(e.name, excludePatterns)) continue;
    dirs.push(e.name);
  }

  state = { ...state, foldersScanned: state.foldersScanned + 1, currentPath };
  onProgress(state);

  // Never treat the scan root itself as a project (e.g. E:\ with a stray package.json)
  const isScanRoot = currentPath === rootPath;
  const sigHere = getFileSignature(currentPath);
  // `.git` alone does not stop the walk — nested manifests (monorepos) must still be found. See docs/DETECTORS.md.
  const shouldStopAndDetect =
    !isScanRoot &&
    isProjectRootFolder(currentPath) &&
    hasStrongRootSignal(sigHere);
  if (shouldStopAndDetect) {
    if (isSdkOrSystemPath(currentPath)) {
      return state;
    }
    try {
      let result = await detect(currentPath);
      let persistPath = currentPath;
      if (!result && hasStrongRootSignal(sigHere)) {
        const resolved = await resolveBestDetectionTarget(currentPath, {});
        if (resolved) {
          result = resolved.result;
          persistPath = resolved.projectPath;
        }
      }
      if (result) {
        const projectHash = hashProject(persistPath);
        const folderName = nameFromPath(persistPath);
        let name = chooseUniqueName(folderName, usedNames);
        name = ensureReadableProjectName(name, persistPath);
        const detectedPort =
          result.suggestedLaunchProfiles[0]?.expectedPorts[0] ?? null;
        const detectedUrl =
          result.suggestedLaunchProfiles[0]?.expectedUrls[0] ?? null;
        let sizeBytes: number | null = null;
        try {
          const stat = fs.statSync(persistPath);
          if (stat.isDirectory()) sizeBytes = stat.size ?? null;
        } catch {
          // ignore
        }

        const { id } = upsertProject({
          name,
          path: persistPath,
          rootPath: rootPath,
          projectHash,
          type: result.type,
          framework: result.framework,
          language: result.language,
          configSource: "detected",
          detectedPort,
          detectedUrl,
          sizeBytes,
        });
        seenProjectIds.add(id);
        usedNames.add(getProject(id)?.name ?? name);

        const baseProfiles: LaunchProfileInsert[] =
          result.suggestedLaunchProfiles.map((p) => ({
            projectId: id,
            name: p.name,
            kind: p.kind,
            command: p.command,
            args: p.args,
            exePath: p.exePath,
            workingDirectory: p.workingDirectory ?? ".",
            env: p.env ?? {},
            expectedPorts: p.expectedPorts ?? [],
            expectedUrls: p.expectedUrls ?? [],
            isDefault: p.isDefault ?? false,
            source: "detected",
          }));
        const readme = await parseReadmeSetupSection(persistPath);
        const profiles = mergeReadmeLaunchProfileInserts(
          id,
          baseProfiles,
          readme,
        );
        saveDetectedLaunchProfiles(id, profiles);

        state = {
          ...state,
          projectsDetected: state.projectsDetected + 1,
        };
        onProgress(state);

        const project = getProject(id);
        if (project) {
          const win = getMainWindow();
          if (win && !win.isDestroyed()) {
            win.webContents.send("scan:project", project);
          }
        }
      }
    } catch (err) {
      logger.warn("Detect failed for", currentPath, err);
    }
    return state;
  }

  const childBaseline = state.projectsDetected;
  for (const d of dirs) {
    if (cancelRequested) break;
    const next = path.join(currentPath, d);
    const sub = await scanDir(
      rootPath,
      next,
      depth + 1,
      maxDepth,
      onProgress,
      seenProjectIds,
      usedNames,
    );
    state = {
      foldersScanned: state.foldersScanned + sub.foldersScanned,
      projectsDetected: state.projectsDetected + sub.projectsDetected,
      currentPath: sub.currentPath ?? state.currentPath,
    };
  }

  const fromChildren = state.projectsDetected - childBaseline;
  const weakGitOnly =
    !isScanRoot &&
    sigHere.hasGit &&
    !hasStrongRootSignal(sigHere) &&
    isProjectRootFolder(currentPath) &&
    fromChildren === 0;
  if (weakGitOnly) {
    state = persistDocsPlaybookAtPath(
      currentPath,
      rootPath,
      usedNames,
      seenProjectIds,
      onProgress,
      state,
    );
  }

  return state;
}

export function cancelScan(): void {
  cancelRequested = true;
}

/**
 * Detect and upsert a single project at dirPath (for file watcher).
 * Returns the project if added/updated, null if path is not a project root or on error.
 */
export async function syncSingleProject(
  dirPath: string,
): Promise<Project | null> {
  const currentPath = path.normalize(dirPath).replace(/[/\\]+$/, "");
  if (!currentPath || !fs.existsSync(currentPath)) return null;
  try {
    const stat = fs.statSync(currentPath);
    if (!stat.isDirectory()) return null;
  } catch {
    return null;
  }
  if (!isProjectRootFolder(currentPath)) return null;
  if (isSdkOrSystemPath(currentPath)) return null;

  try {
    let result = await detect(currentPath);
    let persistPath = currentPath;
    if (!result) {
      const sig = getFileSignature(currentPath);
      if (hasStrongRootSignal(sig)) {
        const resolved = await resolveBestDetectionTarget(currentPath, {});
        if (resolved) {
          result = resolved.result;
          persistPath = resolved.projectPath;
        }
      }
    }
    if (!result) return null;

    const settings = getSettings();
    const scanRoot = settings.scanRoots.find((r) => {
      const norm = path.normalize(r.path);
      return persistPath.startsWith(norm + path.sep) || persistPath === norm;
    });
    const rootPathValue = scanRoot
      ? path.normalize(scanRoot.path)
      : path.dirname(persistPath);

    const usedNames = new Set(listProjects().map((p) => p.name));
    const projectHash = hashProject(persistPath);
    const folderName = nameFromPath(persistPath);
    let name = chooseUniqueName(folderName, usedNames);
    name = ensureReadableProjectName(name, persistPath);

    const detectedPort =
      result.suggestedLaunchProfiles[0]?.expectedPorts[0] ?? null;
    const detectedUrl =
      result.suggestedLaunchProfiles[0]?.expectedUrls[0] ?? null;
    let sizeBytes: number | null = null;
    try {
      const s = fs.statSync(persistPath);
      if (s.isDirectory()) sizeBytes = s.size ?? null;
    } catch {
      // ignore
    }

    const { id } = upsertProject({
      name,
      path: persistPath,
      rootPath: rootPathValue,
      projectHash,
      type: result.type,
      framework: result.framework,
      language: result.language,
      configSource: "detected",
      detectedPort,
      detectedUrl,
      sizeBytes,
    });

    const baseProfiles: LaunchProfileInsert[] =
      result.suggestedLaunchProfiles.map((p) => ({
        projectId: id,
        name: p.name,
        kind: p.kind,
        command: p.command,
        args: p.args,
        exePath: p.exePath,
        workingDirectory: p.workingDirectory ?? ".",
        env: p.env ?? {},
        expectedPorts: p.expectedPorts ?? [],
        expectedUrls: p.expectedUrls ?? [],
        isDefault: p.isDefault ?? false,
        source: "detected",
      }));
    const readme = await parseReadmeSetupSection(persistPath);
    const profiles = mergeReadmeLaunchProfileInserts(
      id,
      baseProfiles,
      readme,
    );
    saveDetectedLaunchProfiles(id, profiles);

    return getProject(id);
  } catch (err) {
    logger.warn("syncSingleProject failed for", currentPath, err);
    return null;
  }
}

export async function startScan(): Promise<{
  foldersScanned: number;
  projectsDetected: number;
}> {
  cancelRequested = false;
  const settings = getSettings();
  const roots = settings.scanRoots.filter((r) => r.enabled && r.path);
  const seenProjectIds = new Set<string>();

  let totalFolders = 0;
  let totalProjects = 0;

  const win = getMainWindow();

  const onProgress = (p: ScanProgress) => {
    totalFolders = p.foldersScanned;
    totalProjects = p.projectsDetected;
    if (win && !win.isDestroyed()) {
      win.webContents.send("scan:progress", p);
    }
  };

  // Remove any project that is exactly a scan root path (e.g. E:\ was wrongly added)
  removeProjectsAtPaths(roots.map((r) => r.path));

  // Merge duplicates: same folder must be one project (removes extra "missing" entries)
  removeDuplicateProjectsByPath();

  // Remove projects that are inside SDK/system paths (e.g. Google Cloud SDK)
  const sdkPaths = listProjects()
    .filter((p) => isSdkOrSystemPath(p.path))
    .map((p) => p.path);
  if (sdkPaths.length > 0) {
    removeProjectsAtPaths(sdkPaths);
  }

  // Known projects keep their names, so new ones must avoid them.
  const usedNames = new Set(listProjects().map((p) => p.name));

  for (const root of roots) {
    if (cancelRequested) break;
    const normalized = path.normalize(root.path);
    if (!fs.existsSync(normalized) || !fs.statSync(normalized).isDirectory()) {
      logger.warn("Scan root not found or not a directory:", normalized);
      continue;
    }
    const maxDepth = Math.min(
      MAX_DEPTH_CAP,
      root.maxDepth ?? settings.defaultMaxDepth ?? DEFAULT_MAX_DEPTH,
    );
    const result = await scanDir(
      normalized,
      normalized,
      0,
      maxDepth,
      onProgress,
      seenProjectIds,
      usedNames,
    );
    totalFolders += result.foldersScanned;
    totalProjects += result.projectsDetected;
  }

  updateStatusOfUnseenProjects(
    seenProjectIds,
    cancelRequested ? [] : roots.map((r) => r.path),
  );

  const now = new Date().toISOString();
  const updated = getSettings();
  const updatedRoots = updated.scanRoots.map((r) =>
    roots.some((scanned) => scanned.path === r.path)
      ? { ...r, lastScannedAt: now }
      : r,
  );
  saveSettings({ ...updated, scanRoots: updatedRoots });

  if (win && !win.isDestroyed()) {
    win.webContents.send("scan:progress", {
      foldersScanned: totalFolders,
      projectsDetected: totalProjects,
      currentPath: undefined,
    });
    win.webContents.send("scan:complete", {
      foldersScanned: totalFolders,
      projectsDetected: totalProjects,
    });
    win.webContents.send("inventory:changed", {});
  }

  scheduleBackgroundSetupAnalysis();

  logger.info(
    "Scan complete:",
    totalFolders,
    "folders",
    totalProjects,
    "projects",
  );
  return { foldersScanned: totalFolders, projectsDetected: totalProjects };
}

/**
 * Run setup analysis for projects that have not been analyzed yet (low-priority, after scan).
 * Only analyzes the first 10 eagerly with 200ms gaps so the main thread stays responsive.
 * Defer start by 3 seconds so the window renders first. The rest are analyzed lazily when the user opens them.
 */
function scheduleBackgroundSetupAnalysis(): void {
  const projects = listProjects();
  const toAnalyze = projects
    .filter((p) => getSetupState(p.id) === null)
    .map((p) => p.id)
    .slice(0, 10);
  if (toAnalyze.length === 0) return;

  let index = 0;

  const runNext = async () => {
    if (index >= toAnalyze.length) {
      const win = getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send("setup:needsSetupUpdated");
      }
      return;
    }
    const projectId = toAnalyze[index++];
    if (projectId === undefined) return;
    try {
      const plan = await analyzeSetup(projectId, { skipBlockers: true });
      if (plan)
        persistSetupPlanResult(projectId, planHasFailingRequiredSteps(plan));
    } catch {
      // ignore
    }
    setTimeout(runNext, 200);
  };

  setTimeout(runNext, 3000);
}
