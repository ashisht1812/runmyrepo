import { useState, useEffect, useCallback, useMemo } from 'react';
import type { Project, RunningInstance, ProjectHealth } from '@devlauncher/shared';
import { showLaunchError } from '../../lib/launch-error-toast';
import { relativeTime, isBareDriveOrGhostProject } from '../../lib/utils';
import { ProjectListItem } from './ProjectList';

interface ProjectSidebarProps {
  projects: Project[];
  runningInstances: RunningInstance[];
  /** Set of project IDs that need setup (failing required steps, not dismissed) */
  needsSetupIds?: Set<string>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** When true, show "Dashboard" header with home icon (no project selected) */
  showDashboardTitle?: boolean;
  /** When true, we're on dashboard so hide the sidebar Clone button (hero is the entry point) */
  hideCloneButton?: boolean;
  /** Open command palette (e.g. for "Clone from GitHub" button) */
  onOpenCommandPalette?: () => void;
}

const RECENT_COUNT_SIDEBAR = 5;

export function ProjectSidebar({
  projects,
  runningInstances,
  needsSetupIds = new Set(),
  selectedId,
  onSelect,
  showDashboardTitle = false,
  hideCloneButton = false,
  onOpenCommandPalette,
}: ProjectSidebarProps) {
  const [healthByProjectId, setHealthByProjectId] = useState<Record<string, ProjectHealth>>({});
  const [allExpanded, setAllExpanded] = useState(false);
  const [runningExpanded, setRunningExpanded] = useState(true);
  const [pinnedExpanded, setPinnedExpanded] = useState(true);
  const [clonedSectionExpanded, setClonedSectionExpanded] = useState(true);
  const [clonedExpanded, setClonedExpanded] = useState(true);
  const [recentExpanded, setRecentExpanded] = useState(true);
  const [needsSetupExpanded, setNeedsSetupExpanded] = useState(false);
  const [workspaceExpanded, setWorkspaceExpanded] = useState<Record<string, boolean>>({});
  const [showAllRest, setShowAllRest] = useState(false);
  const [search, setSearch] = useState('');
  const [contextMenu, setContextMenu] = useState<{ project: Project; x: number; y: number } | null>(null);

  const REST_VISIBLE_LIMIT = 50;

  const projectsFiltered = useMemo(
    () => projects.filter((p) => !isBareDriveOrGhostProject(p)),
    [projects]
  );

  const matchesSearchQuery = useCallback(
    (p: Project) => {
      const raw = search.trim().toLowerCase();
      if (!raw) return true;
      if (p.name.toLowerCase().includes(raw) || p.path.toLowerCase().includes(raw)) return true;
      if (p.notes?.toLowerCase().includes(raw)) return true;
      if (p.tags?.some((t) => t.toLowerCase().includes(raw))) return true;
      if (p.githubUrl?.toLowerCase().includes(raw)) return true;
      return false;
    },
    [search]
  );

  /** Sections + filter use this so search applies to the whole sidebar, not only the "All" block. */
  const projectsForSidebar = useMemo(
    () => projectsFiltered.filter(matchesSearchQuery),
    [projectsFiltered, matchesSearchQuery]
  );

  const runningByProjectId = useMemo(
    () => new Map(runningInstances.map((r) => [r.projectId, r])),
    [runningInstances]
  );

  const active = useMemo(
    () =>
      projectsForSidebar.filter((p) => {
        const r = runningByProjectId.get(p.id);
        return r?.status === 'running' || r?.status === 'starting';
      }),
    [projectsForSidebar, runningByProjectId]
  );
  const activeIds = useMemo(() => new Set(active.map((p) => p.id)), [active]);

  const needsSetup = useMemo(
    () =>
      projectsForSidebar.filter(
        (p) => needsSetupIds.has(p.id) && !activeIds.has(p.id)
      ),
    [projectsForSidebar, needsSetupIds, activeIds]
  );

  /** Pinned = favorited; can appear in both Running and Pinned (audit: project in multiple sections). */
  const pinned = useMemo(
    () =>
      projectsForSidebar.filter(
        (p) => p.favorite && !needsSetupIds.has(p.id)
      ),
    [projectsForSidebar, needsSetupIds]
  );

  /** Cloned from GitHub = have github_url set; exclude running and pinned so they don't appear twice. */
  const cloned = useMemo(
    () =>
      projectsForSidebar.filter(
        (p) =>
          p.githubUrl &&
          !activeIds.has(p.id) &&
          !pinned.some((pin) => pin.id === p.id)
      ),
    [projectsForSidebar, activeIds, pinned]
  );
  const visibleCloned = clonedExpanded ? cloned : cloned.slice(0, 5);

  /** Only projects the user actually opened — not freshly scanned items (those stay under All / workspace). */
  const recentlyOpened = useMemo(() => {
    const seen = new Set([
      ...pinned.map((p) => p.id),
      ...active.map((p) => p.id),
      ...needsSetup.map((p) => p.id),
      ...cloned.map((p) => p.id),
    ]);
    return projectsForSidebar
      .filter((p) => !seen.has(p.id) && p.lastOpenedAt != null && p.lastOpenedAt !== '')
      .sort((a, b) => {
        const ta = new Date(a.lastOpenedAt!).getTime();
        const tb = new Date(b.lastOpenedAt!).getTime();
        return tb - ta;
      })
      .slice(0, RECENT_COUNT_SIDEBAR);
  }, [projectsForSidebar, pinned, active, needsSetup, cloned]);

  /** Parent folder name for workspace grouping (e.g. "claude" from E:\work\claude\code-skills) */
  const getWorkspaceKey = (path: string): string | null => {
    const parts = path.replace(/[/\\]+/g, '/').split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const parent = parts[parts.length - 2];
    if (/^[a-z]:$/i.test(parent)) return null;
    return parent;
  };
  const rest = useMemo(() => {
    const seen = new Set([
      ...active.map((p) => p.id),
      ...pinned.map((p) => p.id),
      ...cloned.map((p) => p.id),
      ...recentlyOpened.map((p) => p.id),
      ...needsSetup.map((p) => p.id),
    ]);
    return projectsForSidebar.filter((p) => !seen.has(p.id));
  }, [projectsForSidebar, active, pinned, cloned, recentlyOpened, needsSetup]);
  const searching = Boolean(search.trim());
  const visibleRest = useMemo(
    () =>
      searching || showAllRest ? rest : rest.slice(0, REST_VISIBLE_LIMIT),
    [rest, showAllRest, searching, REST_VISIBLE_LIMIT]
  );

  const workspaceGroups = useMemo(() => {
    const byWorkspace = new Map<string, Project[]>();
    for (const p of visibleRest) {
      const key = getWorkspaceKey(p.path);
      if (!key) continue;
      const list = byWorkspace.get(key) ?? [];
      list.push(p);
      byWorkspace.set(key, list);
    }
    return Array.from(byWorkspace.entries())
      .filter(([, list]) => list.length >= 1)
      .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, [visibleRest]);

  useEffect(() => {
    if (!search.trim()) return;
    setAllExpanded(true);
    setRunningExpanded(true);
    setPinnedExpanded(true);
    setClonedSectionExpanded(true);
    setClonedExpanded(true);
    setRecentExpanded(true);
    setNeedsSetupExpanded(true);
  }, [search]);

  useEffect(() => {
    const visibleIds = [
      ...active.map((p) => p.id),
      ...pinned.map((p) => p.id),
      ...cloned.map((p) => p.id),
      ...recentlyOpened.map((p) => p.id),
    ];
    const unique = [...new Set(visibleIds)];
    if (unique.length === 0) {
      setHealthByProjectId({});
      return;
    }
    let cancelled = false;
    window.devlauncher.health
      .getHealthForProjects(unique)
      .then((map) => {
        if (!cancelled) setHealthByProjectId(map);
      });
    return () => {
      cancelled = true;
    };
  }, [active, pinned, cloned, recentlyOpened]);

  const toggleFavorite = useCallback(async (e: React.MouseEvent, project: Project) => {
    e.stopPropagation();
    await window.devlauncher.inventory.updateUserFields(project.id, {
      favorite: !project.favorite,
    });
  }, []);

  const handleContextMenu = useCallback((e: React.MouseEvent, project: Project) => {
    e.preventDefault();
    setContextMenu({ project, x: e.clientX, y: e.clientY });
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [contextMenu]);

  const renderList = (list: Project[], showSetupBadge = false) =>
    list.map((proj) => (
      <ProjectListItem
        key={proj.id}
        project={proj}
        isSelected={selectedId === proj.id}
        running={runningByProjectId.get(proj.id)}
        health={healthByProjectId[proj.id]}
        lastOpenedLabel={relativeTime(proj.lastOpenedAt)}
        showSetupBadge={showSetupBadge}
        onSelect={(id) => onSelect(selectedId === id ? null : id)}
        onToggleFavorite={toggleFavorite}
        onContextMenu={handleContextMenu}
      />
    ));

  const sectionClass = 'pt-3 first:pt-2';

  const runningCount = active.length;
  const needsSetupCount = needsSetup.length;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {onOpenCommandPalette && !hideCloneButton && (
        <div className="shrink-0 p-2 border-b border-[rgb(var(--color-border-subtle))]">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="w-full flex items-center gap-2.5 rounded-lg border border-dashed border-white/10 hover:border-white/20 hover:bg-white/[0.03] px-3 py-2 text-left transition-all duration-150"
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-white/5 text-white/40">
              <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
            </span>
            <span className="text-[12px] text-white/40">Clone from GitHub</span>
          </button>
        </div>
      )}
      {showDashboardTitle && (
        <button
          type="button"
          onClick={() => onSelect(null)}
          className={`shrink-0 w-full flex items-center gap-2 px-3 py-2.5 border-b border-[rgb(var(--color-border-subtle))] rounded-[var(--radius-sm)] mx-2 mt-1 text-left transition-colors duration-150 ${
            selectedId === null
              ? 'bg-[rgb(var(--color-accent))]/15 ring-1 ring-[rgb(var(--color-accent))]/30'
              : 'hover:bg-white/5'
          }`}
          aria-current={selectedId === null ? 'page' : undefined}
        >
          <svg className={`h-4 w-4 shrink-0 ${selectedId === null ? 'text-[rgb(var(--color-accent))]' : 'text-[rgb(var(--color-text-tertiary))]'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
          </svg>
          <span className={`text-[13px] font-semibold ${selectedId === null ? 'text-[rgb(var(--color-accent))]' : 'text-[rgb(var(--color-text))]'}`}>Dashboard</span>
        </button>
      )}
      <div className="shrink-0 border-b border-[rgb(var(--color-border-subtle))] p-2">
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[rgb(var(--color-text-tertiary))]" aria-hidden title="Filter list">
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z" /></svg>
          </span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter…"
            aria-label="Filter project list"
            className="w-full rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] pl-9 pr-3 py-2 text-[13px] text-[rgb(var(--color-text))] placeholder:text-[rgb(var(--color-text-tertiary))] focus:border-[rgb(var(--color-primary))] focus:outline-none focus:ring-2 focus:ring-[rgb(var(--color-primary))]/20 transition-shadow duration-150"
          />
        </div>
      </div>
      <div className="flex-1 overflow-auto py-2">
        {/* Order: Running > Pinned > Cloned > Recently opened > Needs Setup > Workspace groups > All (all sections collapsible) */}
        {active.length > 0 && (
          <section className={sectionClass}>
            <button
              type="button"
              onClick={() => setRunningExpanded((e) => !e)}
              className="flex w-full items-center justify-between px-3 py-1 text-[10px] font-semibold text-white/35 hover:text-white/60 transition-colors"
              aria-expanded={runningExpanded}
            >
              <span>Running ({active.length})</span>
              <svg
                className={`h-3 w-3 transition-transform duration-200 ${runningExpanded ? 'rotate-0' : '-rotate-90'}`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {runningExpanded && (
              <ul className="mt-1 px-2" role="list">
                {renderList(active)}
              </ul>
            )}
          </section>
        )}
        {pinned.length > 0 && (
          <section className={sectionClass}>
            <button
              type="button"
              onClick={() => setPinnedExpanded((e) => !e)}
              className="flex w-full items-center justify-between px-3 py-1 text-[10px] font-semibold text-white/35 hover:text-white/60 transition-colors"
              aria-expanded={pinnedExpanded}
            >
              <span>Pinned ({pinned.length})</span>
              <svg
                className={`h-3 w-3 transition-transform duration-200 ${pinnedExpanded ? 'rotate-0' : '-rotate-90'}`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {pinnedExpanded && (
              <ul className="mt-1 px-2" role="list">
                {renderList(pinned)}
              </ul>
            )}
          </section>
        )}
        {cloned.length > 0 && (
          <section className={sectionClass}>
            <button
              type="button"
              onClick={() => setClonedSectionExpanded((e) => !e)}
              className="flex w-full items-center justify-between px-3 py-1 text-[10px] font-semibold text-white/35 hover:text-white/60 transition-colors"
              aria-expanded={clonedSectionExpanded}
            >
              <span>Cloned from GitHub ({cloned.length})</span>
              <svg
                className={`h-3 w-3 transition-transform duration-200 ${clonedSectionExpanded ? 'rotate-0' : '-rotate-90'}`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {clonedSectionExpanded && (
              <>
                <ul className="mt-1 px-2" role="list">
                  {visibleCloned.map((proj) => (
                    <ProjectListItem
                      key={proj.id}
                      project={proj}
                      isSelected={selectedId === proj.id}
                      running={runningByProjectId.get(proj.id)}
                      health={healthByProjectId[proj.id]}
                      lastOpenedLabel={proj.lastOpenedAt ? relativeTime(proj.lastOpenedAt) : ''}
                      showSetupBadge={needsSetupIds.has(proj.id)}
                      onSelect={(id) => onSelect(selectedId === id ? null : id)}
                      onToggleFavorite={toggleFavorite}
                      onContextMenu={handleContextMenu}
                    />
                  ))}
                </ul>
                {cloned.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setClonedExpanded((e) => !e)}
                    className="mt-1 w-full px-3 py-1.5 text-left text-[10px] font-medium text-[rgb(var(--color-text-tertiary))] hover:bg-white/5 rounded-[var(--radius-sm)] transition-colors duration-150"
                    aria-expanded={clonedExpanded}
                  >
                    {clonedExpanded ? 'Show less' : `Show all (${cloned.length})`}
                  </button>
                )}
              </>
            )}
          </section>
        )}
        {recentlyOpened.length > 0 && (
          <section className={sectionClass}>
            <button
              type="button"
              onClick={() => setRecentExpanded((e) => !e)}
              className="flex w-full items-center justify-between px-3 py-1 text-[10px] font-semibold text-white/35 hover:text-white/60 transition-colors"
              aria-expanded={recentExpanded}
            >
              <span>Recently opened ({recentlyOpened.length})</span>
              <svg
                className={`h-3 w-3 transition-transform duration-200 ${recentExpanded ? 'rotate-0' : '-rotate-90'}`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {recentExpanded && (
              <ul className="mt-1 px-2" role="list">
                {renderList(recentlyOpened)}
              </ul>
            )}
          </section>
        )}
        {needsSetup.length > 0 && (
          <section className={sectionClass}>
            <button
              type="button"
              onClick={() => setNeedsSetupExpanded((e) => !e)}
              className="flex w-full items-center justify-between px-3 py-1 text-[10px] font-semibold text-white/35 hover:text-white/60 transition-colors"
              aria-expanded={needsSetupExpanded}
            >
              <span>Needs setup ({needsSetup.length})</span>
              <svg
                className={`h-3 w-3 transition-transform duration-200 ${needsSetupExpanded ? 'rotate-0' : '-rotate-90'}`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {needsSetupExpanded && (
              <ul className="mt-1 px-2" role="list">
                {renderList(needsSetup, true)}
              </ul>
            )}
          </section>
        )}
        {workspaceGroups.map(([workspaceName, list]) => {
          const isExpanded = workspaceExpanded[workspaceName] ?? true;
          return (
            <section key={workspaceName} className={sectionClass}>
              <button
                type="button"
                onClick={() =>
                  setWorkspaceExpanded((prev) => ({
                    ...prev,
                    [workspaceName]: !(prev[workspaceName] ?? true),
                  }))
                }
                className="flex w-full items-center justify-between px-3 py-1 text-[10px] font-semibold text-white/35 hover:text-white/60 transition-colors"
                aria-expanded={isExpanded}
              >
                <span>{workspaceName} ({list.length})</span>
                <svg
                  className={`h-3 w-3 transition-transform duration-200 ${isExpanded ? 'rotate-0' : '-rotate-90'}`}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>
              {isExpanded && (
                <ul className="mt-1 px-2" role="list">
                  {renderList(list)}
                </ul>
              )}
            </section>
          );
        })}
        {!searching && rest.length > REST_VISIBLE_LIMIT && (
          <div className="px-3 pt-1">
            <button
              type="button"
              onClick={() => setShowAllRest((v) => !v)}
              className="w-full py-1.5 text-[11px] text-[rgb(var(--color-text-tertiary))] hover:text-[rgb(var(--color-text))] hover:bg-white/5 rounded-[var(--radius-sm)] transition-colors duration-150"
            >
              {showAllRest ? `Show fewer` : `Show ${rest.length - REST_VISIBLE_LIMIT} more…`}
            </button>
          </div>
        )}
        <section className={sectionClass}>
          <button
            type="button"
            onClick={() => setAllExpanded((e) => !e)}
            className="flex w-full items-center justify-between px-3 py-1 text-[10px] font-semibold text-white/35 hover:text-white/60 transition-colors"
          >
            All ({projectsForSidebar.length})
            <svg
              className={`h-3 w-3 transition-transform duration-200 ${allExpanded ? 'rotate-0' : '-rotate-90'}`}
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>
          {allExpanded && (
            <ul className="mt-1 px-2" role="list">
              {renderList(projectsForSidebar)}
            </ul>
          )}
        </section>
      </div>
      <div className="shrink-0 border-t border-white/5 px-3 py-2 flex items-center gap-2 text-[10px] text-white/35">
        <span>
          {searching
            ? `${projectsForSidebar.length} match${projectsForSidebar.length !== 1 ? 'es' : ''} · ${projectsFiltered.length} total`
            : `${projectsFiltered.length} project${projectsFiltered.length !== 1 ? 's' : ''}`}
        </span>
        {runningCount > 0 && (
          <>
            <span className="text-white/15">·</span>
            <span className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-[rgb(var(--color-success))]" />
              {runningCount} running
            </span>
          </>
        )}
        {needsSetupCount > 0 && (
          <>
            <span className="text-white/15">·</span>
            <span className="text-[#f59e0b]/70">{needsSetupCount} need setup</span>
          </>
        )}
      </div>

      {contextMenu && (
        <div
          className="fixed z-[100] min-w-[180px] rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] py-1 shadow-lg"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          role="menu"
          onClick={(e) => e.stopPropagation()}
        >
          {(() => {
            const p = contextMenu.project;
            const running = runningByProjectId.get(p.id);
            const isRunning = running?.status === 'running' || running?.status === 'starting';
            const menuItem = (label: string, onClick: () => void, danger?: boolean) => (
              <button
                key={label}
                type="button"
                role="menuitem"
                className={`w-full px-3 py-2 text-left text-[13px] ${danger ? 'text-[rgb(var(--color-danger))]' : 'text-[rgb(var(--color-text))]'} hover:bg-white/10`}
                onClick={() => { onClick(); setContextMenu(null); }}
              >
                {label}
              </button>
            );
            return (
              <>
                {isRunning
                  ? menuItem('Stop', () => running && window.devlauncher.launch.stop(running.id))
                  : menuItem('Run', async () => {
                      const profiles = await window.devlauncher.inventory.launchProfiles(p.id);
                      const defaultProfile = profiles.find((x) => x.isDefault) ?? profiles[0];
                      if (defaultProfile) {
                        const result = await window.devlauncher.launch.start(p.id, defaultProfile.id);
                        if (result && 'error' in result) showLaunchError(result.error);
                      }
                    })}
                {menuItem('Open in editor', () => window.devlauncher.launch.openInVSCode(p.path))}
                {menuItem('Open in terminal', () => window.devlauncher.launch.openInTerminal(p.path))}
                {menuItem('Open folder in Explorer', () => window.devlauncher.launch.openFolder(p.path))}
                {menuItem('Copy path', () => { navigator.clipboard.writeText(p.path); })}
                {menuItem(p.favorite ? 'Unfavorite' : 'Favorite', () => toggleFavorite({ preventDefault: () => {} } as React.MouseEvent, p))}
                {menuItem('Remove from catalog', async () => {
                  await window.devlauncher.inventory.updateUserFields(p.id, { archived: true });
                  window.dispatchEvent(new CustomEvent('projects-refresh'));
                }, true)}
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}
