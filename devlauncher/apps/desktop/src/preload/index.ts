import { contextBridge, ipcRenderer } from "electron";

/**
 * Typed IPC API for the renderer. All main-process communication goes through this.
 */
const api = {
  inventory: {
    list: (options?: {
      search?: string;
      type?: string;
      favorite?: boolean;
      sort?: string;
    }) => ipcRenderer.invoke("inventory:list", options),
    get: (id: string) => ipcRenderer.invoke("inventory:get", id),
    launchProfiles: (projectId: string) =>
      ipcRenderer.invoke("inventory:launchProfiles", projectId),
    updateLaunchProfileCommand: (
      projectId: string,
      launchProfileId: string,
      command: string | null,
    ) =>
      ipcRenderer.invoke(
        "inventory:updateLaunchProfileCommand",
        projectId,
        launchProfileId,
        command,
      ),
    updateUserFields: (
      id: string,
      updates: {
        favorite?: boolean;
        hidden?: boolean;
        archived?: boolean;
        notes?: string;
        tags?: string[];
        name?: string;
      },
    ) => ipcRenderer.invoke("inventory:updateUserFields", id, updates),
    recordOpened: (id: string) =>
      ipcRenderer.invoke("inventory:recordOpened", id),
    getProjectSummary: (projectId: string) =>
      ipcRenderer.invoke("inventory:getProjectSummary", projectId),
    getSourceUrl: (projectId: string) =>
      ipcRenderer.invoke("inventory:getSourceUrl", projectId) as Promise<{
        catalogUrl: string | null;
        gitRemoteUrl: string | null;
        displayUrl: string | null;
        remoteDiffersFromCatalog: boolean;
      }>,
    onCatalogChanged: (
      callback: (data: {
        project?: import("@devlauncher/shared").Project;
        missingPath?: string;
      }) => void,
    ) => {
      const handler = (_: unknown, data: unknown) =>
        callback(data as Parameters<typeof callback>[0]);
      ipcRenderer.on("inventory:changed", handler);
      return () => ipcRenderer.removeListener("inventory:changed", handler);
    },
  },
  launch: {
    start: (projectId: string, launchProfileId: string) =>
      ipcRenderer.invoke("launch:start", projectId, launchProfileId),
    startHyperframesSample: (projectId: string) =>
      ipcRenderer.invoke("launch:startHyperframesSample", projectId),
    resolvePortConflict: (
      projectId: string,
      launchProfileId: string,
      resolution: "kill" | "nextPort",
      portConflict: { port: number; pid: number | null },
    ) =>
      ipcRenderer.invoke(
        "launch:resolvePortConflict",
        projectId,
        launchProfileId,
        resolution,
        portConflict,
      ),
    stop: (instanceId: string) => ipcRenderer.invoke("launch:stop", instanceId),
    listRunning: () => ipcRenderer.invoke("launch:listRunning"),
    listAll: () => ipcRenderer.invoke("launch:listAll"),
    onState: (
      callback: (
        running: Array<{
          id: string;
          projectId: string;
          status: string;
          readyUrls: string[];
        }>,
      ) => void,
    ) => {
      const handler = (_: unknown, data: unknown) =>
        callback(data as Parameters<typeof callback>[0]);
      ipcRenderer.on("launch:state", handler);
      return () => ipcRenderer.removeListener("launch:state", handler);
    },
    openUrl: (url: string) => ipcRenderer.invoke("launch:openUrl", url),
    openFolder: (folderPath: string) =>
      ipcRenderer.invoke("launch:openFolder", folderPath),
    openInVSCode: (folderPath: string) =>
      ipcRenderer.invoke("launch:openInVSCode", folderPath),
    openInTerminal: (folderPath: string) =>
      ipcRenderer.invoke("launch:openInTerminal", folderPath),
    resumeProject: (projectId: string) =>
      ipcRenderer.invoke("launch:resumeProject", projectId),
    getLastSession: (projectId: string) =>
      ipcRenderer.invoke("launch:getLastSession", projectId),
    getLastSessions: (projectIds: string[]) =>
      ipcRenderer.invoke("launch:getLastSessions", projectIds),
    getProjectIdsWithErrorSession: () =>
      ipcRenderer.invoke("launch:getProjectIdsWithErrorSession"),
    onProcessExited: (
      callback: (data: {
        projectId: string;
        projectName: string;
        exitCode: number;
        instanceId: string;
        rootCauseHint?: import("@devlauncher/shared").RootCauseHint;
      }) => void,
    ) => {
      const handler = (_: unknown, data: unknown) =>
        callback(data as Parameters<typeof callback>[0]);
      ipcRenderer.on("launch:processExited", handler);
      return () => ipcRenderer.removeListener("launch:processExited", handler);
    },
    onReadmeFallback: (
      callback: (data: {
        projectId: string;
        message: string;
        profileName: string;
      }) => void,
    ) => {
      const handler = (_: unknown, data: unknown) =>
        callback(data as Parameters<typeof callback>[0]);
      ipcRenderer.on("launch:readmeFallback", handler);
      return () => ipcRenderer.removeListener("launch:readmeFallback", handler);
    },
  },
  settings: {
    get: () => ipcRenderer.invoke("settings:get"),
    save: (settings: Parameters<typeof ipcRenderer.invoke>[1]) =>
      ipcRenderer.invoke("settings:save", settings),
  },
  scanRoots: {
    list: () => ipcRenderer.invoke("scan-roots:list"),
    remove: (rootPath: string) =>
      ipcRenderer.invoke("scan-roots:remove", rootPath),
  },
  dialog: {
    showOpenDirectory: (opts?: { title?: string }) =>
      ipcRenderer.invoke("dialog:showOpenDirectory", opts),
    showMessageBox: (opts: {
      type?: "none" | "info" | "error" | "question" | "warning";
      title?: string;
      message: string;
      detail?: string;
      buttons?: string[];
      defaultId?: number;
      cancelId?: number;
    }) => ipcRenderer.invoke("dialog:showMessageBox", opts) as Promise<{ response: number }>,
  },
  app: {
    getInfo: () => ipcRenderer.invoke("app:getInfo"),
    checkGit: () =>
      ipcRenderer.invoke("app:checkGit") as Promise<{
        available: boolean;
        version: string | null;
      }>,
    setWindowTitle: (title: string) =>
      ipcRenderer.invoke("app:setWindowTitle", title),
    openDataFolder: () => ipcRenderer.invoke("app:openDataFolder"),
    clearProjectCatalog: () => ipcRenderer.invoke("app:clearProjectCatalog"),
    resetAll: () => ipcRenderer.invoke("app:resetAll"),
    checkUpdates: () => ipcRenderer.invoke("app:checkUpdates"),
    clearCache: () => ipcRenderer.invoke("app:clearCache"),
    getCacheStats: () =>
      ipcRenderer.invoke("app:getCacheStats") as Promise<{
        total: number;
        byType: Record<string, number>;
      }>,
    resolveCargoExe: () =>
      ipcRenderer.invoke("app:resolveCargoExe") as Promise<{
        cargoExe: string | null;
        source: "registry" | "override" | "known-dir" | "none";
        cargoHome?: string;
        rustupHome?: string;
      }>,
  },
  cache: {
    clear: () =>
      ipcRenderer.invoke("cache:clear") as Promise<{ success: boolean }>,
    stats: () =>
      ipcRenderer.invoke("cache:stats") as Promise<{
        total: number;
        byType: Record<string, number>;
      }>,
  },
  scan: {
    start: () => ipcRenderer.invoke("scan:start"),
    cancel: () => ipcRenderer.invoke("scan:cancel"),
    onProgress: (
      callback: (data: {
        foldersScanned: number;
        projectsDetected: number;
        currentPath?: string;
      }) => void,
    ) => {
      const handler = (
        _: unknown,
        data: Parameters<Parameters<typeof ipcRenderer.on>[1]>[1],
      ) => callback(data as Parameters<typeof callback>[0]);
      ipcRenderer.on("scan:progress", handler);
      return () => ipcRenderer.removeListener("scan:progress", handler);
    },
    onProject: (callback: (project: unknown) => void) => {
      const handler = (_: unknown, project: unknown) => callback(project);
      ipcRenderer.on("scan:project", handler);
      return () => ipcRenderer.removeListener("scan:project", handler);
    },
    onComplete: (
      callback: (data: {
        foldersScanned: number;
        projectsDetected: number;
      }) => void,
    ) => {
      const handler = (_: unknown, data: unknown) =>
        callback(data as Parameters<typeof callback>[0]);
      ipcRenderer.on("scan:complete", handler);
      return () => ipcRenderer.removeListener("scan:complete", handler);
    },
  },
  logs: {
    tail: (instanceId: string, lines?: number) =>
      ipcRenderer.invoke("logs:tail", instanceId, lines),
    path: (instanceId: string) => ipcRenderer.invoke("logs:path", instanceId),
    clear: (instanceId: string) => ipcRenderer.invoke("logs:clear", instanceId),
  },
  health: {
    getProjectHealth: (projectId: string) =>
      ipcRenderer.invoke("health:getProjectHealth", projectId),
    getHealthForProjects: (projectIds: string[]) =>
      ipcRenderer.invoke("health:getHealthForProjects", projectIds),
    check: (projectId: string) => ipcRenderer.invoke("health:check", projectId),
    fix: (projectId: string, fixAction: string) =>
      ipcRenderer.invoke("health:fix", projectId, fixAction),
    getCachedForDashboard: () =>
      ipcRenderer.invoke("health:getCachedForDashboard"),
  },
  agent: {
    detectHosts: () => ipcRenderer.invoke("agent:detectHosts"),
    previewRepo: (url: string) => ipcRenderer.invoke("agent:previewRepo", url),
    getTrust: (projectId: string) =>
      ipcRenderer.invoke("agent:getTrust", projectId),
    setTrust: (projectId: string, trusted: boolean) =>
      ipcRenderer.invoke("agent:setTrust", projectId, trusted),
    verify: (projectId: string) =>
      ipcRenderer.invoke("agent:verify", projectId),
    apply: (projectId: string, mode: "preview" | "safe" | "trusted") =>
      ipcRenderer.invoke("agent:apply", projectId, mode),
  },
  setup: {
    getPlan: (projectId: string) =>
      ipcRenderer.invoke("setup:getPlan", projectId),
    getNeedsSetupIds: () =>
      ipcRenderer.invoke("setup:getNeedsSetupIds") as Promise<string[]>,
    getInstallInProgressIds: () =>
      ipcRenderer.invoke("setup:getInstallInProgressIds") as Promise<string[]>,
    getState: (projectId: string) =>
      ipcRenderer.invoke("setup:getState", projectId),
    runAutomatedStep: (projectId: string, stepId: string) =>
      ipcRenderer.invoke("setup:runAutomatedStep", projectId, stepId),
    cancelStep: (projectId: string, stepId: string) =>
      ipcRenderer.invoke("setup:cancelStep", projectId, stepId),
    runPrerequisiteInstall: (projectId: string, stepId: string) =>
      ipcRenderer.invoke("setup:runPrerequisiteInstall", projectId, stepId),
    recheckPrerequisites: (projectId: string) =>
      ipcRenderer.invoke("setup:recheckPrerequisites", projectId),
    reanalyzeProject: (projectId: string) =>
      ipcRenderer.invoke("setup:reanalyzeProject", projectId),
    resetProjectSetup: (projectId: string) =>
      ipcRenderer.invoke("setup:resetProjectSetup", projectId),
    updateEnvVar: (projectId: string, key: string, value: string) =>
      ipcRenderer.invoke("setup:updateEnvVar", projectId, key, value),
    generateSecret: () => ipcRenderer.invoke("setup:generateSecret"),
    dismissComplete: (projectId: string) =>
      ipcRenderer.invoke("setup:dismissComplete", projectId),
    setStatus: (
      projectId: string,
      status: "needs_setup" | "in_progress" | "complete",
    ) => ipcRenderer.invoke("setup:setStatus", projectId, status),
    onStepProgress: (
      callback: (data: import("@devlauncher/shared").StepProgressEvent) => void,
    ) => {
      const handler = (_: unknown, data: unknown) =>
        callback(data as import("@devlauncher/shared").StepProgressEvent);
      ipcRenderer.on("setup:stepProgress", handler);
      return () => ipcRenderer.removeListener("setup:stepProgress", handler);
    },
  },
  clone: {
    validateUrl: (url: string) =>
      ipcRenderer.invoke("clone:validate-url", { url }) as Promise<{
        valid: boolean;
        repoRef?: import("@devlauncher/shared").GitHubRepoRef;
        error?: string;
      }>,
    preflight: (url: string) =>
      ipcRenderer.invoke("clone:preflight", { url }) as Promise<
        import("@devlauncher/shared").ClonePreflight
      >,
    fetchMeta: (owner: string, repo: string) =>
      ipcRenderer.invoke("clone:fetch-meta", { owner, repo }) as Promise<
        | import("@devlauncher/shared").GitHubRepoMeta
        | { error: string; message: string; retryAfter?: number }
      >,
    preview: (
      owner: string,
      repo: string,
      branch?: string,
      subdirectory?: string | null,
    ) =>
      ipcRenderer.invoke("clone:preview", {
        owner,
        repo,
        branch,
        subdirectory,
      }) as Promise<import("@devlauncher/shared").ClonePreview>,
    start: (options: {
      url: string;
      destination: string;
      shallow: boolean;
      branch?: string | null;
      option: "full_setup" | "clone_only";
      sourceUrl?: string;
    }) =>
      ipcRenderer.invoke("clone:start", options) as Promise<{
        success: boolean;
        projectId?: string;
        setupTriggered?: boolean;
        error?: string;
      }>,
    cancel: (sessionId: string) =>
      ipcRenderer.invoke("clone:cancel", { sessionId }) as Promise<{
        cancelled: boolean;
      }>,
    checkExisting: (githubUrl: string) =>
      ipcRenderer.invoke("clone:check-existing", { githubUrl }) as Promise<{
        exists: boolean;
        projectId?: string;
        path?: string;
      }>,
    pullLatest: (projectId: string) =>
      ipcRenderer.invoke("clone:pull-latest", { projectId }) as Promise<{
        success: boolean;
        output: string;
        error?: string;
      }>,
    resolveDestination: (repoName: string, basePath?: string) =>
      ipcRenderer.invoke("clone:resolve-destination", {
        repoName,
        basePath,
      }) as Promise<string>,
    destinationExists: (destinationPath: string) =>
      ipcRenderer.invoke(
        "clone:destination-exists",
        destinationPath,
      ) as Promise<{ exists: boolean }>,
    getFreeDiskSpace: (dirPath: string) =>
      ipcRenderer.invoke("clone:getFreeDiskSpace", dirPath) as Promise<{
        freeBytes: number;
      }>,
    onProgress: (
      callback: (data: {
        sessionId: string;
        progress: import("@devlauncher/shared").CloneProgress;
      }) => void,
    ) => {
      const handler = (_: unknown, data: unknown) =>
        callback(
          data as {
            sessionId: string;
            progress: import("@devlauncher/shared").CloneProgress;
          },
        );
      ipcRenderer.on("clone:progress", handler);
    },
    offProgress: () => {
      ipcRenderer.removeAllListeners("clone:progress");
    },
    onOpenFromProtocol: (callback: (data: { url: string }) => void) => {
      const handler = (_: unknown, data: unknown) =>
        callback(data as { url: string });
      ipcRenderer.on("clone:openFromProtocol", handler);
      return () =>
        ipcRenderer.removeListener("clone:openFromProtocol", handler);
    },
  },
};

contextBridge.exposeInMainWorld("devlauncher", api);

ipcRenderer.on("setup:needsSetupUpdated", () => {
  window.dispatchEvent(new CustomEvent("setup-updated"));
});

export type PreloadApi = typeof api;
