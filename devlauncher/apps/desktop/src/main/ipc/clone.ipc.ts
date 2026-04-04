/**
 * Clone from URL: IPC handlers for validate, fetch-meta, preview, start, cancel, check-existing, pull-latest.
 */

import { ipcMain } from "electron";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { getMainWindow } from "../window.js";
import {
  fetchRepoMeta,
  GitHubApiError,
} from "../services/github-api-service.js";
import {
  cloneRepo,
  resolveDestination,
  getFreeDiskSpace,
} from "../services/git-clone-service.js";
import { buildClonePreview } from "../services/clone-preview-service.js";
import {
  upsertProject,
  saveLaunchProfiles,
  getProjectByGitHubUrl,
  getProject,
  listProjects,
  normalizeGitHubUrl,
  recordProjectOpened,
} from "../services/inventory-service.js";
import {
  getFileSignature,
  resolveBestDetectionTarget,
} from "../services/detector-service.js";
import { hashProject } from "../infra/hash-project.js";
import type { LaunchProfileInsert } from "../services/inventory-service.js";
import { parseReadmeSetupSection } from "../services/setup-analysis-service.js";
import { mergeReadmeLaunchProfileInserts } from "../services/readme-launch-merge.js";
import {
  type FileSignature,
  type ClonePreflight,
  enrichCloneFailureMessage,
  enrichGitPullFailure,
  enrichInvalidGitHubUrl,
  parseGitHubUrl,
} from "@devlauncher/shared";
import { nameFromPath } from "@devlauncher/shared/utils/paths";

const activeClones = new Map<string, { cancel: () => void }>();

function toFriendlyCloneError(err: Error): string {
  const msg = err.message ?? "";
  if (
    msg.includes("ENOENT") ||
    msg.includes("spawn git") ||
    msg.includes("'git' is not recognized")
  ) {
    return "Git is not installed on this machine. Install Git, then try again.";
  }
  if (msg.includes("Repository not found"))
    return "This repository doesn't exist or is private. Check the URL.";
  if (msg.includes("Authentication failed"))
    return "Authentication required. This might be a private repository.";
  if (msg.includes("Could not resolve host"))
    return "Can't reach GitHub. Check your internet connection.";
  if (msg.includes("DESTINATION_EXISTS"))
    return "This project is already cloned. Open it from your project list.";
  if (msg.includes("SSL"))
    return "Secure connection failed. Check your network or proxy settings.";
  return `Clone failed: ${msg.slice(0, 150)}`;
}

function getGitVersion(): string | null {
  try {
    const out = execSync("git --version", {
      encoding: "utf-8",
      timeout: 5000,
      windowsHide: true,
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

async function buildClonePreflight(url: string): Promise<ClonePreflight> {
  const ref = parseGitHubUrl(url);
  const gitVersion = getGitVersion();
  const gitInstalled = gitVersion != null;
  const authMode: ClonePreflight["authMode"] =
    ref?.cloneTransport === "ssh"
      ? "ssh"
      : process.env.GITHUB_TOKEN || process.env.GH_TOKEN
        ? "token"
        : "https";

  if (!ref) {
    return {
      gitInstalled,
      gitVersion,
      githubReachable: false,
      repoAccess: "unknown",
      authLikelyRequired: false,
      authMode,
      canProceed: false,
      error: enrichInvalidGitHubUrl(),
    };
  }

  if (!gitInstalled) {
    return {
      gitInstalled,
      gitVersion,
      githubReachable: true,
      repoAccess: "unknown",
      authLikelyRequired: false,
      authMode,
      canProceed: false,
      error:
        "Git is required to download repositories. Install Git, then click Retry.\n\n" +
        "What to do:\n" +
        "• Install Git for Windows from https://git-scm.com/download/win\n" +
        "• Restart RunMyRepo after installation so the updated PATH is available.\n\n" +
        "This usually reflects the repository's requirements or your machine — not a defect in RunMyRepo itself.",
    };
  }

  try {
    const meta = await fetchRepoMeta(ref.owner, ref.repo);
    return {
      gitInstalled,
      gitVersion,
      githubReachable: true,
      repoAccess: meta.isPrivate ? "private" : "public",
      authLikelyRequired: meta.isPrivate || ref.cloneTransport === "ssh",
      authMode: meta.isPrivate
        ? authMode === "https"
          ? "token"
          : authMode
        : authMode === "https"
          ? "none"
          : authMode,
      canProceed: true,
      error: null,
    };
  } catch (e) {
    const err = e as GitHubApiError;
    if (err.code === "REPO_NOT_FOUND" || err.code === "AUTH_REQUIRED") {
      const sshMayStillWork = ref.cloneTransport === "ssh";
      return {
        gitInstalled,
        gitVersion,
        githubReachable: true,
        repoAccess: "unknown",
        authLikelyRequired: true,
        authMode,
        canProceed: sshMayStillWork,
        error:
          (sshMayStillWork
            ? "GitHub preview could not verify this repository, but SSH clone may still work if your GitHub key is configured locally.\n\n"
            : "This repository is private, missing, or inaccessible with your current GitHub credentials.\n\n") +
          "What to do:\n" +
          "• Public repos do not require a GitHub account.\n" +
          "• Private repos require a GitHub account with access and Git credentials configured on this machine.\n" +
          "• If you use HTTPS, configure a token or Git Credential Manager. If you use SSH, use an SSH GitHub URL and ensure your key is loaded.\n\n" +
          "This usually reflects the repository's requirements or your machine — not a defect in RunMyRepo itself.",
      };
    }
    return {
      gitInstalled,
      gitVersion,
      githubReachable: false,
      repoAccess: "unknown",
      authLikelyRequired: false,
      authMode,
      canProceed: false,
      error: enrichCloneFailureMessage(
        "Can't reach GitHub right now. Check your internet connection and try again.",
      ),
    };
  }
}

export function registerCloneIpc(): void {
  ipcMain.handle(
    "clone:validate-url",
    async (_event, payload: { url: string }) => {
      const ref = parseGitHubUrl(payload.url);
      if (!ref) {
        return { valid: false, error: enrichInvalidGitHubUrl() };
      }
      return { valid: true, repoRef: ref };
    },
  );

  ipcMain.handle(
    "clone:preflight",
    async (_event, payload: { url: string }) => buildClonePreflight(payload.url),
  );

  ipcMain.handle(
    "clone:fetch-meta",
    async (_event, payload: { owner: string; repo: string }) => {
      try {
        const meta = await fetchRepoMeta(payload.owner, payload.repo);
        return meta;
      } catch (e) {
        const err = e as GitHubApiError;
        const res: { error: string; message: string; retryAfter?: number } = {
          error: err.code,
          message: err.message,
        };
        if (err.retryAfter != null) res.retryAfter = err.retryAfter;
        return res;
      }
    },
  );

  ipcMain.handle("clone:getFreeDiskSpace", async (_event, dirPath: string) => {
    return { freeBytes: getFreeDiskSpace(dirPath) };
  });

  ipcMain.handle(
    "clone:preview",
    async (
      _event,
      payload: {
        owner: string;
        repo: string;
        branch?: string;
        subdirectory?: string | null;
      },
    ) => {
      try {
        return await buildClonePreview(
          payload.owner,
          payload.repo,
          payload.branch,
          payload.subdirectory,
        );
      } catch (e) {
        const err = e as GitHubApiError;
        if (err.code === "RATE_LIMITED") {
          const minutes =
            err.retryAfter != null ? Math.ceil(err.retryAfter / 60) : 60;
          throw new Error(
            `GitHub rate limit reached. Try again in ${minutes} minute${minutes !== 1 ? "s" : ""}, or add a GitHub token in Settings for higher limits.`,
          );
        }
        throw new Error(err.message || "Preview failed");
      }
    },
  );

  ipcMain.handle(
    "clone:start",
    async (
      _event,
      payload: {
        /** Git remote URL (typically https://github.com/o/r.git) */
        url: string;
        destination: string;
        shallow: boolean;
        branch?: string | null;
        option: "full_setup" | "clone_only";
        /** Original browser/GitHub URL for tree path / subdirectory (optional) */
        sourceUrl?: string;
      },
    ) => {
      const sessionId = randomUUID();
      const win = getMainWindow();

      const sendProgress = (
        progress: import("@devlauncher/shared").CloneProgress,
      ) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send("clone:progress", { sessionId, progress });
        }
      };

      try {
        sendProgress({
          status: "cloning",
          phase: null,
          percent: 0,
          receivedBytes: 0,
          totalBytes: 0,
          elapsedSeconds: 0,
          error: null,
        });
        const { promise, cancel } = cloneRepo(
          {
            url: payload.url,
            destination: payload.destination,
            shallow: payload.shallow,
            branch: payload.branch ?? null,
          },
          sendProgress,
        );
        activeClones.set(sessionId, { cancel });

        const result = await promise;
        activeClones.delete(sessionId);

        if (!result.success) {
          return {
            success: false,
            error: enrichCloneFailureMessage(result.error ?? "Clone failed"),
          };
        }

        const destPath = result.destination;
        const urlRef = parseGitHubUrl(payload.sourceUrl ?? payload.url);
        const resolvedDetect = await resolveBestDetectionTarget(destPath, {
          preferredSubdirectory: urlRef?.subdirectory ?? null,
        });
        const projectPath = resolvedDetect?.projectPath ?? destPath;
        const resultDetect = resolvedDetect?.result ?? null;

        const projectHash = hashProject(projectPath);
        const usedNames = new Set(listProjects().map((p) => p.name));
        const folderName = nameFromPath(destPath);
        let name = folderName;
        if (usedNames.has(name)) {
          let n = 2;
          while (usedNames.has(`${name}-${n}`)) n++;
          name = `${name}-${n}`;
        }

        // If the repo looks like a docs/playbook-only repository (no common manifests),
        // still add it to the catalog so users can read/open it.
        if (!resultDetect) {
          const sig: FileSignature = getFileSignature(projectPath);
          const hasAnyManifest =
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
            sig.hasGradlew ||
            sig.hasGoMod ||
            sig.hasCargoToml ||
            sig.hasGemfile ||
            sig.hasComposerJson ||
            sig.hasArtisan ||
            sig.hasDockerCompose ||
            sig.hasRoutesRb;

          if (!hasAnyManifest) {
            const { id: projectIdStr } = upsertProject({
              name,
              path: projectPath,
              rootPath: destPath,
              projectHash,
              type: "docs_playbook",
              framework: null,
              language: null,
              configSource: "manual",
              detectedPort: null,
              detectedUrl: null,
              sizeBytes: null,
              githubUrl: normalizeGitHubUrl(payload.url),
            });

            recordProjectOpened(projectIdStr);
            const added = getProject(projectIdStr);
            if (win && !win.isDestroyed() && added) {
              win.webContents.send("inventory:changed", { project: added });
            }

            return {
              success: true,
              projectId: projectIdStr,
              setupTriggered: false,
            };
          }

          return {
            success: false,
            error: enrichCloneFailureMessage(
              "Project could not be detected after clone. This repository may not contain a recognized app manifest (for example package.json), or it may be documentation-only.",
            ),
          };
        }

        const detectedPort =
          resultDetect.suggestedLaunchProfiles[0]?.expectedPorts[0] ?? null;
        const detectedUrl =
          resultDetect.suggestedLaunchProfiles[0]?.expectedUrls[0] ?? null;
        // Don't block on getDirectorySize (slow for large node_modules); UI would stay stuck. Set null; optional background update later.
        const sizeBytes: number | null = null;

        const { id: projectIdStr } = upsertProject({
          name,
          path: projectPath,
          rootPath: destPath,
          projectHash,
          type: resultDetect.type,
          framework: resultDetect.framework,
          language: resultDetect.language,
          configSource: "detected",
          detectedPort,
          detectedUrl,
          sizeBytes,
          githubUrl: normalizeGitHubUrl(payload.url),
        });

        const baseProfiles: LaunchProfileInsert[] =
          resultDetect.suggestedLaunchProfiles.map((p) => ({
            projectId: projectIdStr,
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
        const readme = await parseReadmeSetupSection(projectPath);
        const profiles = mergeReadmeLaunchProfileInserts(
          projectIdStr,
          baseProfiles,
          readme,
        );
        saveLaunchProfiles(projectIdStr, profiles);

        recordProjectOpened(projectIdStr);

        const added = getProject(projectIdStr);
        if (win && !win.isDestroyed() && added) {
          win.webContents.send("inventory:changed", { project: added });
        }

        // Return immediately so the UI can show "Clone complete". Setup plan is computed on demand when renderer calls getPlan().
        if (payload.option === "full_setup") {
          return {
            success: true,
            projectId: projectIdStr,
            setupTriggered: true,
          };
        }

        return {
          success: true,
          projectId: projectIdStr,
        };
      } catch (e) {
        activeClones.delete(sessionId);
        const err = e as Error;
        if (err.message === "DESTINATION_EXISTS") {
          return {
            success: false,
            error: enrichCloneFailureMessage(toFriendlyCloneError(err)),
          };
        }
        return {
          success: false,
          error: enrichCloneFailureMessage(toFriendlyCloneError(err)),
        };
      }
    },
  );

  ipcMain.handle(
    "clone:cancel",
    async (_event, payload: { sessionId: string }) => {
      const entry = activeClones.get(payload.sessionId);
      if (entry) {
        entry.cancel();
        activeClones.delete(payload.sessionId);
        return { cancelled: true };
      }
      return { cancelled: false };
    },
  );

  ipcMain.handle(
    "clone:check-existing",
    async (_event, payload: { githubUrl: string }) => {
      const existing = getProjectByGitHubUrl(payload.githubUrl);
      if (existing) {
        return { exists: true, projectId: existing.id, path: existing.path };
      }
      return { exists: false };
    },
  );

  ipcMain.handle(
    "clone:pull-latest",
    async (_event, payload: { projectId: string }) => {
      const project = getProject(payload.projectId);
      const gitCwd = project?.rootPath?.trim() || project?.path;
      if (!gitCwd) {
        return {
          success: false,
          output: "",
          error: enrichGitPullFailure("Project not found in your catalog."),
        };
      }
      try {
        const output = execSync("git pull", {
          cwd: gitCwd,
          encoding: "utf-8",
          timeout: 60000,
        });
        return { success: true, output: output || "", error: undefined };
      } catch (e) {
        const err = e as { stdout?: string; stderr?: string; message?: string };
        const out = (err.stdout ?? "") + (err.stderr ?? "");
        return {
          success: false,
          output: out,
          error: enrichGitPullFailure(err.message ?? "Git pull failed"),
        };
      }
    },
  );

  ipcMain.handle(
    "clone:resolve-destination",
    async (_event, payload: { basePath?: string; repoName: string }) => {
      const base = payload.basePath?.trim();
      if (!base) return "";
      return resolveDestination(base, payload.repoName);
    },
  );

  ipcMain.handle(
    "clone:destination-exists",
    async (_event, destinationPath: string) => {
      try {
        const stat = fs.statSync(destinationPath);
        return { exists: stat.isDirectory() };
      } catch {
        return { exists: false };
      }
    },
  );
}
