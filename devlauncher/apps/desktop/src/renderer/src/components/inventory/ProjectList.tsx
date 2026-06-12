import { useEffect, useState, useCallback, useMemo, memo } from 'react';
import {
  type Project,
  type RunningInstance,
  type ProjectHealth,
  type RunningInstanceRuntimeMode,
  profileHintFromDetectedProject,
  resolveRunningInstanceRuntimeMode,
} from '@devlauncher/shared';
import type { ListProjectsOptions } from '../../lib/api';
import { relativeTime, getProjectDisplayName } from '../../lib/utils';

interface ProjectListProps {
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

const TYPE_LABELS: Record<string, string> = {
  node_web_app: 'Node',
  node_api: 'Node',
  python_web_app: 'Python',
  python_web_ui: 'Python',
  dotnet_web_app: '.NET',
  dotnet_desktop_app: '.NET',
  java_web_app: 'Java',
  java_api: 'Java',
  go_web_app: 'Go',
  go_cli: 'Go',
  rust_web_app: 'Rust',
  rust_cli: 'Rust',
  docker_compose: 'Docker',
  ruby_web_app: 'Ruby',
  php_web_app: 'PHP',
  generic_desktop_app: 'Desktop',
  docs_playbook: 'Docs',
  unknown: 'Unknown',
};

const RUNTIME_LABELS: Record<RunningInstanceRuntimeMode, string> = {
  http: 'Web',
  process: 'Process',
  task: 'Task',
};

/** Sort: 1) Running, 2) Recently opened, 3) Others. */
function sortProjects(
  projects: Project[],
  runningByProjectId: Map<string, RunningInstance>
): Project[] {
  const running = (p: Project) => {
    const r = runningByProjectId.get(p.id);
    return r?.status === 'running' || r?.status === 'starting';
  };
  const lastOpenedTs = (p: Project) => (p.lastOpenedAt ? new Date(p.lastOpenedAt).getTime() : 0);
  return [...projects].sort((a, b) => {
    const aRun = running(a);
    const bRun = running(b);
    if (aRun && !bRun) return -1;
    if (!aRun && bRun) return 1;
    return lastOpenedTs(b) - lastOpenedTs(a);
  });
}

interface ProjectListItemProps {
  project: Project;
  isSelected: boolean;
  running: RunningInstance | undefined;
  health: ProjectHealth | undefined;
  lastOpenedLabel: string;
  /** When true, show amber pulse dot and "Setup" badge instead of timestamp */
  showSetupBadge?: boolean;
  onSelect: (id: string) => void;
  onToggleFavorite: (e: React.MouseEvent, project: Project) => void;
  onContextMenu?: (e: React.MouseEvent, project: Project) => void;
}

export const ProjectListItem = memo(function ProjectListItem({
  project,
  isSelected,
  running,
  health,
  lastOpenedLabel,
  showSetupBadge = false,
  onSelect,
  onToggleFavorite,
  onContextMenu,
}: ProjectListItemProps) {
  const isRunning = running?.status === 'running' || running?.status === 'starting';
  const isError = running?.status === 'failed' || health?.issues?.includes('failed_run');
  const port = running?.detectedPorts?.[0] ?? null;
  const stackLabel = TYPE_LABELS[project.type] ?? project.type;
  const runtimeMode = resolveRunningInstanceRuntimeMode(
    project.type,
    profileHintFromDetectedProject(project),
    running,
  );
  const runtimeLabel = RUNTIME_LABELS[runtimeMode];
  const displayName = getProjectDisplayName(project);

  // Stack color mapping for the accent bar
  const stackColors: Record<string, string> = {
    'Node': '#68d391',
    'Python': '#f6e05e',
    'Java': '#fc8181',
    '.NET': '#b794f4',
    'Go': '#63b3ed',
    'Rust': '#ed8936',
    'Ruby': '#f687b3',
    'PHP': '#a78bfa',
    'Docker': '#63b3ed',
  };
  const accentColor = stackColors[stackLabel] ?? 'rgb(var(--color-border))';

  return (
    <li className="group relative">
      <div
        role="button"
        tabIndex={0}
        onClick={() => onSelect(project.id)}
        onContextMenu={(e) => { e.preventDefault(); onContextMenu?.(e, project); }}
        onKeyDown={(e) => e.key === 'Enter' && onSelect(project.id)}
        className={`relative flex w-full cursor-pointer items-center gap-2.5 rounded-[var(--radius-md)] px-2 py-1.5 text-left transition-[background-color,transform] duration-200 ease-out active:scale-[0.99] ${
          isSelected
            ? 'bg-white/[0.08]'
            : 'hover:bg-white/[0.05]'
        }`}
        aria-pressed={isSelected}
      >
        {/* Left accent bar — shows stack color when selected or running */}
        <div
          className={`absolute left-0 top-1/2 -translate-y-1/2 w-[3px] rounded-r-full transition-all duration-200 ${
            isSelected || isRunning ? 'h-5 opacity-100' : 'h-0 opacity-0'
          }`}
          style={{ backgroundColor: isRunning ? 'rgb(var(--color-success))' : accentColor }}
          aria-hidden
        />

        {/* Status indicator */}
        <div className="relative flex shrink-0 items-center justify-center w-5 h-5">
          {isRunning ? (
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[rgb(var(--color-success))] opacity-40" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[rgb(var(--color-success))]" />
            </span>
          ) : isError ? (
            <span className="h-2 w-2 rounded-full bg-[rgb(var(--color-danger))]" />
          ) : showSetupBadge ? (
            <span className="h-2 w-2 rounded-full bg-[#f59e0b] animate-pulse" />
          ) : (
            <span className="h-1.5 w-1.5 rounded-full bg-white/20 group-hover:bg-white/30 transition-colors" />
          )}
        </div>

        {/* Content */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {project.githubUrl && (
              <svg className="h-3 w-3 shrink-0 text-white/35" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/>
              </svg>
            )}
            <span
              className="truncate text-[13px] font-medium text-[rgb(var(--color-text))]"
              title={
                [project.githubUrl, project.path].filter(Boolean).join(" · ") ||
                project.path
              }
            >
              {displayName}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-white/50">
            <span className="font-medium" style={{ color: `${accentColor}99` }}>{stackLabel}</span>
            <span className="rounded bg-white/5 px-1 py-px text-[9px] font-semibold uppercase tracking-[0.08em] text-white/60">
              {runtimeLabel}
            </span>
            {isRunning && port != null && (
              <>
                <span className="text-white/25">·</span>
                <span className="font-mono text-[rgb(var(--color-success))]">:{port}</span>
              </>
            )}
            {!isRunning && lastOpenedLabel && (
              <>
                <span className="text-white/25">·</span>
                <span>{lastOpenedLabel}</span>
              </>
            )}
            {showSetupBadge && (
              <span className="ml-1 rounded bg-[#f59e0b]/15 px-1 py-px text-[9px] font-semibold text-[#f59e0b]">
                Setup
              </span>
            )}
            {isError && !showSetupBadge && (
              <span className="ml-1 rounded bg-[rgb(var(--color-danger))]/15 px-1 py-px text-[9px] font-semibold text-[rgb(var(--color-danger))]">
                Error
              </span>
            )}
          </div>
        </div>

        {/* Favorite star — only on hover or when active */}
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onToggleFavorite(e, project); }}
          className={`shrink-0 rounded p-0.5 text-[12px] transition-opacity duration-150 ${
            project.favorite
              ? 'text-[rgb(var(--color-favorite))] opacity-100'
              : 'text-white/20 opacity-0 group-hover:opacity-100'
          }`}
          aria-label={project.favorite ? 'Unfavorite' : 'Favorite'}
        >
          {project.favorite ? '★' : '☆'}
        </button>
      </div>
    </li>
  );
});

export function ProjectList({ selectedId, onSelect }: ProjectListProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [runningInstances, setRunningInstances] = useState<RunningInstance[]>([]);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('');
  const [sort, setSort] = useState<'name' | 'lastOpened' | 'lastSeen'>('lastOpened');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [healthByProjectId, setHealthByProjectId] = useState<Record<string, ProjectHealth>>({});

  const runningByProjectId = useMemo(
    () => new Map(runningInstances.map((r) => [r.projectId, r])),
    [runningInstances]
  );

  const sortedProjects = useMemo(
    () => sortProjects(projects, runningByProjectId),
    [projects, runningByProjectId]
  );

  useEffect(() => {
    if (projects.length === 0) {
      setHealthByProjectId({});
      return;
    }
    let cancelled = false;
    void window.devlauncher.health.getHealthForProjects(projects.map((p) => p.id)).then((map) => {
      if (!cancelled) setHealthByProjectId(map);
    });
    return () => {
      cancelled = true;
    };
  }, [projects]);

  const load = useCallback(async () => {
    setLoading(true);
    const options: ListProjectsOptions = {
      sort,
      favorite: favoritesOnly || undefined,
    };
    if (search.trim()) options.search = search.trim();
    if (typeFilter) options.type = typeFilter as Project['type'];
    const list = await window.devlauncher.inventory.list(options);
    setProjects(list);
    setLoading(false);
  }, [search, typeFilter, sort, favoritesOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const unProject = window.devlauncher.scan.onProject(() => {
      void load();
    });
    const unComplete = window.devlauncher.scan.onComplete(() => {
      void load();
    });
    return () => {
      unProject();
      unComplete();
    };
  }, [load]);

  useEffect(() => {
    const unCatalog = window.devlauncher.inventory.onCatalogChanged(() => {
      void load();
    });
    return unCatalog;
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    void window.devlauncher.launch.listRunning().then((list) => {
      if (!cancelled) setRunningInstances(list);
    });
    const unsub = window.devlauncher.launch.onState((list) => {
      setRunningInstances(list);
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  const toggleFavorite = async (e: React.MouseEvent, project: Project) => {
    e.stopPropagation();
    await window.devlauncher.inventory.updateUserFields(project.id, {
      favorite: !project.favorite,
    });
    void load();
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="border-b border-[rgb(var(--color-border-subtle))] p-4">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search projects"
          aria-label="Search projects"
          className="w-full rounded-[var(--radius-md)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-bg))] px-3 py-2.5 text-[15px] text-[rgb(var(--color-text))] placeholder:text-[rgb(var(--color-text-tertiary))] focus:border-[rgb(var(--color-primary))] focus:ring-2 focus:ring-[rgb(var(--color-primary))]/20"
        />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            aria-label="Filter by type"
            className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-2.5 py-2 text-[13px] text-[rgb(var(--color-text))] focus:border-[rgb(var(--color-primary))]"
          >
            <option value="">All types</option>
            {Object.entries(TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as typeof sort)}
            aria-label="Sort by"
            className="rounded-[var(--radius-sm)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-2.5 py-2 text-[13px] text-[rgb(var(--color-text))] focus:border-[rgb(var(--color-primary))]"
          >
            <option value="lastOpened">Last opened</option>
            <option value="lastSeen">Last seen</option>
            <option value="name">Name</option>
          </select>
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 pl-1 text-[13px] text-[rgb(var(--color-text-secondary))]">
            <input
              type="checkbox"
              checked={favoritesOnly}
              onChange={(e) => setFavoritesOnly(e.target.checked)}
              className="h-4 w-4 rounded border-[rgb(var(--color-border))] text-[rgb(var(--color-primary))] focus:ring-[rgb(var(--color-primary))]"
            />
            Favorites
          </label>
        </div>
      </div>
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <p className="text-[14px] text-[rgb(var(--color-text-tertiary))]">Loading…</p>
          </div>
        ) : projects.length === 0 ? (
          <div className="mx-4 mt-6 rounded-[var(--radius-lg)] border border-[rgb(var(--color-border-subtle))] bg-[rgb(var(--color-surface))] p-6 text-center">
            <p className="text-[15px] font-medium text-[rgb(var(--color-text))]">No projects</p>
            <p className="mt-1 text-[13px] text-[rgb(var(--color-text-tertiary))]">
              Add scan roots in Settings and run a scan.
            </p>
          </div>
        ) : (
          <ul className="py-2" role="list">
            {sortedProjects.map((proj) => (
              <ProjectListItem
                key={proj.id}
                project={proj}
                isSelected={selectedId === proj.id}
                running={runningByProjectId.get(proj.id)}
                health={healthByProjectId[proj.id]}
                lastOpenedLabel={relativeTime(proj.lastOpenedAt)}
                onSelect={(id) => onSelect(selectedId === id ? null : id)}
                onToggleFavorite={toggleFavorite}
              />
            ))}
          </ul>
        )}
      </div>
      <div className="border-t border-[rgb(var(--color-border-subtle))] px-4 py-2.5 text-[12px] text-[rgb(var(--color-text-tertiary))]">
        {sortedProjects.length} project{sortedProjects.length !== 1 ? 's' : ''}
      </div>
    </div>
  );
}
