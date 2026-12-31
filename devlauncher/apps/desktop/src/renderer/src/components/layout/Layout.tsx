import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import type { RunningInstance, Project } from '@devlauncher/shared';
import { Header } from './Header';
import { LogsPanel } from './LogsPanel';
import { ProjectSidebar } from '../inventory/ProjectSidebar';
import { getProjectDisplayName, isBareDriveOrGhostProject } from '../../lib/utils';

/** Viewport at or below this width uses a slide-over sidebar + backdrop (typical narrow laptop / small window). */
const NARROW_LAYOUT_MAX_PX = 1023;

function useNarrowLayout(maxWidthPx: number): boolean {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(`(max-width: ${maxWidthPx}px)`).matches : false
  );
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${maxWidthPx}px)`);
    const apply = () => setNarrow(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [maxWidthPx]);
  return narrow;
}

type Page = 'home' | 'settings';

interface LayoutProps {
  currentPage: Page;
  onNavigate: (page: Page) => void;
  children: ReactNode;
  runningInstances: RunningInstance[];
  projects: Project[];
  needsSetupIds?: Set<string>;
  attentionCount?: number;
  selectedProjectId: string | null;
  onSelectProject: (id: string | null) => void;
  onOpenCommandPalette?: () => void;
  /** When set, window title shows "Cloning {repo}..." */
  cloneFlowRepoName?: string | null;
  /** Hides the sidebar for clean screenshots/recordings. Toggle with Ctrl+Shift+D. */
  demoMode?: boolean;
}

export function Layout({
  currentPage,
  onNavigate,
  children,
  runningInstances,
  projects,
  needsSetupIds = new Set(),
  attentionCount = 0,
  selectedProjectId,
  onSelectProject,
  onOpenCommandPalette,
  cloneFlowRepoName = null,
  demoMode = false,
}: LayoutProps) {
  const narrowLayout = useNarrowLayout(NARROW_LAYOUT_MAX_PX);
  const hasUserProjects = useMemo(
    () => projects.some((p) => !isBareDriveOrGhostProject(p)),
    [projects],
  );
  const [sidebarHidden, setSidebarHidden] = useState(true);
  const effectiveSidebarHidden = demoMode || sidebarHidden;
  const hadProjectsRef = useRef<boolean | null>(null);

  // On a narrow window the sidebar covers the page, so it only opens when the user asks.
  useEffect(() => {
    const prev = hadProjectsRef.current;
    hadProjectsRef.current = hasUserProjects;
    if (prev === null) {
      setSidebarHidden(!hasUserProjects || narrowLayout);
      return;
    }
    if (!prev && hasUserProjects && !narrowLayout) setSidebarHidden(false);
    if (prev && !hasUserProjects) setSidebarHidden(true);
  }, [hasUserProjects, narrowLayout]);

  const handleSelectProject = useCallback(
    (id: string | null) => {
      onSelectProject(id);
      if (narrowLayout) setSidebarHidden(true);
    },
    [narrowLayout, onSelectProject]
  );

  useEffect(() => {
    if (!narrowLayout || sidebarHidden) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setSidebarHidden(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [narrowLayout, sidebarHidden]);

  useEffect(() => {
    document.title =
      cloneFlowRepoName
        ? `runmyrepo — Cloning ${cloneFlowRepoName}…`
        : currentPage === 'settings'
          ? 'runmyrepo — Settings'
          : selectedProjectId
            ? (() => {
                const project = projects.find((p) => p.id === selectedProjectId);
                return project ? `runmyrepo — ${getProjectDisplayName(project)}` : `runmyrepo — ${selectedProjectId}`;
              })()
            : 'runmyrepo';
    if (!window.devlauncher?.app?.setWindowTitle) return;
    void window.devlauncher.app.setWindowTitle(document.title);
  }, [currentPage, selectedProjectId, projects, cloneFlowRepoName]);

  return (
    <div className="flex h-full flex-col bg-[rgb(var(--color-bg))]">
      <Header
        currentPage={currentPage}
        onNavigate={onNavigate}
        runningInstances={runningInstances}
        projects={projects}
        attentionCount={attentionCount}
        onOpenCommandPalette={onOpenCommandPalette}
        sidebarHidden={effectiveSidebarHidden}
        onToggleSidebar={() => setSidebarHidden((h) => !h)}
        narrowLayout={narrowLayout}
      />
      <div className="relative flex flex-1 min-h-0">
        {narrowLayout && !effectiveSidebarHidden && (
          <button
            type="button"
            className="fixed inset-0 top-14 z-30 bg-black/50"
            aria-label="Close project list"
            onClick={() => setSidebarHidden(true)}
          />
        )}
        <aside
          className={[
            'flex flex-col border-r border-[rgb(var(--color-sidebar-border))] bg-[rgb(var(--color-sidebar))] shadow-[inset_1px_0_0_0_rgba(255,255,255,0.04)] transition-[transform,width,opacity,border-color,box-shadow] duration-200 ease-out',
            narrowLayout
              ? `fixed left-0 top-14 z-40 w-[min(17.5rem,88vw)] shadow-xl ${
                  effectiveSidebarHidden ? '-translate-x-full pointer-events-none opacity-0' : 'translate-x-0 opacity-100'
                } h-[calc(100dvh-3.5rem-2.75rem)]`
              : `relative shrink-0 ${
                  effectiveSidebarHidden
                    ? 'w-0 min-w-0 overflow-hidden border-transparent opacity-0 pointer-events-none'
                    : 'w-60 opacity-100 lg:w-72 xl:w-80'
                }`,
          ].join(' ')}
        >
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ProjectSidebar
              projects={projects}
              runningInstances={runningInstances}
              needsSetupIds={needsSetupIds}
              selectedId={currentPage === 'settings' ? null : selectedProjectId}
              onSelect={handleSelectProject}
              hideCloneButton={
                currentPage === 'settings' ||
                (currentPage === 'home' && selectedProjectId === null)
              }
              onOpenCommandPalette={onOpenCommandPalette}
            />
          </div>
        </aside>
        <main className="min-w-0 flex flex-1 flex-col overflow-x-hidden overflow-y-auto pb-12">
          <div
            key={`${currentPage}-${selectedProjectId ?? ''}`}
            className="flex-1 flex flex-col min-h-0 view-animate-in"
          >
            {children}
          </div>
        </main>
      </div>
      <LogsPanel
        focusProjectId={currentPage === 'home' ? selectedProjectId : null}
      />
    </div>
  );
}
