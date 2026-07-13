import { useState, useEffect, useCallback, useMemo } from "react";
import type {
  RunningInstance,
  Project,
  RootCauseHint,
  GitHubRepoRef,
  GitHubRepoMeta,
  HealthCheckIssue,
} from "@devlauncher/shared";
import {
  shortCrashExitHint,
  simplifyErrorForDisplay,
} from "@devlauncher/shared";
import { Layout } from "./components/layout/Layout";
import { HomePage } from "./pages/HomePage";
import { SettingsPage } from "./pages/SettingsPage";
import { CommandPalette } from "./components/command-palette/CommandPalette";
import { LAUNCH_ERROR_EVENT } from "./lib/launch-error-toast";
import { isBareDriveOrGhostProject } from "./lib/utils";
import { OPEN_SETTINGS_EVENT } from "./lib/open-settings-event";

type Page = "home" | "settings";

export type CloneFlowSession = {
  repoRef: GitHubRepoRef;
  repoMeta: GitHubRepoMeta | null;
  option: "full_setup" | "clone_only" | "preview";
  existingProjectId?: string;
  existingPath?: string;
};

const LOAD_TIMEOUT_MS = 10000;

export default function App() {
  const [apiReady, setApiReady] = useState(false);
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  const [page, setPage] = useState<Page>("home");
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    null,
  );
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [cloneFlowSession, setCloneFlowSession] =
    useState<CloneFlowSession | null>(null);
  const [runningInstances, setRunningInstances] = useState<RunningInstance[]>(
    [],
  );
  const [projects, setProjects] = useState<Project[]>([]);
  const [needsSetupIds, setNeedsSetupIds] = useState<Set<string>>(new Set());
  const [errorSessionIds, setErrorSessionIds] = useState<Set<string>>(
    new Set(),
  );
  /** Single source for header badge + dashboard; avoids duplicate IPC health polls. */
  const [healthAttentionItems, setHealthAttentionItems] = useState<
    Array<{ projectId: string; issues: HealthCheckIssue[] }>
  >([]);
  const [crashToast, setCrashToast] = useState<{
    projectId: string;
    projectName: string;
    exitCode: number;
    rootCauseHint?: RootCauseHint;
  } | null>(null);
  const [launchErrorToast, setLaunchErrorToast] = useState<string | null>(null);
  const [demoMode, setDemoMode] = useState(false);

  useEffect(() => {
    const onLaunchError = (ev: Event) => {
      const msg = (ev as CustomEvent<{ message?: string }>).detail?.message;
      if (msg) setLaunchErrorToast(msg);
    };
    window.addEventListener(LAUNCH_ERROR_EVENT, onLaunchError);
    return () => window.removeEventListener(LAUNCH_ERROR_EVENT, onLaunchError);
  }, []);

  useEffect(() => {
    if (!window.devlauncher) return;
    const unsub = window.devlauncher.launch.onProcessExited(
      (data: { projectId: string; projectName: string; exitCode: number }) => {
        setCrashToast({
          projectId: data.projectId,
          projectName: data.projectName,
          exitCode: data.exitCode,
        });
      },
    );
    return unsub;
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.devlauncher) {
      setApiReady(true);
      return;
    }
    let attempts = 0;
    const maxAttempts = 50; // ~10s at 200ms — fewer wakeups than 100ms polling
    const id = setInterval(() => {
      attempts++;
      if (window.devlauncher) {
        clearInterval(id);
        setApiReady(true);
      } else if (attempts >= maxAttempts) {
        clearInterval(id);
        setLoadTimedOut(true);
      }
    }, 200);
    const timeoutId = setTimeout(() => setLoadTimedOut(true), LOAD_TIMEOUT_MS);
    return () => {
      clearInterval(id);
      clearTimeout(timeoutId);
    };
  }, []);

  const handleSelectProject = useCallback((id: string | null) => {
    setPage("home");
    setSelectedProjectId(id);
    if (id && window.devlauncher) void window.devlauncher.inventory.recordOpened(id);
  }, []);

  const loadProjects = useCallback(async () => {
    if (!window.devlauncher) return;
    const list = await window.devlauncher.inventory.list({ archived: false });
    setProjects(list);
  }, []);

  const loadNeedsSetupIds = useCallback(async () => {
    if (!window.devlauncher) return;
    const ids = await window.devlauncher.setup.getNeedsSetupIds();
    setNeedsSetupIds(new Set(ids));
  }, []);

  useEffect(() => {
    if (!apiReady || !window.devlauncher) return;
    void loadProjects();
    void loadNeedsSetupIds();
  }, [apiReady, loadProjects, loadNeedsSetupIds]);

  useEffect(() => {
    if (!apiReady || !window.devlauncher?.clone?.onOpenFromProtocol) return;
    const unsub = window.devlauncher.clone.onOpenFromProtocol(
      async ({ url }) => {
        try {
          const parsed = await window.devlauncher.clone.validateUrl(url);
          if (!parsed.valid || !parsed.repoRef) return;
          let meta: GitHubRepoMeta | null = null;
          const metaRes = await window.devlauncher.clone.fetchMeta(
            parsed.repoRef.owner,
            parsed.repoRef.repo,
          );
          if (!("error" in metaRes)) meta = metaRes;
          setPage("home");
          setCloneFlowSession({
            repoRef: parsed.repoRef,
            repoMeta: meta,
            option: "full_setup",
          });
        } catch {
          // Ignore invalid deep-link payloads.
        }
      },
    );
    return unsub;
  }, [apiReady]);

  useEffect(() => {
    if (!apiReady || !window.devlauncher) return;
    const load = async () => {
      const list = await window.devlauncher!.launch.listAll();
      setRunningInstances(list);
    };
    void load();
    const unsub = window.devlauncher!.launch.onState(
      (list: RunningInstance[]) => {
        setRunningInstances(list);
      },
    );
    return unsub;
  }, [apiReady]);

  useEffect(() => {
    if (!apiReady || !window.devlauncher) return;
    let cancelled = false;
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const refreshErrors = () => {
      void window.devlauncher!.launch
        .getProjectIdsWithErrorSession()
        .then((ids: string[]) => {
          if (!cancelled) setErrorSessionIds(new Set(ids));
        });
    };
    refreshErrors();
    const unsub = window.devlauncher.launch.onState(() => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = null;
        refreshErrors();
      }, 300);
    });
    return () => {
      cancelled = true;
      if (debounce) clearTimeout(debounce);
      unsub();
    };
  }, [apiReady]);

  useEffect(() => {
    if (!apiReady || !window.devlauncher) return;
    const unCatalog = window.devlauncher.inventory.onCatalogChanged(() => {
      void loadProjects();
      void loadNeedsSetupIds();
    });
    return unCatalog;
  }, [apiReady, loadProjects, loadNeedsSetupIds]);

  useEffect(() => {
    const onRefresh = () => loadProjects();
    window.addEventListener("projects-refresh", onRefresh);
    return () => window.removeEventListener("projects-refresh", onRefresh);
  }, [loadProjects]);

  useEffect(() => {
    if (!apiReady) return;
    const onSetupUpdated = () => loadNeedsSetupIds();
    window.addEventListener("setup-updated", onSetupUpdated);
    return () => window.removeEventListener("setup-updated", onSetupUpdated);
  }, [apiReady, loadNeedsSetupIds]);

  const refreshHealthAttention = useCallback(() => {
    if (!window.devlauncher) return;
    void window.devlauncher.health.getCachedForDashboard().then((items) => {
      setHealthAttentionItems((prev) => {
        if (prev.length === items.length) {
          let same = true;
          for (let i = 0; i < items.length; i += 1) {
            const prevItem = prev[i];
            const nextItem = items[i];
            if (!prevItem || !nextItem || prevItem.projectId !== nextItem.projectId) {
              same = false;
              break;
            }
            if (prevItem.issues.length !== nextItem.issues.length) {
              same = false;
              break;
            }
          }
          if (same) return prev;
        }
        return items;
      });
    });
  }, []);

  useEffect(() => {
    if (!apiReady || !window.devlauncher) return;
    refreshHealthAttention();
    const interval = setInterval(refreshHealthAttention, 50_000);
    const onHealthUpdated = () => refreshHealthAttention();
    window.addEventListener("health-updated", onHealthUpdated);
    return () => {
      clearInterval(interval);
      window.removeEventListener("health-updated", onHealthUpdated);
    };
  }, [apiReady, refreshHealthAttention]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        setPage("settings");
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "D") {
        e.preventDefault();
        setDemoMode((d) => !d);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const onOpenSettings = () => setPage("settings");
    window.addEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
  }, []);

  const attentionCount =
    projects.filter(
      (p) =>
        !isBareDriveOrGhostProject(p) &&
        (p.status === "missing" || errorSessionIds.has(p.id)),
    ).length +
    healthAttentionItems.filter((item) => {
      const p = projects.find((proj) => proj.id === item.projectId);
      return !p || !isBareDriveOrGhostProject(p);
    }).length;

  if (!apiReady) {
    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          minHeight: "100vh",
          gap: 12,
          background: "#000000",
          color: "#f1f5f9",
          padding: 24,
          boxSizing: "border-box",
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 500 }}>Starting runmyrepo…</div>
        <div style={{ fontSize: 13, opacity: 0.8 }}>Connecting to app</div>
        {loadTimedOut && (
          <div
            style={{
              fontSize: 12,
              color: "#94a3b8",
              maxWidth: 320,
              textAlign: "center",
              marginTop: 8,
            }}
          >
            Taking longer than usual. Open DevTools (Ctrl+Shift+I) to check for
            errors, or restart with{" "}
            <code
              style={{
                background: "rgba(255,255,255,0.1)",
                padding: "2px 6px",
                borderRadius: 4,
              }}
            >
              pnpm dev
            </code>{" "}
            from the repo root.
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <Layout
        currentPage={page}
        onNavigate={(p) => setPage(p)}
        runningInstances={runningInstances}
        projects={projects}
        needsSetupIds={needsSetupIds}
        attentionCount={attentionCount}
        selectedProjectId={selectedProjectId}
        onSelectProject={handleSelectProject}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        cloneFlowRepoName={cloneFlowSession?.repoRef.repo ?? null}
        demoMode={demoMode}
      >
        {page === "home" && (
          <HomePage
            selectedId={selectedProjectId}
            onSelect={handleSelectProject}
            projects={projects}
            runningInstances={runningInstances}
            needsSetupIds={needsSetupIds}
            healthAttentionItems={healthAttentionItems}
            cloneFlowSession={cloneFlowSession}
            onCloseCloneFlow={() => setCloneFlowSession(null)}
            onOpenCommandPalette={() => setCommandPaletteOpen(true)}
            onOpenCloneFlowFromUrl={async (url, option) => {
              if (!window.devlauncher?.clone) {
                throw new Error(
                  "Clone service is unavailable. Please restart the app.",
                );
              }
              const r = await window.devlauncher.clone.validateUrl(url);
              if (!r.valid || !r.repoRef) {
                throw new Error("Invalid GitHub URL.");
              }
              let meta: GitHubRepoMeta | null = null;
              const metaRes = await window.devlauncher.clone.fetchMeta(
                r.repoRef.owner,
                r.repoRef.repo,
              );
              if (!("error" in metaRes)) meta = metaRes;
              setCloneFlowSession({
                repoRef: r.repoRef,
                repoMeta: meta,
                option: option ?? "full_setup",
              });
            }}
          />
        )}
        {page === "settings" && <SettingsPage onBack={() => setPage("home")} />}
      </Layout>
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        projects={projects}
        onSelectProject={(id) => {
          handleSelectProject(id);
          setCommandPaletteOpen(false);
        }}
        onOpenCloneFlow={(params) => {
          setCloneFlowSession({
            repoRef: params.repoRef,
            repoMeta: params.repoMeta,
            option: params.option,
            existingProjectId: params.existingProjectId,
            existingPath: params.existingPath,
          });
          setCommandPaletteOpen(false);
        }}
      />
      {crashToast && (
        <CrashToast
          projectName={crashToast.projectName}
          exitCode={crashToast.exitCode}
          rootCauseHint={crashToast.rootCauseHint}
          onViewLogs={() => {
            handleSelectProject(crashToast.projectId);
            setCrashToast(null);
          }}
          onDismiss={() => setCrashToast(null)}
        />
      )}
      {launchErrorToast && (
        <LaunchErrorToast
          message={launchErrorToast}
          onDismiss={() => setLaunchErrorToast(null)}
        />
      )}
    </>
  );
}

function LaunchErrorToast({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  const [showDetails, setShowDetails] = useState(false);
  // Simple first: one short plain sentence up front, the rest behind "Show details".
  const { headline, details } = useMemo(
    () => simplifyErrorForDisplay(message),
    [message],
  );

  useEffect(() => {
    if (showDetails) return; // reading details — don't yank the toast away
    const t = setTimeout(onDismiss, 22_000);
    return () => clearTimeout(t);
  }, [onDismiss, showDetails]);
  return (
    <div
      className="fixed bottom-4 right-4 z-[9999] max-w-lg rounded-[var(--radius-lg)] border border-[rgb(var(--color-warning))]/60 bg-[rgb(var(--color-surface))] px-4 py-3 shadow-2xl"
      role="alert"
    >
      <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">
        Couldn't start app
      </p>
      <p className="mt-1 break-words text-left text-[12px] leading-relaxed text-[rgb(var(--color-text-secondary))]">
        {headline}
      </p>
      {showDetails && details && (
        <p className="mt-2 max-h-[min(50vh,20rem)] overflow-y-auto whitespace-pre-wrap break-words text-left text-[12px] leading-relaxed text-[rgb(var(--color-text-secondary))]">
          {details}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        {details && (
          <button
            type="button"
            onClick={() => setShowDetails((v) => !v)}
            className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
          >
            {showDetails ? "Hide details" : "Show details"}
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

function CrashToast({
  projectName,
  exitCode,
  rootCauseHint,
  onViewLogs,
  onDismiss,
}: {
  projectName: string;
  exitCode: number;
  rootCauseHint?: RootCauseHint;
  onViewLogs: () => void;
  onDismiss: () => void;
}) {
  useEffect(() => {
    const t = setTimeout(onDismiss, 12_000);
    return () => clearTimeout(t);
  }, [onDismiss]);
  return (
    <div
      className="fixed bottom-4 right-4 z-[9999] flex max-w-md flex-col gap-2 rounded-lg border border-[rgb(var(--color-danger))]/40 bg-[rgb(var(--color-surface))] px-4 py-3 shadow-lg"
      role="alert"
    >
      <p className="text-[13px] font-medium text-[rgb(var(--color-text))]">
        {projectName} stopped unexpectedly (exit code {exitCode})
      </p>
      {rootCauseHint ? (
        <>
          <p className="text-[12px] font-medium text-[rgb(var(--color-text))]">
            {rootCauseHint.headline}
          </p>
          <p className="text-[12px] leading-relaxed text-[rgb(var(--color-text-secondary))]">
            {rootCauseHint.suggestion}
          </p>
        </>
      ) : (
        <p className="text-[12px] leading-relaxed text-[rgb(var(--color-text-secondary))]">
          {shortCrashExitHint()}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onViewLogs}
          className="rounded bg-[rgb(var(--color-accent))] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90"
        >
          View logs
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
