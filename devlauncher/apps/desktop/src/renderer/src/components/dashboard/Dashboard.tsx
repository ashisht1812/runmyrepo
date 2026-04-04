import { useState, useEffect, useMemo, useCallback, type KeyboardEvent } from 'react';
import type { Project, ProjectSession, RunningInstance, ProjectHealth, HealthCheckIssue, ScanRoot } from '@devlauncher/shared';
import { relativeTime, getProjectDisplayName, truncateWithEllipsis, isBareDriveOrGhostProject } from '../../lib/utils';

const MAX_SCAN_ROOTS = 10;

function isBareDriveRoot(p: string): boolean {
  const norm = p.replace(/[/\\]+$/, '').trim();
  return /^[A-Z]:$/i.test(norm) || norm.length <= 3;
}

function isSystemDriveBare(p: string): boolean {
  const norm = p.replace(/[/\\]+$/, '').trim().toUpperCase();
  return (norm === 'C' || norm === 'C:') && isBareDriveRoot(p);
}

function CloneHeroCard({
  showGlow,
  cloneUrlInput,
  onCloneUrlChange,
  cloneUrlError,
  cloneSubmitting,
  onSubmit,
  onKeyDown,
}: {
  showGlow: boolean;
  cloneUrlInput: string;
  onCloneUrlChange: (value: string) => void;
  cloneUrlError: string | null;
  cloneSubmitting: boolean;
  onSubmit: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const [whatHappensOpen, setWhatHappensOpen] = useState(false);
  const [repoHelpOpen, setRepoHelpOpen] = useState(false);

  useEffect(() => {
    if (!whatHappensOpen && !repoHelpOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWhatHappensOpen(false);
        setRepoHelpOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [whatHappensOpen, repoHelpOpen]);

  return (
    <>
      <section className="relative mb-8">
        {showGlow && (
          <div
            className="absolute inset-0 pointer-events-none rounded-[var(--radius-xl)] opacity-40"
            style={{
              background:
                'radial-gradient(ellipse 80% 60% at 50% 0%, rgb(var(--color-accent) / 0.15), transparent 70%)',
            }}
            aria-hidden
          />
        )}
        <div
          className="relative rounded-[var(--radius-xl)] bg-[rgb(var(--color-surface))] p-6 sm:p-8"
          style={{ border: '0.5px solid rgba(255,255,255,0.07)', boxShadow: '0 0 0 1px rgba(255,255,255,0.05)' }}
        >

          <h1 className="hero-heading text-center font-mono text-[48px] sm:text-[52px] leading-tight tracking-tight">
            <span className="text-[#64748B]">{'{ '}</span>
            <span className="text-[#F1F5F9] font-semibold">run</span>
            <span className="text-[#64748B]">:</span>
            <span className="text-[#22C55E]">{'"myrepo"'}</span>
            <span className="text-[#64748B]">{' }'}</span>
          </h1>
          <p className="mt-2 text-[14px] text-[rgb(var(--color-text-secondary))]">
            We will: clone the repo · install dependencies · configure environment · start the app
          </p>
          <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-[rgb(var(--color-text-secondary))]">
            <span className="font-medium text-[rgb(var(--color-text))]">No manual setup</span>
            <span className="text-[rgb(var(--color-text-tertiary))]" aria-hidden>
              ·
            </span>
            <span className="font-medium text-[rgb(var(--color-text))]">Works with most stacks</span>
            <span className="text-[rgb(var(--color-text-tertiary))]" aria-hidden>
              ·
            </span>
            <span className="font-medium text-[rgb(var(--color-text))]">Shows costs before you run</span>
          </p>
          <p className="mt-4 rounded-[var(--radius-md)] border border-[rgb(var(--color-accent))]/35 bg-[rgb(var(--color-accent))]/12 px-3 py-2.5 text-[13px] leading-snug text-[rgb(var(--color-text))]">
            <span className="font-semibold text-[rgb(var(--color-accent))]">Before you clone: </span>
            we show repo size and what setup will do so you are not surprised by disk or time — a quick upfront preview in the next step.
          </p>
          <div className="mt-5 flex flex-wrap gap-3 items-stretch sm:items-center">
            <div className="flex min-w-0 flex-1 basis-full sm:basis-0 sm:min-w-[240px] gap-2 items-center">
              <input
                type="text"
                value={cloneUrlInput}
                onChange={(e) => onCloneUrlChange(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="https://github.com/cruip/open-react-template"
                className="min-w-0 flex-1 rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-4 py-3 text-[14px] text-[rgb(var(--color-text))] placeholder:text-[rgb(var(--color-text-tertiary))] focus:border-[rgb(var(--color-accent))] focus:outline-none focus:ring-2 focus:ring-[rgb(var(--color-accent))]/20"
                aria-label="GitHub repository URL"
              />
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setRepoHelpOpen((o) => !o)}
                  aria-expanded={repoHelpOpen}
                  aria-label="Which repositories work best?"
                  className="flex h-11 w-11 items-center justify-center rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] text-[15px] font-semibold text-[rgb(var(--color-text-secondary))] hover:bg-white/5 hover:text-[rgb(var(--color-text))]"
                >
                  ?
                </button>
                {repoHelpOpen && (
                  <div
                    className="absolute right-0 z-20 mt-2 w-[min(100vw-2rem,20rem)] rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-3 text-[12px] leading-relaxed text-[rgb(var(--color-text-secondary))] shadow-xl"
                    role="note"
                  >
                    Best results: public or private <strong className="text-[rgb(var(--color-text))]">GitHub</strong> repos with npm, pnpm, or yarn.
                    Monorepos and Docker-based apps are fine; unusual or proprietary build systems may need extra steps in the repo.
                  </div>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onSubmit}
              disabled={!cloneUrlInput.trim() || cloneSubmitting}
              className={`min-h-[44px] shrink-0 rounded-[var(--radius-md)] px-6 py-2.5 text-[14px] font-medium ${
                cloneUrlInput.trim() && !cloneSubmitting
                  ? 'bg-[#22c55e] text-black font-semibold hover:bg-[#16a34a]'
                  : 'bg-[rgb(var(--color-border))]/50 text-[rgb(var(--color-text-tertiary))] cursor-not-allowed'
              }`}
            >
              {cloneSubmitting ? 'Opening…' : 'Run this project'}
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              type="button"
              onClick={() => setWhatHappensOpen(true)}
              className="text-[12px] font-medium text-[rgb(var(--color-accent))] hover:underline"
            >
              What will happen?
            </button>
            <span className="text-[11px] text-[rgb(var(--color-text-tertiary))]">Step-by-step before you continue</span>
          </div>
          <p className="mt-2 text-[11px] text-[rgb(var(--color-text-tertiary))]">
            We set everything up and surface issues so you can fix them quickly.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-[rgb(var(--color-text-tertiary))]">
            <span
              className="inline-flex items-center gap-2"
              title="Open the command palette to search projects and actions"
            >
              <kbd className="rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-1.5 py-0.5 font-mono text-[10px]">
                Ctrl K
              </kbd>
              <span className="text-[rgb(var(--color-text-secondary))]">Open command palette</span>
            </span>
            <span className="hidden sm:inline text-white/15" aria-hidden>
              ·
            </span>
            <span className="text-[rgb(var(--color-text-secondary))]">Auto-detects stack &amp; dependencies</span>
          </div>
          {cloneUrlError && (
            <p className="mt-2 text-[12px] text-[rgb(var(--color-danger))]">{cloneUrlError}</p>
          )}
        </div>
      </section>
      {whatHappensOpen && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/55 p-4"
          role="presentation"
          onClick={() => setWhatHappensOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="what-will-happen-title"
            className="max-h-[90vh] w-full max-w-md overflow-auto rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="what-will-happen-title" className="text-[16px] font-semibold text-[rgb(var(--color-text))]">
              What will happen?
            </h2>
            <ol className="mt-4 list-decimal space-y-3 pl-5 text-[13px] text-[rgb(var(--color-text-secondary))]">
              <li>
                <span className="font-medium text-[rgb(var(--color-text))]">Analyze the repo</span> — detect stack, scripts, ports, and env needs.
              </li>
              <li>
                <span className="font-medium text-[rgb(var(--color-text))]">Prepare the environment</span> — clone, install dependencies, and surface .env steps.
              </li>
              <li>
                <span className="font-medium text-[rgb(var(--color-text))]">Launch &amp; connect</span> — start the app and show the URL when it is ready.
              </li>
            </ol>
            <button
              type="button"
              onClick={() => setWhatHappensOpen(false)}
              className="mt-6 w-full rounded-[var(--radius-md)] bg-[rgb(var(--color-accent))] py-2.5 text-[13px] font-medium text-white hover:opacity-90"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function LocalFolderScanCard() {
  const [folderPath, setFolderPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingBareDrive, setPendingBareDrive] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const flashSuccess = useCallback((msg: string) => {
    setSuccessMsg(msg);
    setTimeout(() => setSuccessMsg(null), 5000);
  }, []);

  const addRootAndScan = useCallback(
    async (pathToAdd: string) => {
      setError(null);
      setPendingBareDrive(null);
      const normalized = pathToAdd.replace(/\//g, '\\').trim();
      const settings = await window.devlauncher.settings.get();
      if (settings.scanRoots.length >= MAX_SCAN_ROOTS) {
        setError('Maximum 10 scan roots allowed. Remove one in Settings.');
        return;
      }
      if (settings.scanRoots.some((r) => r.path === normalized)) {
        setError('This folder is already a scan root.');
        return;
      }
      const isCloudPath = /OneDrive|Dropbox|Google Drive|iCloud/i.test(normalized);
      try {
        const newRoot: ScanRoot = {
          path: normalized,
          enabled: true,
          maxDepth: settings.defaultMaxDepth,
          addedAt: new Date().toISOString(),
        };
        const next = { ...settings, scanRoots: [...settings.scanRoots, newRoot] };
        const result = await window.devlauncher.settings.save(next);
        if (result && typeof result === 'object' && 'error' in result && typeof (result as { error: string }).error === 'string') {
          setError((result as { error: string }).error);
          return;
        }
        const warnings = (result as { warnings?: string[] }).warnings;
        if (warnings?.length) {
          flashSuccess(`${warnings.join(' ')} Scanning…`);
        } else if (isCloudPath) {
          flashSuccess(
            'Folder added. Cloud-synced paths can be slower — a local folder is often better. Scanning…',
          );
        } else {
          flashSuccess('Scan started. Projects will appear in the sidebar as they are found.');
        }
        await window.devlauncher.scan.start();
        setFolderPath('');
      } catch {
        setError('Could not add folder. Check the path and try again.');
      }
    },
    [flashSuccess],
  );

  const runAdd = async (path: string) => {
    setBusy(true);
    try {
      await addRootAndScan(path);
    } finally {
      setBusy(false);
    }
  };

  const handleAddAndScan = async () => {
    const raw = folderPath.trim();
    if (!raw || busy) return;
    const path = raw.replace(/\//g, '\\');
    if (isSystemDriveBare(path)) {
      setError('Scanning the system drive (C:\\) is not allowed. Choose a project folder instead.');
      return;
    }
    if (isBareDriveRoot(path)) {
      setPendingBareDrive(path);
      return;
    }
    await runAdd(path);
  };

  const handleChooseFolder = async () => {
    setError(null);
    const result = await window.devlauncher.dialog.showOpenDirectory();
    if (result.cancelled) return;
    const path = result.path.replace(/\//g, '\\');
    setFolderPath(path);
    setPendingBareDrive(null);
    if (isSystemDriveBare(path)) {
      setError('Scanning the system drive (C:\\) is not allowed. Choose a specific folder.');
      return;
    }
    if (isBareDriveRoot(path)) {
      setPendingBareDrive(path);
    }
  };

  return (
    <section className="mb-8 border-t border-[rgb(var(--color-border))]/70 pt-8">
      <div
        className="rounded-[var(--radius-xl)] border border-[rgb(var(--color-border))]/80 bg-[rgb(var(--color-bg))] p-6 sm:p-8"
        style={{ boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.04)' }}
      >
        <p className="text-[13px] font-medium text-[rgb(var(--color-text-secondary))] mb-2">
          Run an existing local project
        </p>
        <p className="text-[14px] text-[rgb(var(--color-text-secondary))]">
          Add a folder on your computer. We search inside it for dev projects (same as a scan root in Settings) and start a scan right away.
        </p>
        <div className="mt-5 flex flex-wrap gap-3 items-center">
          <input
            type="text"
            value={folderPath}
            onChange={(e) => {
              setFolderPath(e.target.value);
              setError(null);
              setPendingBareDrive(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleAddAndScan();
            }}
            placeholder="C:\\Users\\you\\Projects or browse…"
            className="flex-1 min-w-[240px] rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-4 py-3 text-[14px] font-mono text-[rgb(var(--color-text))] placeholder:text-[rgb(var(--color-text-tertiary))] placeholder:font-sans focus:border-[rgb(var(--color-accent))] focus:outline-none focus:ring-2 focus:ring-[rgb(var(--color-accent))]/20"
            aria-label="Folder path to scan"
          />
          <button
            type="button"
            onClick={() => void handleChooseFolder()}
            disabled={busy}
            className="min-h-[44px] shrink-0 rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-5 py-2.5 text-[14px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5 disabled:opacity-50"
          >
            Choose folder
          </button>
          <button
            type="button"
            onClick={() => void handleAddAndScan()}
            disabled={!folderPath.trim() || busy}
            className={`min-h-[44px] shrink-0 rounded-[var(--radius-md)] px-6 py-2.5 text-[14px] font-medium ${
              folderPath.trim() && !busy
                ? 'bg-[rgb(var(--color-accent))] text-white hover:opacity-90'
                : 'bg-[rgb(var(--color-border))]/50 text-[rgb(var(--color-text-tertiary))] cursor-not-allowed'
            }`}
          >
            {busy ? 'Working…' : 'Add & scan projects'}
          </button>
        </div>
        <p className="mt-2 text-[11px] text-[rgb(var(--color-text-tertiary))]">
          Does not move or delete files on disk. Manage scan roots anytime in Settings.
        </p>
        <p className="mt-2 text-[11px] leading-relaxed text-[rgb(var(--color-text-tertiary))]">
          Privacy: local scanning stays on your device — we don&apos;t upload your code from this step. Online features (updates, future sign-in) are separate and explicit.
        </p>
        {pendingBareDrive && (
          <div className="mt-3 rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-warning))]/10 px-4 py-3">
            <p className="text-[13px] text-[rgb(var(--color-text))]">
              Scanning an entire drive can be slow. Prefer a folder like {pendingBareDrive.replace(/[/\\]+$/, '')}
              \Projects. Continue with the whole drive?
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => pendingBareDrive && void runAdd(pendingBareDrive)}
                disabled={busy}
                className="rounded-[var(--radius-md)] bg-[rgb(var(--color-warning))] px-4 py-2 text-[12px] font-medium text-[rgb(var(--color-bg))] hover:opacity-90 disabled:opacity-50"
              >
                Add anyway
              </button>
              <button
                type="button"
                onClick={() => setPendingBareDrive(null)}
                className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] px-4 py-2 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/5"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        {error && <p className="mt-2 text-[12px] text-[rgb(var(--color-danger))]">{error}</p>}
        {successMsg && <p className="mt-2 text-[12px] text-[rgb(var(--color-success))]">{successMsg}</p>}
      </div>
    </section>
  );
}

interface DashboardProps {
  resumeProjects: Project[];
  recentProjects: Project[];
  attentionProjects: Project[];
  healthAttentionItems?: Array<{ projectId: string; issues: HealthCheckIssue[] }>;
  changedProjects: Project[];
  activeProjects: RunningInstance[];
  projects: Project[];
  sessions: Record<string, ProjectSession | null>;
  errorSessionIds: Set<string>;
  needsSetupIds?: Set<string>;
  onSelect: (projectId: string) => void;
  onResume: (projectId: string) => void;
  onOpenCloneFlow?: (url: string, option?: 'full_setup' | 'clone_only' | 'preview') => void | Promise<void>;
  loading?: boolean;
}

type AttentionType = 'missing' | 'failed_run' | 'missing_deps';
interface AttentionItem {
  project: Project;
  type: AttentionType;
}

function StatusBadge({ status }: { status: 'running' | 'stopped' | 'error' }) {
  const config = {
    running: {
      dot: 'bg-[rgb(var(--color-success))]',
      text: 'text-[rgb(var(--color-success))]',
      label: 'Running',
    },
    stopped: {
      dot: 'bg-[rgb(var(--color-text-tertiary))]',
      text: 'text-[rgb(var(--color-text-tertiary))]',
      label: 'Idle',
    },
    error: {
      dot: 'bg-[rgb(var(--color-danger))]',
      text: 'text-[rgb(var(--color-danger))]',
      label: 'Error',
    },
  };
  const { dot, text, label } = config[status];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-0.5 text-[11px] font-medium ${text}`}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot} ${status === 'running' ? 'animate-pulse' : ''}`} aria-hidden />
      {label}
    </span>
  );
}

export function Dashboard({
  resumeProjects,
  recentProjects,
  attentionProjects,
  healthAttentionItems = [],
  changedProjects,
  activeProjects,
  projects,
  sessions,
  errorSessionIds,
  needsSetupIds = new Set(),
  onSelect,
  onResume,
  onOpenCloneFlow,
  loading,
}: DashboardProps) {
  const [cloneUrlInput, setCloneUrlInput] = useState('');
  const [cloneUrlError, setCloneUrlError] = useState<string | null>(null);
  const [cloneSubmitting, setCloneSubmitting] = useState(false);
  const [healthByProjectId, setHealthByProjectId] = useState<Record<string, ProjectHealth>>({});

  const handleCloneSubmit = useCallback(
    async (option: 'full_setup' | 'clone_only' | 'preview' = 'full_setup') => {
      const url = cloneUrlInput.trim();
      if (!url || cloneSubmitting) return;
      setCloneSubmitting(true);
      try {
        const result = await window.devlauncher.clone.validateUrl(url);
        if (result.valid === false) {
          setCloneUrlError('Enter a valid GitHub URL (e.g., https://github.com/owner/repo)');
          return;
        }
        setCloneUrlError(null);
        await onOpenCloneFlow?.(url, option);
        setCloneUrlInput('');
      } catch (e) {
        const message = (e as Error)?.message?.trim();
        setCloneUrlError(message || 'Could not open clone flow. Please try again.');
      } finally {
        setCloneSubmitting(false);
      }
    },
    [cloneUrlInput, cloneSubmitting, onOpenCloneFlow]
  );

  useEffect(() => {
    const ids = [...new Set([...attentionProjects.map((p) => p.id), ...recentProjects.slice(0, 5).map((p) => p.id)])];
    if (ids.length === 0) return;
    let cancelled = false;
    window.devlauncher.health.getHealthForProjects(ids).then((map) => {
      if (!cancelled) setHealthByProjectId(map);
    });
    return () => { cancelled = true; };
  }, [attentionProjects, recentProjects]);

  const attentionItems = useMemo((): AttentionItem[] => {
    const seen = new Set<string>();
    const items: AttentionItem[] = [];
    for (const p of attentionProjects) {
      if (isBareDriveOrGhostProject(p)) continue;
      seen.add(p.id);
      items.push({ project: p, type: p.status === 'missing' ? 'missing' : 'failed_run' });
    }
    for (const p of recentProjects) {
      if (seen.has(p.id) || isBareDriveOrGhostProject(p)) continue;
      const h = healthByProjectId[p.id];
      if (h?.issues?.includes('missing_deps')) {
        seen.add(p.id);
        items.push({ project: p, type: 'missing_deps' });
      }
    }
    return items;
  }, [attentionProjects, recentProjects, healthByProjectId]);

  type DashboardAttentionRow = { kind: 'legacy'; project: Project; type: AttentionType } | { kind: 'health'; project: Project; issue: HealthCheckIssue };
  const { rows: needsAttentionRows, overflow: needsAttentionOverflow } = useMemo(() => {
    const rows: DashboardAttentionRow[] = [];
    for (const { project, type } of attentionItems) {
      rows.push({ kind: 'legacy', project, type });
    }
    const seenProjects = new Set(attentionItems.map((i) => i.project.id));
    for (const { projectId, issues } of healthAttentionItems) {
      if (seenProjects.has(projectId)) continue;
      const project = projects.find((p) => p.id === projectId);
      if (!project || isBareDriveOrGhostProject(project)) continue;
      seenProjects.add(projectId);
      for (const issue of issues) {
        rows.push({ kind: 'health', project, issue });
      }
    }
    rows.sort((a, b) => {
      const severityOrder = (s: string) => (s === 'error' ? 0 : s === 'warning' ? 1 : 2);
      const sa = a.kind === 'legacy' ? (a.type === 'missing' ? 'error' : 'warning') : a.issue.severity;
      const sb = b.kind === 'legacy' ? (b.type === 'missing' ? 'error' : 'warning') : b.issue.severity;
      return severityOrder(sa) - severityOrder(sb);
    });
    return { rows: rows.slice(0, 10), overflow: Math.max(0, rows.length - 10) };
  }, [attentionItems, healthAttentionItems, projects]);

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center p-12">
        <p className="text-[14px] text-[rgb(var(--color-text-tertiary))]">Loading…</p>
      </div>
    );
  }

  const catalogHasUserProjects = projects.some((p) => !isBareDriveOrGhostProject(p));
  const hasRunningInstances = activeProjects.length > 0;
  const showAcquisitionOnly = !catalogHasUserProjects && !hasRunningInstances;

  const handleCloneUrlKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') handleCloneSubmit('full_setup');
  };

  if (showAcquisitionOnly && onOpenCloneFlow) {
    return (
      <div className="flex flex-1 flex-col overflow-auto">
        <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6 xl:max-w-5xl">
          <CloneHeroCard
            showGlow
            cloneUrlInput={cloneUrlInput}
            onCloneUrlChange={(v) => {
              setCloneUrlInput(v);
              setCloneUrlError(null);
            }}
            cloneUrlError={cloneUrlError}
            cloneSubmitting={cloneSubmitting}
            onSubmit={() => handleCloneSubmit('full_setup')}
            onKeyDown={handleCloneUrlKeyDown}
          />
          <LocalFolderScanCard />
          <p className="text-[14px] text-[rgb(var(--color-text-tertiary))] text-center">
            Add a local folder above, paste a GitHub URL to clone, or configure more scan roots in Settings.
          </p>
        </div>
      </div>
    );
  }

  if (showAcquisitionOnly) {
    return (
      <div className="flex flex-1 flex-col overflow-auto">
        <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6 xl:max-w-5xl">
          <LocalFolderScanCard />
          <p className="text-[14px] text-[rgb(var(--color-text-tertiary))] text-center">
            No projects yet. Add a folder above or open Settings to add scan roots.
          </p>
        </div>
      </div>
    );
  }

  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const inactiveCount = projects.filter((p) => {
    const t = p.lastOpenedAt ? new Date(p.lastOpenedAt).getTime() : 0;
    return t > 0 && t < thirtyDaysAgo;
  }).length;

  const runningHero = resumeProjects.length > 0 && activeProjects.find((r) => r.projectId === resumeProjects[0].id);
  const hero = resumeProjects[0];
  const heroSession = hero ? sessions[hero.id] : null;

  return (
    <div className="flex-1 overflow-auto">
      <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6 xl:max-w-5xl">
        {/* 1. Clone hero — first thing users see (acquisition over retention) */}
        {onOpenCloneFlow && (
          <CloneHeroCard
            showGlow
            cloneUrlInput={cloneUrlInput}
            onCloneUrlChange={(v) => {
              setCloneUrlInput(v);
              setCloneUrlError(null);
            }}
            cloneUrlError={cloneUrlError}
            cloneSubmitting={cloneSubmitting}
            onSubmit={() => handleCloneSubmit('full_setup')}
            onKeyDown={handleCloneUrlKeyDown}
          />
        )}
        <LocalFolderScanCard />

        {/* 2. Running now + Resume — compact side-by-side cards */}
        {(activeProjects.length > 0 || (resumeProjects.length > 0 && hero)) && (
          <section className="mb-8">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {activeProjects.length > 0 && (() => {
                const inst = activeProjects[0];
                const proj = projects.find((p) => p.id === inst.projectId);
                const name = proj ? getProjectDisplayName(proj) : 'Project';
                const port = inst.detectedPorts?.[0];
                const url = inst.readyUrls?.[0];
                const host = url ? (() => { try { return new URL(url).host; } catch { return `:${port}`; } })() : (port ? `:${port}` : '');
                return (
                  <div
                    key={inst.id}
                    className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-l-4 border-l-[rgb(var(--color-success))]"
                  >
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-[rgb(var(--color-success))] mb-0.5">Running now</p>
                      <p className="text-[15px] font-bold text-[rgb(var(--color-text))] truncate">{name}</p>
                      <p className="text-[12px] text-[rgb(var(--color-text-tertiary))] font-mono">{host || 'Starting…'}</p>
                    </div>
                    {url && (
                      <button
                        type="button"
                        onClick={() => window.devlauncher.launch.openUrl(url)}
                        className="shrink-0 rounded-[var(--radius-md)] bg-[rgb(var(--color-primary))] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90"
                      >
                        Open
                      </button>
                    )}
                  </div>
                );
              })()}
              {resumeProjects.length > 0 && hero && (() => {
                const needsFix = needsSetupIds.has(hero.id) || errorSessionIds.has(hero.id);
                const buttonLabel = errorSessionIds.has(hero.id) ? 'Fix & Resume' : needsSetupIds.has(hero.id) ? 'Fix setup' : 'Resume';
                const openedMs = hero.lastOpenedAt ? new Date(hero.lastOpenedAt).getTime() : 0;
                const isRecentlyImported = openedMs > 0 && Date.now() - openedMs < 5 * 60 * 1000;
                return (
                  <div
                    className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-l-4 border-l-[rgb(var(--color-accent))]"
                    key={hero.id}
                  >
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-[rgb(var(--color-accent))] mb-0.5">
                        {isRecentlyImported ? 'Recently imported' : 'Resume'}
                      </p>
                      <p className="text-[15px] font-bold text-[rgb(var(--color-text))] truncate">{getProjectDisplayName(hero)}</p>
                      <p className="text-[12px] text-[rgb(var(--color-text-secondary))]">
                        {hero.type?.includes('node') ? 'Node' : ''}{hero.framework ? ` + ${hero.framework}` : ''} · {relativeTime(hero.lastOpenedAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onResume(hero.id)}
                      className={`shrink-0 rounded-[var(--radius-md)] px-4 py-2 text-[13px] font-medium text-white hover:opacity-90 ${
                        needsFix
                          ? 'bg-[#f59e0b] hover:bg-[#d97706]'
                          : 'bg-[rgb(var(--color-success))]'
                      }`}
                    >
                      {buttonLabel}
                    </button>
                  </div>
                );
              })()}
            </div>
          </section>
        )}

        {/* 2. Active now — green dot, localhost:port, Open + Stop */}
        {activeProjects.length > 0 && (
          <section className="mb-10">
            <h2 className="mb-3 text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
              Active now
            </h2>
            <ul className="space-y-2">
              {activeProjects.map((inst) => {
                const project = projects.find((p) => p.id === inst.projectId);
                const name = project ? getProjectDisplayName(project) : 'Project';
                const port = inst.detectedPorts?.[0];
                const url = inst.readyUrls?.[0];
                const host = url ? (() => { try { return new URL(url).host; } catch { return `:${port}`; } })() : `:${port}`;
                return (
                  <li
                    key={inst.id}
                    className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3 flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full bg-[rgb(var(--color-success))] animate-pulse shadow-[0_0_6px_rgb(var(--color-success))]" aria-hidden />
                      <span className="font-medium text-[rgb(var(--color-text))]">{name}</span>
                      <span className="text-[12px] text-[rgb(var(--color-text-tertiary))] font-mono">{host}</span>
                    </span>
                    <div className="flex items-center gap-2">
                      {url && (
                        <button
                          type="button"
                          onClick={() => window.devlauncher.launch.openUrl(url)}
                          className="rounded-[var(--radius-sm)] bg-[rgb(var(--color-primary))] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90"
                        >
                          Open
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => window.devlauncher.launch.stop(inst.id)}
                        className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/10"
                      >
                        Stop
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* 3. Needs attention — legacy + health cache (error/warning), limit 10 */}
        {needsAttentionRows.length > 0 && (
          <section className="mb-10">
            <h2 className="mb-3 text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
              Needs attention
            </h2>
            <ul className="space-y-2">
              {needsAttentionRows.map((row, idx) => {
                if (row.kind === 'legacy') {
                  const { project, type } = row;
                  const displayName = getProjectDisplayName(project);
                  const config = type === 'missing'
                    ? { message: `${displayName} Path not found. Folder may have been moved.`, button: 'Fix path', onClick: () => onSelect(project.id), severity: 'error' as const }
                    : type === 'missing_deps'
                      ? {
                          message: `${displayName} node_modules missing`,
                          button: 'npm install',
                          onClick: async () => {
                            const result = await window.devlauncher.setup.runAutomatedStep(project.id, 'dep_node');
                            if (result.success) {
                              window.dispatchEvent(new CustomEvent('setup-updated'));
                              window.dispatchEvent(new CustomEvent('health-updated'));
                            } else {
                              window.alert(result.errorMessage ?? 'Install failed');
                            }
                          },
                          severity: 'error' as const,
                        }
                      : { message: `${displayName} Last run exited with error`, button: 'View logs', onClick: () => onSelect(project.id), severity: 'warning' as const };
                  return (
                    <li
                      key={`legacy-${project.id}-${type}`}
                      className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <span className="flex items-center gap-2 text-[13px] text-[rgb(var(--color-text))]">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${config.severity === 'error' ? 'bg-[rgb(var(--color-danger))]' : 'bg-[rgb(var(--color-warning))]'}`} aria-hidden />
                        {config.message}
                      </span>
                      <button
                        type="button"
                        onClick={config.onClick}
                        className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/10"
                      >
                        {config.button}
                      </button>
                    </li>
                  );
                }
                const { project, issue } = row;
                const displayName = getProjectDisplayName(project);
                return (
                  <li
                    key={`health-${project.id}-${issue.type}-${idx}`}
                    className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <span className="flex items-center gap-2 text-[13px] text-[rgb(var(--color-text))]">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${issue.severity === 'error' ? 'bg-[rgb(var(--color-danger))]' : 'bg-[#f59e0b]'}`}
                        aria-hidden
                      />
                      <strong>{displayName}</strong>
                      <span>{issue.title}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => onSelect(project.id)}
                      className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text))] hover:bg-white/10"
                    >
                      {issue.fixLabel}
                    </button>
                  </li>
                );
              })}
            </ul>
            {needsAttentionOverflow > 0 && (
              <p className="mt-2 text-[11px] text-[rgb(var(--color-text-tertiary))]">
                and {needsAttentionOverflow} more — open a project to see health issues
              </p>
            )}
          </section>
        )}

        {/* 4. Recently cloned — always auto-added to catalog after clone */}
        {projects.some((p) => p.githubUrl && p.status !== 'missing') && (
          <section className="mb-10">
            <h2 className="mb-3 text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
              Recently cloned
            </h2>
            <ul className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border-subtle))] bg-[rgb(var(--color-surface))] divide-y divide-[rgb(var(--color-border-subtle))]">
              {[...projects]
                .filter((p) => Boolean(p.githubUrl) && p.status !== 'missing')
                .sort((a, b) => {
                  const ta = a.lastOpenedAt ? new Date(a.lastOpenedAt).getTime() : 0;
                  const tb = b.lastOpenedAt ? new Date(b.lastOpenedAt).getTime() : 0;
                  return tb - ta;
                })
                .slice(0, 5)
                .map((project) => {
                  const displayName = getProjectDisplayName(project);
                  return (
                    <li key={`cloned-${project.id}`}>
                      <button
                        type="button"
                        onClick={() => onSelect(project.id)}
                        className="flex w-full flex-col items-start px-4 py-3 text-left transition-colors duration-150 hover:bg-white/5"
                      >
                        <span className="block w-full truncate text-[15px] font-bold tracking-tight text-[rgb(var(--color-text))]" title={displayName}>
                          {truncateWithEllipsis(displayName, 45)}
                        </span>
                        <span className="mt-0.5 block text-[11px] text-[rgb(var(--color-text-secondary))]">
                          {relativeTime(project.lastOpenedAt)}
                        </span>
                        {project.githubUrl && (
                          <span className="mt-1 block font-mono text-[11px] text-[rgb(var(--color-text-tertiary))] truncate w-full" title={project.githubUrl}>
                            {project.githubUrl}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
            </ul>
          </section>
        )}

        {/* 4. Recently used — 3 cards horizontal with tech tags */}
        {recentProjects.length > 0 && (
          <section className="mb-10">
            <h2 className="mb-3 text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
              Recently used
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {recentProjects.slice(0, 3).map((project) => {
                const displayName = getProjectDisplayName(project);
                return (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => onSelect(project.id)}
                    className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] p-4 text-left transition-colors hover:bg-white/5"
                  >
                    <span className="block text-[15px] font-bold tracking-tight text-[rgb(var(--color-text))] truncate" title={displayName}>
                      {truncateWithEllipsis(displayName, 28)}
                    </span>
                    <span className="mt-1 block text-[12px] text-[rgb(var(--color-text-secondary))]">
                      {relativeTime(project.lastOpenedAt)}
                    </span>
                    <div className="mt-2 flex flex-wrap gap-1">
                      <span className="rounded bg-[rgb(var(--color-accent))]/20 px-1.5 py-0.5 text-[10px] font-medium text-[rgb(var(--color-accent))]">
                        {project.type === 'docs_playbook'
                          ? 'Docs'
                          : project.type?.includes('node')
                            ? 'Node'
                            : project.type ?? '—'}
                      </span>
                      {project.framework && (
                        <span className="rounded bg-[rgb(var(--color-success))]/20 px-1.5 py-0.5 text-[10px] font-medium text-[rgb(var(--color-success))]">
                          {project.framework}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* 5. Changed since last opened */}
        {changedProjects.length > 0 && (
          <section className="mb-10">
            <h2 className="mb-3 text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
              Changed since last opened
            </h2>
            <ul className="rounded-[var(--radius-lg)] border border-[rgb(var(--color-border-subtle))] bg-[rgb(var(--color-surface))] divide-y divide-[rgb(var(--color-border-subtle))]">
              {changedProjects.slice(0, 5).map((project) => {
                const displayName = getProjectDisplayName(project);
                return (
                  <li key={project.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(project.id)}
                      className="flex w-full flex-col items-start px-4 py-3 text-left transition-colors duration-150 hover:bg-white/5"
                    >
                      <span className="block w-full truncate text-[15px] font-bold tracking-tight text-[rgb(var(--color-text))]" title={displayName}>
                        {truncateWithEllipsis(displayName, 45)}
                      </span>
                      <span className="mt-0.5 block font-mono text-[11px] text-[rgb(var(--color-text-tertiary))] truncate w-full" title={project.path}>
                        {project.path}
                      </span>
                      <span className="mt-1 text-[11px] font-medium text-[rgb(var(--color-warning))]">
                        Config changed
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* 6. Insights — card with blue info icon, archive suggestion */}
        {inactiveCount > 0 && (
          <section className="mb-10">
            <h2 className="mb-3 text-[11px] font-medium text-[rgb(var(--color-text-tertiary))]">
              Insights
            </h2>
            <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-4 py-3 flex items-start gap-3">
              <svg className="h-5 w-5 shrink-0 text-[rgb(var(--color-primary))]" fill="currentColor" viewBox="0 0 20 20" aria-hidden>
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
              </svg>
              <p className="text-[13px] text-[rgb(var(--color-text-secondary))]">
                {inactiveCount} project{inactiveCount !== 1 ? 's' : ''} haven&apos;t been opened in 30+ days. You can archive them to keep the list clean.
              </p>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
