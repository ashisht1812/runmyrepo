import { useState, useEffect, useCallback } from 'react';
import type { Project, ProjectSession, RunningInstance, HealthCheckIssue } from '@devlauncher/shared';
import { ProjectDetail } from '../components/project/ProjectDetail';
import { Dashboard } from '../components/dashboard/Dashboard';
import { CloneFlowView } from '../components/clone/CloneFlowView';
import { showLaunchError } from '../lib/launch-error-toast';
import type { CloneFlowSession } from '../App';

const RESUME_COUNT = 3;
const RECENT_COUNT = 5;

interface HomePageProps {
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  projects: Project[];
  runningInstances: RunningInstance[];
  needsSetupIds?: Set<string>;
  cloneFlowSession: CloneFlowSession | null;
  onCloseCloneFlow: () => void;
  onOpenCloneFlowFromUrl?: (url: string, option?: 'full_setup' | 'clone_only' | 'preview') => void | Promise<void>;
  onOpenCommandPalette?: () => void;
}

export function HomePage({
  selectedId,
  onSelect,
  projects,
  runningInstances,
  needsSetupIds = new Set(),
  cloneFlowSession,
  onCloseCloneFlow,
  onOpenCloneFlowFromUrl,
  onOpenCommandPalette: _onOpenCommandPalette,
}: HomePageProps) {
  const [sessions, setSessions] = useState<Record<string, ProjectSession | null>>({});
  const [errorSessionIds, setErrorSessionIds] = useState<Set<string>>(new Set());
  const [dashboardLoading, setDashboardLoading] = useState(true);
  const [healthAttentionItems, setHealthAttentionItems] = useState<Array<{ projectId: string; issues: HealthCheckIssue[] }>>([]);
  const [gitStatus, setGitStatus] = useState<{ available: boolean; version: string | null } | null>(null);

  const loadDashboard = useCallback(async () => {
    setDashboardLoading(true);
    const idsWithError = await window.devlauncher.launch.getProjectIdsWithErrorSession();
    setErrorSessionIds(new Set(idsWithError));
    const ids = [...new Set(projects.slice(0, Math.max(RESUME_COUNT, RECENT_COUNT)).map((p) => p.id))];
    const sessionMap = ids.length > 0 ? await window.devlauncher.launch.getLastSessions(ids) : {};
    setSessions(sessionMap);
    setDashboardLoading(false);
  }, [projects]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (selectedId) return;
    loadDashboard();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsub = window.devlauncher.launch.onState(() => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => loadDashboard(), 300);
    });
    return () => {
      unsub();
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, [selectedId, loadDashboard]);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      window.devlauncher.health.getCachedForDashboard().then((items) => {
        if (!cancelled) setHealthAttentionItems(items);
      });
    load();
    const interval = setInterval(load, 35000);
    const onHealthUpdated = () => load();
    window.addEventListener('health-updated', onHealthUpdated);
    return () => {
      cancelled = true;
      clearInterval(interval);
      window.removeEventListener('health-updated', onHealthUpdated);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    window.devlauncher.app.checkGit().then((result) => {
      if (!cancelled) setGitStatus(result);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleResume = useCallback(
    async (projectId: string) => {
      onSelect(projectId);
      const result = await window.devlauncher.launch.resumeProject(projectId);
      if (result?.status === 'error' && result?.lastError) {
        showLaunchError(result.lastError);
      }
    },
    [onSelect]
  );

  const sortedByOpened = useCallback(() => {
    return [...projects].sort((a, b) => {
      const ta = a.lastOpenedAt ? new Date(a.lastOpenedAt).getTime() : 0;
      const tb = b.lastOpenedAt ? new Date(b.lastOpenedAt).getTime() : 0;
      return tb - ta;
    });
  }, [projects]);

  const validByOpened = sortedByOpened().filter((p) => p.status !== 'missing');
  const resumeProjects = validByOpened.slice(0, RESUME_COUNT);
  const heroId = validByOpened[0]?.id;
  const recentProjects = heroId
    ? validByOpened.filter((p) => p.id !== heroId).slice(0, 3)
    : validByOpened.slice(0, 3);
  const changedProjects = projects.filter((p) => p.changedSinceLastOpened === true);
  const attentionProjects = projects.filter(
    (p) => p.status === 'missing' || errorSessionIds.has(p.id)
  );
  const activeProjects = runningInstances.filter(
    (r) => r.status === 'running' || r.status === 'starting'
  );

  if (cloneFlowSession) {
    return (
      <CloneFlowView
        repoRef={cloneFlowSession.repoRef}
        repoMeta={cloneFlowSession.repoMeta}
        option={cloneFlowSession.option}
        onClose={onCloseCloneFlow}
        onSelectProject={(id) => {
          onSelect(id);
          onCloseCloneFlow();
        }}
        onRunProject={async (projectId) => {
          const profiles = await window.devlauncher.inventory.launchProfiles(projectId);
          const defaultProfile = profiles.find((p) => p.isDefault) ?? profiles[0];
          if (defaultProfile) {
            const result = await window.devlauncher.launch.start(projectId, defaultProfile.id);
            if (result && 'error' in result) {
              showLaunchError(result.error);
            }
          }
          onSelect(projectId);
          onCloseCloneFlow();
        }}
      />
    );
  }

  return (
    <div className="flex flex-1 flex-col min-h-0 bg-[rgb(var(--color-bg))]">
      {selectedId ? (
        <ProjectDetail
          projectId={selectedId}
          onClose={() => onSelect(null)}
        />
      ) : (
        <>
          {gitStatus?.available === false && (
            <div className="mx-auto mt-4 w-full max-w-5xl px-4 sm:px-6">
              <div className="rounded-[var(--radius-md)] border border-[rgb(var(--color-warning))]/50 bg-[rgb(var(--color-warning))]/10 px-4 py-3 text-[13px] text-[rgb(var(--color-text))]">
                Git is not installed on this machine. Install Git before cloning repositories into runmyrepo.
              </div>
            </div>
          )}
          <Dashboard
            resumeProjects={resumeProjects}
            recentProjects={recentProjects}
            attentionProjects={attentionProjects}
            healthAttentionItems={healthAttentionItems}
            changedProjects={changedProjects}
            activeProjects={activeProjects}
            projects={projects}
            sessions={sessions}
            errorSessionIds={errorSessionIds}
            needsSetupIds={needsSetupIds}
            onSelect={onSelect}
            onResume={handleResume}
            onOpenCloneFlow={onOpenCloneFlowFromUrl}
            loading={dashboardLoading}
          />
        </>
      )}
    </div>
  );
}
