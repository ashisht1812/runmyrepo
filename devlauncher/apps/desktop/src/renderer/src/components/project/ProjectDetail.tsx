import { useEffect, useState, useCallback, useRef } from "react";
import {
  enrichSetupBlockedLaunchError,
  getActiveBlockerWarnings,
  getLaunchBlockedReason,
  resolveRunningInstanceRuntimeMode,
  type Project,
  type LaunchProfile,
  type RunningInstance,
  type RunningInstanceRuntimeMode,
  type ProjectHealth,
  type SetupPlan,
  type BlockerStep,
  type HealthCheckIssue,
} from "@devlauncher/shared";
import {
  getProjectDisplayName,
  truncateWithEllipsis,
  relativeTime,
} from "../../lib/utils";
import { getPlainEnglishExplanation } from "../../lib/plain-english-explanation";
import { showLaunchError } from "../../lib/launch-error-toast";
import { useAdaptivePollMs } from "../../lib/use-adaptive-poll-ms";
import { SetupPanel } from "./SetupPanel";
import { AgentSetupPanel } from "./AgentSetupPanel";

const LOG_POLL_MS_VISIBLE = 1200;
const LOG_POLL_MS_HIDDEN = 4500;
const HEALTH_POLL_VISIBLE_MS = 30_000;
const HEALTH_POLL_HIDDEN_MS = 120_000;
const ERROR_LINE_REGEX =
  /error|Error|ERROR|failed|Failed|FAILED|exception|Exception|EXCEPTION|EADDRINUSE|ECONNREFUSED/i;

interface ProjectDetailProps {
  projectId: string | null;
  onClose?: () => void;
}

const TYPE_LABELS: Record<string, string> = {
  node_web_app: "Node Web",
  node_api: "Node API",
  python_web_app: "Python Web",
  python_web_ui: "Python UI",
  dotnet_web_app: ".NET Web",
  dotnet_desktop_app: ".NET Desktop",
  java_web_app: "Java Web",
  java_api: "Java API",
  go_web_app: "Go Web",
  go_cli: "Go CLI",
  rust_web_app: "Rust Web",
  rust_cli: "Rust CLI",
  docker_compose: "Docker",
  ruby_web_app: "Ruby Web",
  php_web_app: "PHP Web",
  generic_desktop_app: "Desktop",
  docs_playbook: "Docs / Playbook",
  unknown: "Unknown",
};

const RUNTIME_LABELS: Record<RunningInstanceRuntimeMode, string> = {
  http: "Web",
  process: "Process",
  task: "Task",
};

/** One-line description from project metadata when README summary is missing or poor. */
function generatedDescription(project: Project): string {
  const typeLabel = TYPE_LABELS[project.type] ?? project.type;
  const parts = [typeLabel];
  if (project.framework) parts.push(project.framework);
  return parts.join(" · ");
}

export function ProjectDetail({ projectId, onClose }: ProjectDetailProps) {
  const logPollMs = useAdaptivePollMs(LOG_POLL_MS_VISIBLE, LOG_POLL_MS_HIDDEN);
  const healthPollMs = useAdaptivePollMs(
    HEALTH_POLL_VISIBLE_MS,
    HEALTH_POLL_HIDDEN_MS,
  );
  const [project, setProject] = useState<Project | null>(null);
  const [launchProfiles, setLaunchProfiles] = useState<LaunchProfile[]>([]);
  const [selectedLaunchProfileId, setSelectedLaunchProfileId] = useState<
    string | null
  >(null);
  const [runningInstances, setRunningInstances] = useState<RunningInstance[]>(
    [],
  );
  const [launching, setLaunching] = useState(false);
  const [startingHyperframesSample, setStartingHyperframesSample] =
    useState(false);
  const [startedInstanceId, setStartedInstanceId] = useState<string | null>(
    null,
  );
  const [portConflict, setPortConflict] = useState<{
    port: number;
    pid: number | null;
  } | null>(null);
  const [blockerLaunchPrompt, setBlockerLaunchPrompt] = useState<{
    blockers: BlockerStep[];
    resolve: (proceed: boolean) => void;
  } | null>(null);
  const [projectHealth, setProjectHealth] = useState<ProjectHealth | null>(
    null,
  );
  const [summary, setSummary] = useState<{
    title: string | null;
    description: string | null;
  }>({ title: null, description: null });
  const [lastSession, setLastSession] = useState<{
    lastPort: number | null;
    lastStatus: string;
  } | null>(null);
  const [editingCommand, setEditingCommand] = useState(false);
  const [editCommandValue, setEditCommandValue] = useState("");
  const [detailTab, setDetailTab] = useState<
    "logs" | "dependencies" | "scripts" | "config"
  >("logs");
  const [setupPlan, setSetupPlan] = useState<SetupPlan | null>(null);
  /** When true, show full setup checklist even if all steps pass (e.g. redo install after a failed run). */
  const [setupChecklistOpen, setSetupChecklistOpen] = useState(false);
  const [setupCompleteDismissed, setSetupCompleteDismissed] = useState(false);
  const [healthCheckIssues, setHealthCheckIssues] = useState<
    HealthCheckIssue[]
  >([]);
  const [fixingAction, setFixingAction] = useState<string | null>(null);
  const [editorToast, setEditorToast] = useState<string | null>(null);
  const [readmeFallbackTrail, setReadmeFallbackTrail] = useState<string[]>([]);
  const [openInSystemBrowser, setOpenInSystemBrowser] = useState(true);
  const [editingName, setEditingName] = useState(false);
  const [editNameValue, setEditNameValue] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [sourceUrlInfo, setSourceUrlInfo] = useState<{
    catalogUrl: string | null;
    gitRemoteUrl: string | null;
    displayUrl: string | null;
    remoteDiffersFromCatalog: boolean;
  } | null>(null);

  const defaultProfile =
    launchProfiles.find((p) => p.isDefault) ?? launchProfiles[0];
  const activeProfile =
    launchProfiles.find((p) => p.id === selectedLaunchProfileId) ??
    defaultProfile ??
    null;
  const expectedPorts = activeProfile?.expectedPorts ?? [];
  const instancesForProject = runningInstances.filter(
    (r) => r.projectId === projectId,
  );
  const instanceForProject =
    instancesForProject.length === 0
      ? undefined
      : [...instancesForProject].sort(
          (a, b) =>
            new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
        )[0];
  const runningForProject =
    instanceForProject &&
    (instanceForProject.status === "running" ||
      instanceForProject.status === "starting")
      ? instanceForProject
      : null;
  const mainUrl =
    runningForProject?.readyUrls?.[0] ??
    instanceForProject?.readyUrls?.[0] ??
    null;
  const [logTail, setLogTail] = useState("");
  const logContainerRef = useRef<HTMLDivElement>(null);
  const instanceIdForLogs =
    startedInstanceId ??
    instancesForProject.find(
      (i) => i.status === "starting" || i.status === "running",
    )?.id ??
    (panelState === "error" || isStoppedOrFailed
      ? instanceForProject?.id
      : null);
  const runningReadyUrl = runningForProject?.readyUrls?.[0];
  const isStoppedOrFailed =
    instanceForProject &&
    (instanceForProject.status === "stopped" ||
      instanceForProject.status === "failed");
  const isErrorState =
    instanceForProject &&
    (instanceForProject.status === "failed" ||
      (instanceForProject.status === "stopped" &&
        (instanceForProject.lastError != null ||
          (instanceForProject.exitCode != null &&
            instanceForProject.exitCode !== 0))));
  const panelState: "idle" | "starting" | "running" | "error" =
    runningForProject?.status === "running"
      ? "running"
      : runningForProject?.status === "starting" || launching
        ? "starting"
        : isErrorState
          ? "error"
          : "idle";

  const classification = setupPlan?.classification ?? null;
  const runBlockedByClassification = classification?.type === "library";
  const workspaceGuidance =
    classification &&
    (classification.type === "monorepo" ||
      Boolean(classification.monorepoStructure));
  const setupLaunchBlockedReason = setupPlan
    ? getLaunchBlockedReason(setupPlan)
    : null;
  const readmeWorkflowText = [
    setupPlan?.readmeInstructions?.runCommand,
    ...(setupPlan?.readmeInstructions?.runSectionCommands ?? []),
    ...(setupPlan?.readmeInstructions?.steps ?? []),
    setupPlan?.readmeInstructions?.rawExcerpt,
  ]
    .filter((cmd): cmd is string => Boolean(cmd))
    .join("\n")
    .toLowerCase();
  const showHyperframesSampleWorkflow =
    /\bhyperframes\s+init\b/.test(readmeWorkflowText) &&
    /\bhyperframes\s+preview\b/.test(readmeWorkflowText);

  const refreshRunning = useCallback(async () => {
    const list = await window.devlauncher.launch.listAll();
    setRunningInstances(list);
  }, []);

  useEffect(() => {
    setBlockerLaunchPrompt((prev) => {
      prev?.resolve(false);
      return null;
    });
    setStartedInstanceId(null);
    setPortConflict(null);
    setReadmeFallbackTrail([]);
    setSetupChecklistOpen(false);
    setSourceUrlInfo(null);
    setSetupCompleteDismissed(false);
  }, [projectId]);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void window.devlauncher.inventory.getSourceUrl(projectId).then((info) => {
      if (!cancelled) setSourceUrlInfo(info);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    void window.devlauncher?.settings.get().then((s) => {
      if (s && typeof s === "object" && "openInSystemBrowser" in s) {
        setOpenInSystemBrowser(
          Boolean((s as { openInSystemBrowser?: boolean }).openInSystemBrowser),
        );
      }
    });
  }, [projectId]);

  const handleRunRef = useRef<(() => Promise<void>) | null>(null);
  const handleStopRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
      const target = e.target as HTMLElement;
      if (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT"
      )
        return;
      e.preventDefault();
      if (!projectId || !project) return;
      if (runningForProject) {
        void handleStopRef.current?.();
      } else if (
        activeProfile &&
        !launching &&
        project.status !== "missing" &&
        !portConflict &&
        !setupLaunchBlockedReason &&
        !runBlockedByClassification
      ) {
        void handleRunRef.current?.();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    projectId,
    project,
    activeProfile,
    launching,
    runningForProject,
    portConflict,
    setupLaunchBlockedReason,
    runBlockedByClassification,
  ]);

  useEffect(() => {
    if (!projectId) {
      setProject(null);
      setLaunchProfiles([]);
      setSelectedLaunchProfileId(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const p = await window.devlauncher.inventory.get(projectId);
      if (cancelled) return;
      setProject(p);
      if (p) {
        const profiles = await window.devlauncher.inventory.launchProfiles(
          p.id,
        );
        if (!cancelled) {
          setLaunchProfiles(profiles);
          setSelectedLaunchProfileId((prev) => {
            if (prev && profiles.some((x) => x.id === prev)) return prev;
            const d = profiles.find((x) => x.isDefault) ?? profiles[0] ?? null;
            return d?.id ?? null;
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    void refreshRunning();
    const unsub = window.devlauncher.launch.onState((list) => {
      setRunningInstances(list);
    });
    return unsub;
  }, [refreshRunning]);

  useEffect(() => {
    const unsub = window.devlauncher.launch.onReadmeFallback((data) => {
      if (data.projectId !== projectId) return;
      setEditorToast(data.message);
      setReadmeFallbackTrail((prev) => [...prev, data.message]);
    });
    return unsub;
  }, [projectId]);

  useEffect(() => {
    if (!instanceIdForLogs) {
      setLogTail("");
      return;
    }
    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      const tail = await window.devlauncher.logs.tail(instanceIdForLogs, 300);
      if (!cancelled) setLogTail(tail);
    };
    void poll();
    const t = setInterval(poll, logPollMs);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [instanceIdForLogs, logPollMs]);

  useEffect(() => {
    if (!logTail || !logContainerRef.current) return;
    logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
  }, [logTail]);

  useEffect(() => {
    if (!projectId) {
      setProjectHealth(null);
      setSummary({ title: null, description: null });
      setLastSession(null);
      return;
    }
    let cancelled = false;
    void window.devlauncher.health.getProjectHealth(projectId).then((h) => {
      if (!cancelled) setProjectHealth(h ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void window.devlauncher.inventory.getProjectSummary(projectId).then((s) => {
      if (!cancelled) setSummary(s);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void window.devlauncher.launch.getLastSession(projectId).then((s) => {
      if (!cancelled && s) {
        setLastSession({ lastPort: s.lastPort, lastStatus: s.lastStatus });
      } else if (!cancelled) {
        setLastSession(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // Refetch last session when running instance URL changes (e.g. Vite picked port 3005 instead of 3000) so "Last port" and session stay in sync
  useEffect(() => {
    if (!projectId || !runningReadyUrl) return;
    let cancelled = false;
    void window.devlauncher.launch.getLastSession(projectId).then((s) => {
      if (!cancelled && s) {
        setLastSession({ lastPort: s.lastPort, lastStatus: s.lastStatus });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, runningReadyUrl]);

  useEffect(() => {
    if (!projectId) {
      setSetupPlan(null);
      return;
    }
    let cancelled = false;
    void window.devlauncher.setup.getPlan(projectId).then((p) => {
      if (!cancelled) setSetupPlan(p);
    });
    void window.devlauncher.setup.getState(projectId).then((s) => {
      if (!cancelled) setSetupCompleteDismissed(!!s?.setupCompleteDismissedAt);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const refreshHealthCheck = useCallback(async () => {
    if (!projectId) return;
    const issues = await window.devlauncher.health.check(projectId);
    setHealthCheckIssues(issues);
  }, [projectId]);

  useEffect(() => {
    if (!projectId) {
      setHealthCheckIssues([]);
      return;
    }
    const plan = setupPlan;
    const inSetupMode = plan && plan.steps.some((s) => s.status === "fail");
    if (inSetupMode) {
      setHealthCheckIssues([]);
      return;
    }
    void refreshHealthCheck();
    const t = setInterval(refreshHealthCheck, healthPollMs);
    return () => clearInterval(t);
  }, [projectId, setupPlan, refreshHealthCheck, healthPollMs]);

  const refreshSetupPlan = useCallback(async () => {
    if (!projectId) return;
    const p = await window.devlauncher.setup.getPlan(projectId);
    setSetupPlan(p);
  }, [projectId]);

  const updateUserFields = async (
    updates: Partial<Pick<Project, "favorite" | "notes" | "tags">>,
  ) => {
    if (!project) return;
    const updated = await window.devlauncher.inventory.updateUserFields(
      project.id,
      updates,
    );
    if (updated) setProject(updated);
  };

  const toggleFavorite = async () => {
    if (!project) return;
    await updateUserFields({ favorite: !project.favorite });
  };

  const saveLaunchCommand = async () => {
    if (!activeProfile || !projectId) return;
    const trimmed = editCommandValue.trim();
    await window.devlauncher.inventory.updateLaunchProfileCommand(
      projectId,
      activeProfile.id,
      trimmed || null,
    );
    const profiles =
      await window.devlauncher.inventory.launchProfiles(projectId);
    setLaunchProfiles(profiles);
    setEditingCommand(false);
  };

  const doStart = async () => {
    if (!project || !activeProfile || launching) return;
    const freshPlan = await window.devlauncher.setup.getPlan(project.id);
    setSetupPlan(freshPlan);
    const blockReason = freshPlan ? getLaunchBlockedReason(freshPlan) : null;
    if (blockReason) {
      setEditorToast(enrichSetupBlockedLaunchError(blockReason));
      setTimeout(() => setEditorToast(null), 12_000);
      return;
    }
    const freshClassification = freshPlan?.classification ?? null;
    if (freshClassification?.type === "library") {
      setEditorToast(
        freshClassification.suggestion ??
          "This repo is not a runnable app. Browse the source or examples instead.",
      );
      setTimeout(() => setEditorToast(null), 12_000);
      return;
    }
    const blockers = freshPlan ? getActiveBlockerWarnings(freshPlan) : [];
    if (blockers.length > 0) {
      const proceed = await new Promise<boolean>((resolve) => {
        setBlockerLaunchPrompt({ blockers, resolve });
      });
      setBlockerLaunchPrompt(null);
      if (!proceed) return;
    }
    if (project.id !== projectId) return;
    setLaunching(true);
    setStartedInstanceId(null);
    setPortConflict(null);
    try {
      const result = await window.devlauncher.launch.start(
        project.id,
        activeProfile.id,
      );
      if (result == null) {
        showLaunchError(
          "Launch did not start. Check the Launch command and try again.",
        );
        return;
      }
      if ("instanceId" in result) {
        setStartedInstanceId(result.instanceId);
        await refreshRunning();
      } else if ("portConflict" in result) {
        setPortConflict(result.portConflict);
      } else if ("error" in result) {
        showLaunchError(result.error);
      }
    } finally {
      setLaunching(false);
    }
  };

  const handleRun = async () => {
    if (!project || launching) return;
    if (!activeProfile) {
      setEditorToast(
        "No launch command is configured. Open the Launch section below and pick or add a command, or re-scan the project.",
      );
      setTimeout(() => setEditorToast(null), 12_000);
      return;
    }
    await doStart();
  };

  const handleResolvePortConflict = async (resolution: "kill" | "nextPort") => {
    if (!project || !activeProfile || !portConflict) return;
    setLaunching(true);
    try {
      const result = await window.devlauncher.launch.resolvePortConflict(
        project.id,
        activeProfile.id,
        resolution,
        portConflict,
      );
      if (result == null) {
        setPortConflict(null);
        return;
      }
      if ("instanceId" in result) {
        setPortConflict(null);
        setStartedInstanceId(result.instanceId);
        await refreshRunning();
      } else if ("portConflict" in result) {
        setPortConflict(result.portConflict);
      } else if ("error" in result) {
        showLaunchError(result.error);
      }
    } finally {
      setLaunching(false);
    }
  };

  const handleStartHyperframesSample = async () => {
    if (
      !project ||
      startingHyperframesSample ||
      launching ||
      !!setupLaunchBlockedReason ||
      !!portConflict
    ) {
      return;
    }
    const freshPlan = await window.devlauncher.setup.getPlan(project.id);
    setSetupPlan(freshPlan);
    const blockReason = freshPlan ? getLaunchBlockedReason(freshPlan) : null;
    if (blockReason) {
      setEditorToast(enrichSetupBlockedLaunchError(blockReason));
      setTimeout(() => setEditorToast(null), 12_000);
      return;
    }
    const freshClassification = freshPlan?.classification ?? null;
    if (freshClassification?.type === "library") {
      setEditorToast(
        freshClassification.suggestion ??
          "This repo is not a runnable app. Browse the source or examples instead.",
      );
      setTimeout(() => setEditorToast(null), 12_000);
      return;
    }
    const { response } = await window.devlauncher.dialog.showMessageBox({
      type: "question",
      title: "Create HyperFrames sample project?",
      message: "Create a sample HyperFrames project and launch its preview?",
      detail:
        "runmyrepo will create runmyrepo-sample-video inside this cloned repo, add a preview launch profile, then run npx hyperframes preview --no-open.",
      buttons: ["Create and preview", "Cancel"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return;

    setStartingHyperframesSample(true);
    setLaunching(true);
    setStartedInstanceId(null);
    setPortConflict(null);
    try {
      const result = await window.devlauncher.launch.startHyperframesSample(
        project.id,
      );
      const profiles = await window.devlauncher.inventory.launchProfiles(
        project.id,
      );
      setLaunchProfiles(profiles);
      const sampleProfile = profiles.find(
        (profile) =>
          profile.workingDirectory === "runmyrepo-sample-video" &&
          profile.args.join(" ").includes("hyperframes"),
      );
      if (sampleProfile) setSelectedLaunchProfileId(sampleProfile.id);
      if (result == null) {
        showLaunchError(
          "HyperFrames preview did not start. Check the Launch command and try again.",
        );
        return;
      }
      if ("instanceId" in result) {
        setStartedInstanceId(result.instanceId);
        await refreshRunning();
      } else if ("portConflict" in result) {
        setPortConflict(result.portConflict);
      } else if ("error" in result) {
        showLaunchError(result.error);
      }
    } finally {
      setLaunching(false);
      setStartingHyperframesSample(false);
    }
  };

  const handleStop = async () => {
    if (runningForProject)
      await window.devlauncher.launch.stop(runningForProject.id);
    await refreshRunning();
  };

  handleRunRef.current = handleRun;
  handleStopRef.current = handleStop;

  const handleOpenUrl = () => {
    if (mainUrl) void window.devlauncher.launch.openUrl(mainUrl);
  };

  const handleOpenInEditor = useCallback(async () => {
    if (!project?.path) return;
    const result = await window.devlauncher.launch.openInVSCode(project.path);
    if (result?.openedInEditor === false) {
      setEditorToast(
        "VS Code or Cursor not found. The project folder was opened in File Explorer.",
      );
      setTimeout(() => setEditorToast(null), 5000);
    }
  }, [project?.path]);

  const displayNameForCallbacks = project ? getProjectDisplayName(project) : "";
  const startEditingName = useCallback(() => {
    setEditNameValue(displayNameForCallbacks);
    setEditingName(true);
    setTimeout(() => titleInputRef.current?.focus(), 0);
  }, [displayNameForCallbacks]);

  const saveRename = useCallback(async () => {
    const trimmed = editNameValue.trim();
    if (!trimmed || !projectId) {
      setEditingName(false);
      return;
    }
    try {
      const updated = await window.devlauncher.inventory.updateUserFields(
        projectId,
        { name: trimmed },
      );
      if (updated) setProject(updated);
    } finally {
      setEditingName(false);
    }
  }, [editNameValue, projectId]);

  const handleNameKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void saveRename();
      } else if (e.key === "Escape") {
        setEditingName(false);
        setEditNameValue(displayNameForCallbacks);
      }
    },
    [displayNameForCallbacks, saveRename],
  );

  if (!projectId) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
        <p className="text-[15px] text-[rgb(var(--color-text-tertiary))]">
          Select a project from the list
        </p>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="flex flex-1 flex-col overflow-auto">
        <div className="px-6 py-4 space-y-4 max-w-4xl xl:max-w-5xl mx-auto w-full animate-pulse">
          <div className="h-6 w-64 bg-white/5 rounded" />
          <div className="h-4 w-48 bg-white/5 rounded" />
          <div className="flex gap-2">
            <div className="h-6 w-20 bg-white/5 rounded-md" />
            <div className="h-6 w-16 bg-white/5 rounded-md" />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="h-20 bg-white/5 rounded-lg" />
            <div className="h-20 bg-white/5 rounded-lg" />
            <div className="h-20 bg-white/5 rounded-lg" />
          </div>
        </div>
      </div>
    );
  }

  const displayName = getProjectDisplayName(project);
  /** Detail view title uses same resolved name as sidebar (custom name > package.json name > folder name). README heading goes to About. */
  const panelTitle = displayName;

  const descRaw = summary.description?.trim() ?? "";
  const isUrlLike =
    /^https?:\/\//i.test(descRaw) ||
    /^URL\s*:/i.test(descRaw.trim()) ||
    /^https?:\/\//i.test(descRaw.replace(/^[^:]+:\s*/, "")) ||
    (descRaw.includes("://") && descRaw.length < 100);
  const isBadgeLine =
    /!\[.*\]\(https?:\/\//.test(descRaw) || /shields\.io|badge/.test(descRaw);
  const isDocsProject = project.type === "docs_playbook";
  const hasGitHubUrl = Boolean(
    project.githubUrl && project.githubUrl.trim().length > 0,
  );
  const panelDescription =
    descRaw.length >= 10 && !isUrlLike && !isBadgeLine
      ? truncateWithEllipsis(descRaw, 160)
      : generatedDescription(project);
  const showAboutSection =
    !isDocsProject &&
    panelDescription.length >= 10 &&
    !/^https?:\/\//i.test(panelDescription) &&
    !isBadgeLine;
  const plainEnglishExplanation = getPlainEnglishExplanation({
    description: summary.description ?? undefined,
    frameworks: project.framework ? [project.framework] : [],
    stack: project.type ? [project.type] : [],
  });

  const hasSetupSteps = setupPlan && setupPlan.steps.length > 0;
  const anySetupFailing =
    hasSetupSteps && setupPlan!.steps.some((s) => s.status === "fail");
  const allSetupPass =
    hasSetupSteps &&
    setupPlan!.steps.every(
      (s) => s.status === "pass" || s.status === "warning",
    );
  const showSetupPanel =
    anySetupFailing || (Boolean(hasSetupSteps) && setupChecklistOpen);
  const showSetupCompleteBanner =
    hasSetupSteps &&
    allSetupPass &&
    !showSetupPanel &&
    !setupCompleteDismissed &&
    !isDocsProject;
  const showAgentSetupPanel = Boolean(setupPlan?.agentSetup?.hasAgentSetup);

  const statusLabel =
    runningForProject?.status === "running"
      ? "Running"
      : runningForProject?.status === "starting" || launching
        ? "Starting…"
        : isErrorState
          ? "Error"
          : "Idle";
  const safeLastPort =
    lastSession?.lastPort != null && lastSession.lastPort >= 0
      ? lastSession.lastPort
      : null;
  const runtimeMode = resolveRunningInstanceRuntimeMode(
    project.type,
    activeProfile,
    runningForProject ?? instanceForProject,
  );
  const runtimeLabel = RUNTIME_LABELS[runtimeMode];
  const lastRunLabel =
    safeLastPort != null
      ? `Last run ${relativeTime(project.lastRunAt ?? project.lastOpenedAt)} on :${safeLastPort}`
      : "Not run recently";
  /** Full command as executed (e.g. "npm run dev") for display and edit. */
  const fullLaunchCommand =
    activeProfile &&
    [
      activeProfile.command ?? "npm",
      ...(activeProfile.args ?? ["run", "dev"]),
    ].join(" ");
  return (
    <>
      <div className="flex flex-1 flex-col overflow-auto">
        {editorToast && (
          <div
            className="mx-4 mt-2 rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-warning))]/10 px-4 py-2.5 text-[13px] text-[rgb(var(--color-text))] flex items-center justify-between gap-3"
            role="status"
          >
            <span>{editorToast}</span>
            <button
              type="button"
              onClick={() => setEditorToast(null)}
              className="shrink-0 text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-text))]"
            >
              Dismiss
            </button>
          </div>
        )}
        <div className="px-6 py-4 pb-8 space-y-4 max-w-4xl xl:max-w-5xl mx-auto w-full">
          {/* Top action bar: Run/Stop, Open in editor, Star, Close */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              {editingName ? (
                <input
                  ref={titleInputRef}
                  type="text"
                  value={editNameValue}
                  onChange={(e) => setEditNameValue(e.target.value)}
                  onBlur={saveRename}
                  onKeyDown={handleNameKeyDown}
                  className="w-full max-w-md rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-1.5 text-[20px] font-bold tracking-tight text-[rgb(var(--color-text))] outline-none focus:border-[rgb(var(--color-primary))] focus:ring-1 focus:ring-[rgb(var(--color-primary))]"
                  aria-label="Project name"
                />
              ) : (
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-[20px] font-bold tracking-tight text-[rgb(var(--color-text))] break-words truncate">
                    {panelTitle}
                  </h2>
                  <button
                    type="button"
                    onClick={startEditingName}
                    className="shrink-0 rounded p-1 text-[rgb(var(--color-text-tertiary))] hover:bg-white/10 hover:text-[rgb(var(--color-text))] focus:outline-none focus:ring-2 focus:ring-[rgb(var(--color-primary))]"
                    title="Rename project"
                    aria-label="Rename project"
                  >
                    <svg
                      className="h-4 w-4"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                      aria-hidden
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
                      />
                    </svg>
                  </button>
                </div>
              )}
              <p
                className="mt-0.5 font-mono text-[12px] text-[rgb(var(--color-text-tertiary))] truncate"
                title={[sourceUrlInfo?.displayUrl, project.githubUrl, project.path]
                  .filter(Boolean)
                  .join("\n")}
              >
                {project.path}
              </p>
              {sourceUrlInfo?.displayUrl && (
                <div className="mt-2 max-w-full rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))]/60 px-3 py-2">
                  <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
                    GitHub repository
                  </p>
                  <div className="mt-1 flex flex-wrap items-start gap-x-3 gap-y-1">
                    <button
                      type="button"
                      onClick={() =>
                        window.devlauncher.launch.openUrl(sourceUrlInfo.displayUrl!)
                      }
                      className="text-left font-mono text-[12px] text-[rgb(var(--color-accent))] hover:underline break-all min-w-0"
                    >
                      {sourceUrlInfo.displayUrl}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(
                          sourceUrlInfo.displayUrl!,
                        );
                      }}
                      className="shrink-0 rounded border border-[rgb(var(--color-border))] px-2 py-0.5 text-[11px] font-medium text-[rgb(var(--color-text-secondary))] hover:bg-white/5"
                    >
                      Copy
                    </button>
                  </div>
                  {sourceUrlInfo.catalogUrl && (
                    <p className="mt-1.5 text-[10px] text-[rgb(var(--color-text-tertiary))] [overflow-wrap:anywhere]">
                      Recorded when added in runmyrepo:{" "}
                      <span className="font-mono text-[rgb(var(--color-text-secondary))]">
                        {sourceUrlInfo.catalogUrl}
                      </span>
                    </p>
                  )}
                  {sourceUrlInfo.remoteDiffersFromCatalog &&
                    sourceUrlInfo.gitRemoteUrl && (
                      <p className="mt-1 text-[10px] text-[#f59e0b]/90 [overflow-wrap:anywhere]">
                        Git <code className="font-mono">origin</code> differs:{" "}
                        <span className="font-mono">
                          {sourceUrlInfo.gitRemoteUrl}
                        </span>
                      </p>
                    )}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {activeProfile && (
                <>
                  {runningForProject?.status === "running" ||
                  runningForProject?.status === "starting" ? (
                    <button
                      type="button"
                      onClick={handleStop}
                      className="flex min-h-[40px] items-center gap-2 rounded-[var(--radius-md)] bg-[rgb(var(--color-danger))] px-4 py-2 text-[14px] font-medium text-white hover:opacity-90"
                    >
                      <span
                        className="h-2 w-2 rounded-full bg-white/80"
                        aria-hidden
                      />
                      Stop
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleRun}
                      title={setupLaunchBlockedReason ?? undefined}
                      disabled={
                        launching ||
                        project.status === "missing" ||
                        !!portConflict ||
                        runBlockedByClassification ||
                        !!setupLaunchBlockedReason
                      }
                      className="flex min-h-[40px] items-center gap-2 rounded-[var(--radius-md)] bg-[rgb(var(--color-success))] px-4 py-2 text-[14px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                    >
                      {launching ? (
                        <span
                          className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent"
                          aria-hidden
                        />
                      ) : (
                        <svg
                          className="h-4 w-4"
                          fill="currentColor"
                          viewBox="0 0 24 24"
                          aria-hidden
                        >
                          <path d="M8 5v14l11-7z" />
                        </svg>
                      )}
                      {runBlockedByClassification
                        ? "Browse source"
                        : launching
                          ? "Starting…"
                          : isStoppedOrFailed
                            ? "Run again"
                            : "Run"}
                    </button>
                  )}
                </>
              )}
              {runningForProject?.status === "running" && mainUrl && (
                <button
                  type="button"
                  onClick={handleOpenUrl}
                  className="min-h-[40px] rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90"
                >
                  Open in browser
                </button>
              )}
              <button
                type="button"
                onClick={handleOpenInEditor}
                className="min-h-[40px] rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-3 py-2 text-[13px] font-medium text-[rgb(var(--color-text))] hover:bg-white/10"
                title="Open in VS Code or Cursor"
              >
                Editor
              </button>
              <button
                type="button"
                onClick={() =>
                  window.devlauncher.launch.openFolder(project.path)
                }
                className="min-h-[40px] rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-3 py-2 text-[13px] font-medium text-[rgb(var(--color-text))] hover:bg-white/10"
                title="Open cloned repo folder"
              >
                Folder
              </button>
              <button
                type="button"
                onClick={() =>
                  window.devlauncher.launch.openInTerminal(project.path)
                }
                className="min-h-[40px] rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-3 py-2 text-[13px] font-medium text-[rgb(var(--color-text))] hover:bg-white/10"
                title="Open terminal at project folder"
              >
                Terminal
              </button>
              {hasSetupSteps && !isDocsProject && !anySetupFailing && (
                <button
                  type="button"
                  onClick={async () => {
                    if (setupChecklistOpen) {
                      setSetupChecklistOpen(false);
                      return;
                    }
                    if (!projectId) return;
                    const p =
                      await window.devlauncher.setup.reanalyzeProject(
                        projectId,
                      );
                    setSetupPlan(p);
                    setSetupChecklistOpen(true);
                    window.dispatchEvent(new CustomEvent("setup-updated"));
                  }}
                  className="min-h-[40px] rounded-[var(--radius-md)] border border-[rgb(var(--color-accent))]/50 bg-[rgb(var(--color-accent))]/10 px-3 py-2 text-[13px] font-medium text-[rgb(var(--color-accent))] hover:bg-[rgb(var(--color-accent))]/20"
                  title="Show prerequisites, reinstall dependencies, and .env steps"
                >
                  {setupChecklistOpen
                    ? "Hide setup checklist"
                    : "Setup checklist"}
                </button>
              )}
              <button
                type="button"
                onClick={toggleFavorite}
                className={`min-h-[40px] min-w-[40px] rounded-[var(--radius-md)] flex items-center justify-center text-[16px] transition-colors ${
                  project.favorite
                    ? "text-[rgb(var(--color-favorite))] hover:opacity-80"
                    : "text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-favorite))] hover:bg-white/5"
                }`}
                aria-label={project.favorite ? "Unfavorite" : "Favorite"}
              >
                {project.favorite ? "★" : "☆"}
              </button>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[40px] min-w-[40px] rounded-[var(--radius-md)] flex items-center justify-center text-[rgb(var(--color-text-tertiary))] hover:bg-white/10 hover:text-[rgb(var(--color-text))]"
                  aria-label="Close"
                >
                  <svg
                    className="h-5 w-5"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M6 18L18 6M6 6l12 12"
                    />
                  </svg>
                </button>
              )}
            </div>
          </div>

          {/* Setting things up — micro state while starting */}
          {(launching || runningForProject?.status === "starting") && (
            <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-accent))]/30 bg-[rgb(var(--color-accent))]/5 px-4 py-3">
              <p className="text-[13px] font-medium text-[rgb(var(--color-text))] flex items-center gap-2">
                <span
                  className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-[rgb(var(--color-accent))] border-t-transparent"
                  aria-hidden
                />
                Setting things up…
              </p>
              <p className="mt-1 text-[12px] text-[rgb(var(--color-text-secondary))]">
                🚀 Starting app…
              </p>
            </div>
          )}

          {panelState === "error" && instanceForProject && (
            <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-danger))]/50 bg-[rgb(var(--color-danger))]/10 px-4 py-4">
              <p className="text-[15px] font-semibold text-[rgb(var(--color-text))]">
                Launch failed
              </p>
              {instanceForProject.lastError && (
                <p className="mt-2 text-[12px] text-[rgb(var(--color-danger))] leading-snug">
                  {instanceForProject.lastError}
                </p>
              )}
              {instanceForProject.exitCode != null && (
                <p className="mt-1 text-[12px] text-[rgb(var(--color-text-secondary))]">
                  Exit code: {instanceForProject.exitCode}
                </p>
              )}
              <button
                type="button"
                onClick={handleRun}
                disabled={launching || !!setupLaunchBlockedReason}
                className="mt-3 rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                Run again
              </button>
            </div>
          )}

          {/* Post-run banner — honest about what was verified (server responding),
              with a warning variant when the page errors or looks like a dead-end. */}
          {panelState === "running" && mainUrl && (() => {
            const runningPort = runningForProject?.detectedPorts?.[0];
            const errorText = runningForProject?.lastError;
            const readiness = runningForProject?.readinessWarning;
            const isWarn = Boolean(errorText) || Boolean(readiness);
            const headline = errorText
              ? "Dev server is up — page returned an error"
              : readiness
                ? "Server started, but the page may not be your app"
                : runningPort
                  ? `Server started on :${runningPort} 🎉`
                  : "Server started 🎉";
            return (
              <div
                className={`rounded-[var(--radius-lg)] border px-4 py-4 ${
                  isWarn
                    ? "border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-warning))]/10"
                    : "border-[rgb(var(--color-success))]/40 bg-[rgb(var(--color-success))]/10"
                }`}
              >
                <p className="text-[15px] font-semibold text-[rgb(var(--color-text))]">
                  {headline}
                </p>
                {errorText && (
                  <p className="mt-2 text-[12px] text-[rgb(var(--color-warning))] leading-snug">
                    {errorText}
                  </p>
                )}
                {!errorText && readiness && (
                  <p className="mt-2 text-[12px] text-[rgb(var(--color-warning))] leading-snug">
                    The server is responding, but {readiness}. This repo may be a
                    CLI/library rather than a web app, or it may need extra setup
                    (env vars, a database, or another service). Open it to see, or
                    check Logs.
                  </p>
                )}
                {!isWarn && (
                  <p className="mt-1 text-[12px] text-[rgb(var(--color-text-secondary))] leading-snug">
                    runmyrepo launched it and it&apos;s responding. Open it in your
                    browser to confirm your app loaded.
                  </p>
                )}
                <p className="mt-1 font-mono text-[12px] text-[rgb(var(--color-text-secondary))] break-all">
                  Open: {mainUrl}
                </p>
                <button
                  type="button"
                  onClick={handleOpenUrl}
                  className={`mt-3 rounded-[var(--radius-md)] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90 ${
                    isWarn
                      ? "bg-[rgb(var(--color-warning))]"
                      : "bg-[rgb(var(--color-success))]"
                  }`}
                >
                  Open in browser
                </button>
              </div>
            );
          })()}
          {panelState === "running" && !mainUrl && (
            <div className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-success))]/40 bg-[rgb(var(--color-success))]/10 px-4 py-4">
              <p className="text-[15px] font-semibold text-[rgb(var(--color-text))]">
                Process is running
              </p>
              <p className="mt-1 text-[12px] text-[rgb(var(--color-text-secondary))]">
                {runtimeMode === "task"
                  ? "This launch profile runs as a task, not a browser app."
                  : "This launch profile runs as a local process and does not expose a web URL."}
              </p>
            </div>
          )}

          {showHyperframesSampleWorkflow && (
            <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-accent))]/40 bg-[rgb(var(--color-accent))]/10 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[13px] font-semibold text-[rgb(var(--color-text))]">
                    Run the README preview flow
                  </p>
                  <p className="mt-1 text-[12px] text-[rgb(var(--color-text-secondary))]">
                    Creates a sample video project and opens its preview.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleStartHyperframesSample}
                  disabled={startingHyperframesSample || launching || !!setupLaunchBlockedReason || !!portConflict}
                  className="shrink-0 rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {startingHyperframesSample
                    ? "Creating…"
                    : "Create and preview"}
                </button>
              </div>
            </div>
          )}

          {/* Tech tags: Node (purple), React (green), TypeScript (teal) */}
          <div className="flex flex-wrap gap-1.5">
            <span className="rounded-md bg-[rgb(var(--color-accent-bg))]/50 px-2 py-0.5 text-[11px] font-medium text-[rgb(var(--color-accent))]">
              {TYPE_LABELS[project.type] ?? project.type}
            </span>
            <span className="rounded-md bg-white/5 px-2 py-0.5 text-[11px] font-medium text-white/70">
              {runtimeLabel}
            </span>
            {project.framework && (
              <span className="rounded-md bg-[rgb(var(--color-success))]/20 px-2 py-0.5 text-[11px] font-medium text-[rgb(var(--color-success))]">
                {project.framework}
              </span>
            )}
            {project.language && (
              <span className="rounded-md bg-blue-500/20 px-2 py-0.5 text-[11px] font-medium text-blue-400">
                {project.language}
              </span>
            )}
          </div>

          {classification?.readmeCrosscheckNote && (
            <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))]/90 px-4 py-3">
              <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-1">
                README cross-check
              </p>
              <p className="text-[12px] text-[rgb(var(--color-text-secondary))]">
                {classification.readmeCrosscheckNote}
              </p>
            </div>
          )}

          {/* Library / workspace informational guidance (not a failure; monorepo roots can still Run) */}
          {classification &&
            (runBlockedByClassification || workspaceGuidance) && (
              <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-accent))]/30 bg-[rgb(var(--color-accent))]/5 px-4 py-3">
                <p className="text-[13px] font-semibold text-[rgb(var(--color-text))]">
                  {classification.type === "library"
                    ? "📦 RunMyRepo does not auto-run this folder yet"
                    : "🧩 Workspace / monorepo"}
                </p>
                <p className="mt-1 text-[12px] text-[rgb(var(--color-text-secondary))]">
                  {classification.reason}
                </p>
                {classification.suggestion && (
                  <p className="mt-1 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                    {classification.suggestion}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      window.devlauncher.launch.openFolder(project.path)
                    }
                    className="rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90"
                  >
                    Browse Source
                  </button>
                  {classification.exampleDirs &&
                    classification.exampleDirs.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          window.devlauncher.launch.openFolder(
                            classification.exampleDirs![0] as string,
                          )
                        }
                        className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-2 text-[13px] font-medium text-[rgb(var(--color-text))] hover:bg-white/10"
                      >
                        Run Example
                      </button>
                    )}
                </div>
              </div>
            )}

          {/* When you run this project — clarity before Run */}
          {panelState === "idle" &&
            activeProfile &&
            (expectedPorts.length > 0 || openInSystemBrowser) && (
              <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
                <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-1.5">
                  When you run this project
                </p>
                <ul className="text-[12px] text-[rgb(var(--color-text-secondary))] space-y-0.5 list-none">
                  {expectedPorts.slice(0, 3).map((port) => (
                    <li key={port}>
                      {expectedPorts.length > 1
                        ? `App will start on http://localhost:${port}`
                        : `Starts on http://localhost:${port}`}
                    </li>
                  ))}
                  {expectedPorts.length === 0 && (
                    <li>App will start on a local port (e.g. 3000 or 8000)</li>
                  )}
                  {openInSystemBrowser && (
                    <li>Browser will open automatically when ready</li>
                  )}
                </ul>
              </div>
            )}

          <div className="grid grid-cols-1 min-[1100px]:grid-cols-[3fr_2fr] gap-6 min-[1100px]:gap-8">
            <div className="space-y-4 min-w-0">
              {/* Setup panel when project needs setup */}
              {showSetupPanel && (
                <SetupPanel
                  projectId={project.id}
                  onRecheck={refreshSetupPlan}
                  onRunClick={handleRun}
                />
              )}

              {portConflict && panelState === "idle" && (
                <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4">
                  <p className="text-[13px] text-[rgb(var(--color-text))] mb-3">
                    Port {portConflict.port} is already in use.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => handleResolvePortConflict("kill")}
                      disabled={launching || portConflict.pid == null}
                      className="min-h-[40px] rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                    >
                      {launching ? "…" : "Kill process & continue"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleResolvePortConflict("nextPort")}
                      disabled={launching}
                      className="min-h-[40px] rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[13px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5 disabled:opacity-50"
                    >
                      Use next port
                    </button>
                    <button
                      type="button"
                      onClick={() => setPortConflict(null)}
                      className="text-[13px] text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-text))]"
                    >
                      Cancel
                    </button>
                  </div>
                </section>
              )}

              {/* Setup complete — ready to launch (dismissible) */}
              {showSetupCompleteBanner && (
                <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-success))]/40 bg-[rgb(var(--color-success))]/10 px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center text-[rgb(var(--color-success))]">
                      <svg
                        className="h-6 w-6"
                        fill="currentColor"
                        viewBox="0 0 20 20"
                      >
                        <path
                          fillRule="evenodd"
                          d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                          clipRule="evenodd"
                        />
                      </svg>
                    </span>
                    <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">
                      All dependencies installed, environment configured. Hit
                      Run to start.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await window.devlauncher.setup.dismissComplete(
                        project.id,
                      );
                      setSetupCompleteDismissed(true);
                      window.dispatchEvent(new CustomEvent("setup-updated"));
                    }}
                    className="text-[12px] font-medium text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-text))]"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {showAgentSetupPanel && setupPlan?.agentSetup && (
                <AgentSetupPanel agentSetup={setupPlan.agentSetup} />
              )}

              {/* Launch card: command + edit, Auto-detect port - Last known */}
              {activeProfile && !isDocsProject && (
                <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
                  <h3 className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-1.5">
                    Launch
                  </h3>
                  {launchProfiles.length > 1 && (
                    <div className="mb-2">
                      <label
                        htmlFor="launch-profile-select"
                        className="text-[11px] text-[rgb(var(--color-text-tertiary))] block mb-1"
                      >
                        Profile
                      </label>
                      <select
                        id="launch-profile-select"
                        value={activeProfile.id}
                        onChange={(e) =>
                          setSelectedLaunchProfileId(e.target.value || null)
                        }
                        className="w-full max-w-md rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-2 py-1.5 text-[13px] text-[rgb(var(--color-text))]"
                      >
                        {launchProfiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                            {p.source === "readme" ? " — from README" : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {(() => {
                    const line =
                      activeProfile.isDefault &&
                      activeProfile.source === "readme"
                        ? "Primary launch command · README.md"
                        : activeProfile.source === "readme"
                          ? "From README.md"
                          : activeProfile.isDefault &&
                              setupPlan?.readmeInstructions?.runCommand
                            ? "Default profile matches README instructions"
                            : null;
                    if (!line) return null;
                    return (
                      <p className="mb-2 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                        {line}
                      </p>
                    );
                  })()}
                  <div className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2.5 flex items-center justify-between gap-2">
                    {editingCommand ? (
                      <>
                        <input
                          type="text"
                          value={editCommandValue}
                          onChange={(e) => setEditCommandValue(e.target.value)}
                          onKeyDown={(e) =>
                            e.key === "Enter" && saveLaunchCommand()
                          }
                          className="flex-1 min-w-0 bg-transparent font-mono text-[13px] text-[rgb(var(--color-text))] focus:outline-none"
                          placeholder="npm run dev"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={saveLaunchCommand}
                          className="text-[12px] font-medium text-[rgb(var(--color-primary))] hover:underline"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCommand(false);
                            setEditCommandValue(fullLaunchCommand ?? "");
                          }}
                          className="text-[12px] text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-text))]"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            className="font-mono text-[13px] text-[rgb(var(--color-text))] truncate"
                            title={fullLaunchCommand ?? undefined}
                          >
                            {fullLaunchCommand || "—"}
                          </span>
                          {(activeProfile.source === "readme" ||
                            (activeProfile.isDefault &&
                              setupPlan?.readmeInstructions?.runCommand)) && (
                            <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-[rgb(var(--color-text-tertiary))] bg-[rgb(var(--color-border))]/30">
                              {activeProfile.isDefault &&
                              activeProfile.source === "readme"
                                ? "README · primary"
                                : "README"}
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setEditCommandValue(fullLaunchCommand ?? "");
                            setEditingCommand(true);
                          }}
                          className="shrink-0 text-[12px] text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-primary))]"
                        >
                          edit
                        </button>
                      </>
                    )}
                  </div>
                  <p className="mt-1.5 text-[12px] text-[rgb(var(--color-text-tertiary))]">
                    Auto-detect port from stdout — last known:{" "}
                    {safeLastPort != null ? `:${safeLastPort}` : "—"}
                    {expectedPorts.length > 0 && (
                      <span className="ml-1">
                        · profile hints:{" "}
                        {expectedPorts.map((p) => `:${p}`).join(", ")}
                      </span>
                    )}
                  </p>
                  {project && (
                    <p className="mt-1 text-[11px] font-mono text-[rgb(var(--color-text-tertiary))] break-all">
                      cwd:{" "}
                      {(() => {
                        const sep = project.path.includes("\\") ? "\\" : "/";
                        const base = project.path.replace(/[/\\]+$/, "");
                        return activeProfile.workingDirectory &&
                          activeProfile.workingDirectory !== "."
                          ? `${base}${sep}${activeProfile.workingDirectory.replace(/\//g, sep)}`
                          : project.path;
                      })()}
                      {activeProfile.env &&
                        Object.keys(activeProfile.env).length > 0 && (
                          <span className="block mt-0.5 text-[10px]">
                            env:{" "}
                            {Object.entries(activeProfile.env)
                              .map(([k, v]) => `${k}=${v}`)
                              .join(" ")}
                          </span>
                        )}
                    </p>
                  )}
                  {readmeFallbackTrail.length > 0 && (
                    <div className="mt-2 rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))]/60 bg-[rgb(var(--color-bg))] px-2 py-1.5 text-[11px] text-[rgb(var(--color-text-secondary))] space-y-1">
                      <div className="font-medium text-[rgb(var(--color-text-tertiary))]">
                        Launch fallback chain
                      </div>
                      <ol className="list-decimal list-inside space-y-0.5">
                        {readmeFallbackTrail.map((msg, i) => (
                          <li key={`${i}-${msg.slice(0, 24)}`}>{msg}</li>
                        ))}
                      </ol>
                    </div>
                  )}
                </section>
              )}

              {isDocsProject ? (
                <section className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4 space-y-4">
                  <div>
                    <h3 className="text-[12px] font-semibold text-[rgb(var(--color-text))]">
                      Repository overview
                    </h3>
                    <p className="mt-1 text-[13px] text-[rgb(var(--color-text-secondary))] leading-relaxed">
                      {panelDescription ||
                        "This is a docs/playbook repository. Use the actions below to explore it."}
                    </p>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() =>
                        window.devlauncher.launch.openFolder(project.path)
                      }
                      className="min-h-[42px] rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90"
                    >
                      Open repo folder
                    </button>
                    <button
                      type="button"
                      onClick={handleOpenInEditor}
                      className="min-h-[42px] rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-4 py-2 text-[13px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
                    >
                      Open in editor
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        window.devlauncher.launch.openInTerminal(project.path)
                      }
                      className="min-h-[42px] rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-4 py-2 text-[13px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
                    >
                      Open terminal
                    </button>
                    <button
                      type="button"
                      disabled={!hasGitHubUrl}
                      onClick={() =>
                        project.githubUrl &&
                        window.devlauncher.launch.openUrl(project.githubUrl)
                      }
                      className="min-h-[42px] rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-4 py-2 text-[13px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Open on GitHub
                    </button>
                  </div>
                  {project.githubUrl && (
                    <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border-subtle))] bg-[rgb(var(--color-bg))] px-3 py-2">
                      <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
                        Source URL
                      </p>
                      <p className="mt-1 font-mono text-[12px] text-[rgb(var(--color-text-secondary))] break-all">
                        {project.githubUrl}
                      </p>
                    </div>
                  )}
                </section>
              ) : (
                /* Tabbed: Logs, Dependencies, Scripts, Config — purple underline for selected */
                <section className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] overflow-hidden">
                  <div className="flex border-b border-[rgb(var(--color-border))]">
                    {(
                      ["logs", "dependencies", "scripts", "config"] as const
                    ).map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => setDetailTab(tab)}
                        className={`px-4 py-2.5 text-[12px] font-medium capitalize transition-colors ${
                          detailTab === tab
                            ? "text-[rgb(var(--color-accent))] border-b-2 border-[rgb(var(--color-accent))] -mb-px"
                            : "text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-text-secondary))]"
                        }`}
                      >
                        {tab}
                      </button>
                    ))}
                  </div>
                  <div className="min-h-[140px] p-4">
                    {detailTab === "logs" && (
                      <div
                        ref={logContainerRef}
                        className="max-h-[220px] overflow-auto"
                      >
                        {instanceIdForLogs &&
                        (panelState === "starting" ||
                          panelState === "running" ||
                          panelState === "error") ? (
                          <pre className="font-mono text-[12px] leading-relaxed text-[rgb(var(--color-text-secondary))] whitespace-pre-wrap break-all">
                            {(() => {
                              const text = logTail || "(no output yet)";
                              const lines = text.split("\n");
                              return lines.map((line, i) => {
                                const isStderr = line.startsWith("[stderr] ");
                                const content = isStderr
                                  ? line.slice(9)
                                  : line.startsWith("[stdout] ")
                                    ? line.slice(9)
                                    : line;
                                const isError = ERROR_LINE_REGEX.test(content);
                                const className = isStderr
                                  ? "block -mx-1 px-1 text-[#f59e0b]"
                                  : isError
                                    ? "block -mx-1 px-1 text-[rgb(var(--color-danger))] bg-[rgb(var(--color-danger))]/10"
                                    : undefined;
                                return (
                                  <span key={i} className={className}>
                                    {content}
                                    {i < lines.length - 1 ? "\n" : ""}
                                  </span>
                                );
                              });
                            })()}
                          </pre>
                        ) : (
                          <p className="text-[13px] text-[rgb(var(--color-text-tertiary))]">
                            No active process. Hit Run to start.
                          </p>
                        )}
                      </div>
                    )}
                    {detailTab === "dependencies" && (
                      <p className="text-[13px] text-[rgb(var(--color-text-tertiary))]">
                        Open this project to view its dependency list.
                      </p>
                    )}
                    {detailTab === "scripts" && (
                      <p className="text-[13px] text-[rgb(var(--color-text-tertiary))]">
                        No package.json scripts detected.
                      </p>
                    )}
                    {detailTab === "config" && (
                      <p className="text-[13px] text-[rgb(var(--color-text-tertiary))]">
                        No .runmyrepo.json configuration file found.
                      </p>
                    )}
                  </div>
                </section>
              )}
            </div>
            <div className="space-y-4 min-w-0">
              {/* Three info cards: STATUS, LAST PORT, ACTIVITY — only when not in setup panel */}
              {!showSetupPanel && (
                <>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
                      <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
                        Status
                      </p>
                      <p className="mt-1 text-[13px] font-medium text-[rgb(var(--color-text))]">
                        {statusLabel}
                      </p>
                      <p className="mt-0.5 text-[12px] text-[rgb(var(--color-text-secondary))]">
                        {lastRunLabel}
                      </p>
                    </div>
                    <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
                      <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
                        Runtime
                      </p>
                      <p className="mt-1 text-[13px] font-medium text-[rgb(var(--color-text))]">
                        {runtimeLabel}
                      </p>
                      <p className="mt-0.5 text-[12px] text-[rgb(var(--color-text-secondary))]">
                        {runtimeMode === "http"
                          ? safeLastPort != null
                            ? `Last port :${safeLastPort}`
                            : "HTTP/browser launch"
                          : runtimeMode === "task"
                            ? "Command/task launch"
                            : "Process/desktop launch"}
                      </p>
                    </div>
                    <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
                      <p className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
                        Activity
                      </p>
                      <p className="mt-1 text-[13px] font-medium text-[rgb(var(--color-text))]">
                        {runningForProject?.status === "running" ||
                        runningForProject?.status === "starting" ||
                        launching
                          ? "Running now"
                          : project.runCount > 0
                            ? `${project.runCount} run${project.runCount !== 1 ? "s" : ""} total`
                            : "No runs yet"}
                      </p>
                      <p className="mt-0.5 text-[12px] text-[rgb(var(--color-text-secondary))]">
                        Opened {relativeTime(project.lastOpenedAt)}
                      </p>
                    </div>
                  </div>

                  {/* What is this? — plain-English for non-devs */}
                  {plainEnglishExplanation && (
                    <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
                      <h3 className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-1.5">
                        What is this?
                      </h3>
                      <p className="text-[13px] text-[rgb(var(--color-text-secondary))] leading-snug">
                        {plainEnglishExplanation}
                      </p>
                    </section>
                  )}

                  {/* About card — only when we have a meaningful description (not a URL, not empty) */}
                  {showAboutSection && (
                    <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
                      <h3 className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-1.5">
                        About
                      </h3>
                      <p className="text-[13px] text-[rgb(var(--color-text-secondary))] leading-snug">
                        {panelDescription}
                      </p>
                    </section>
                  )}

                  {/* Health: detailed check (post-setup monitoring) */}
                  {healthCheckIssues.length > 0 && (
                    <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3">
                      <h3 className="text-[11px] font-medium text-[rgb(var(--color-text-tertiary))] mb-2">
                        Health
                      </h3>
                      <ul className="space-y-2">
                        {healthCheckIssues.map((issue) => (
                          <li
                            key={issue.type}
                            className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${
                              issue.severity === "error"
                                ? "border-[rgb(var(--color-danger))]/50 bg-[rgb(var(--color-danger))]/5"
                                : issue.severity === "warning"
                                  ? "border-[#f59e0b]/50 bg-[#f59e0b]/5"
                                  : "border-blue-500/30 bg-blue-500/5"
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`shrink-0 text-[14px] ${
                                  issue.severity === "error"
                                    ? "text-[rgb(var(--color-danger))]"
                                    : issue.severity === "warning"
                                      ? "text-[#f59e0b]"
                                      : "text-blue-500"
                                }`}
                                aria-hidden
                              >
                                {issue.severity === "error" ? (
                                  <svg
                                    className="h-4 w-4"
                                    fill="currentColor"
                                    viewBox="0 0 20 20"
                                  >
                                    <path
                                      fillRule="evenodd"
                                      d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 0 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z"
                                      clipRule="evenodd"
                                    />
                                  </svg>
                                ) : (
                                  <svg
                                    className="h-4 w-4"
                                    fill="currentColor"
                                    viewBox="0 0 20 20"
                                  >
                                    <path
                                      fillRule="evenodd"
                                      d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 0 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z"
                                      clipRule="evenodd"
                                    />
                                  </svg>
                                )}
                              </span>
                              <div className="min-w-0">
                                <p className="text-[11px] font-medium text-[rgb(var(--color-text))]">
                                  {issue.title}
                                </p>
                                <p className="text-[10px] text-[rgb(var(--color-text-tertiary))]">
                                  {issue.detail}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={fixingAction != null}
                              onClick={async () => {
                                if (fixingAction != null) return;
                                setFixingAction(issue.fixAction);
                                try {
                                  const result =
                                    await window.devlauncher.health.fix(
                                      project.id,
                                      issue.fixAction,
                                    );
                                  if (result.success) {
                                    if (issue.fixAction === "view_logs")
                                      setDetailTab("logs");
                                    else {
                                      await refreshHealthCheck();
                                      window.dispatchEvent(
                                        new CustomEvent("health-updated"),
                                      );
                                    }
                                  } else {
                                    showLaunchError(
                                      result.error ?? "Could not apply fix.",
                                    );
                                  }
                                } finally {
                                  setFixingAction(null);
                                }
                              }}
                              className="shrink-0 text-[10px] font-medium text-[rgb(var(--color-accent))] hover:underline disabled:opacity-50 disabled:pointer-events-none"
                            >
                              {issue.fixLabel}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {/* Legacy health: when no detailed check issues but old flags set */}
                  {healthCheckIssues.length === 0 &&
                    (project.status === "missing" ||
                      (projectHealth?.issues?.length ?? 0) > 0 ||
                      portConflict) && (
                      <section className="rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/40 bg-[rgb(var(--color-warning))]/5 px-4 py-3">
                        <h3 className="text-[11px] font-medium text-[rgb(var(--color-warning))] mb-2">
                          Health
                        </h3>
                        <ul className="space-y-2 text-[13px]">
                          {project.status === "missing" && (
                            <li className="flex items-center gap-2 text-[rgb(var(--color-danger))]">
                              <span
                                className="h-2 w-2 rounded-full bg-[rgb(var(--color-danger))]"
                                aria-hidden
                              />
                              Broken path — folder not found
                            </li>
                          )}
                          {projectHealth?.issues?.includes("missing_deps") && (
                            <li className="flex items-center justify-between gap-3 flex-wrap">
                              <span className="flex items-center gap-2 text-[rgb(var(--color-warning))]">
                                <span
                                  className="h-2 w-2 rounded-full bg-[rgb(var(--color-danger))]"
                                  aria-hidden
                                />
                                node_modules missing
                              </span>
                              <button
                                type="button"
                                disabled={fixingAction != null}
                                onClick={async () => {
                                  if (fixingAction != null) return;
                                  setFixingAction("dep_node");
                                  try {
                                    const result =
                                      await window.devlauncher.setup.runAutomatedStep(
                                        project.id,
                                        "dep_node",
                                      );
                                    if (result.success) {
                                      await refreshSetupPlan();
                                      await refreshHealthCheck();
                                      window.dispatchEvent(
                                        new CustomEvent("setup-updated"),
                                      );
                                      window.dispatchEvent(
                                        new CustomEvent("health-updated"),
                                      );
                                    } else {
                                      window.alert(
                                        result.errorMessage ?? "Install failed",
                                      );
                                    }
                                  } finally {
                                    setFixingAction(null);
                                  }
                                }}
                                className="rounded-[var(--radius-sm)] bg-[rgb(var(--color-danger))] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50 disabled:pointer-events-none"
                              >
                                Run install
                              </button>
                            </li>
                          )}
                          {projectHealth?.issues?.includes("failed_run") && (
                            <li className="flex items-center gap-2 text-[rgb(var(--color-danger))]">
                              <span
                                className="h-2 w-2 rounded-full bg-[rgb(var(--color-danger))]"
                                aria-hidden
                              />
                              Last run failed
                            </li>
                          )}
                          {portConflict && (
                            <li className="flex items-center gap-2 text-[rgb(var(--color-warning))]">
                              <span
                                className="h-2 w-2 rounded-full bg-[rgb(var(--color-warning))]"
                                aria-hidden
                              />
                              Port {portConflict.port} in use
                            </li>
                          )}
                        </ul>
                      </section>
                    )}

                </>
              )}
            </div>
          </div>
        </div>
      </div>
      {blockerLaunchPrompt && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="blocker-launch-title"
        >
          <div className="max-w-md w-full rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4 shadow-xl">
            <h2
              id="blocker-launch-title"
              className="text-[14px] font-semibold text-[rgb(var(--color-text))]"
            >
              Local services may be missing
            </h2>
            <p className="mt-2 text-[12px] leading-relaxed text-[rgb(var(--color-text-secondary))]">
              Setup detected dependencies that do not look ready on this
              machine. The dev command may still start, but the app can fail or
              show errors until you fix them.
            </p>
            <ul className="mt-3 space-y-2 text-[13px] text-[rgb(var(--color-text))]">
              {blockerLaunchPrompt.blockers.map((b) => (
                <li
                  key={b.id}
                  className="rounded-[var(--radius-sm)] bg-white/5 px-3 py-2"
                >
                  <span className="font-medium">{b.title}</span>
                  {b.message ? (
                    <span className="block text-[12px] text-[rgb(var(--color-text-secondary))] mt-0.5">
                      {b.message}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  blockerLaunchPrompt.resolve(true);
                  setBlockerLaunchPrompt(null);
                }}
                className="rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90"
              >
                Continue anyway
              </button>
              <button
                type="button"
                onClick={() => {
                  blockerLaunchPrompt.resolve(false);
                  setBlockerLaunchPrompt(null);
                }}
                className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[13px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
