import type { RunningInstance } from '@devlauncher/shared';
import type { Project } from '@devlauncher/shared';
import { getPaletteShortcutPill } from '../../lib/keyboard-shortcut-label';
import { getProjectDisplayName } from '../../lib/utils';

function getGreeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

function getSystemStateLabel(
  running: RunningInstance[],
  projects: Project[],
  attentionCount: number
): string {
  const active = running.filter(
    (r) => r.status === 'running' || r.status === 'starting'
  );
  if (attentionCount > 0) {
    return attentionCount === 1
      ? '1 project needs attention'
      : `${attentionCount} projects need attention`;
  }
  if (active.length > 0) {
    if (active.length === 1) {
      const inst = active[0];
      const project = projects.find((p) => p.id === inst.projectId);
      const name = project ? getProjectDisplayName(project) : 'Project';
      const port = inst.detectedPorts?.[0];
      if (!port && inst.readyUrls?.[0]) {
        try {
          const p = new URL(inst.readyUrls[0]).port;
          if (p) return `${name} running on :${p}`;
        } catch {
          // ignore
        }
      }
      if (port) return `${name} running on :${port}`;
      return `${name} running`;
    }
    return `${active.length} projects running`;
  }
  return '';
}

interface HeaderProps {
  currentPage: 'home' | 'settings';
  onNavigate: (page: 'home' | 'settings') => void;
  runningInstances: RunningInstance[];
  projects: Project[];
  attentionCount?: number;
  onOpenCommandPalette?: () => void;
  /** When true, project sidebar is hidden (collapsed or drawer closed). */
  sidebarHidden: boolean;
  onToggleSidebar: () => void;
  /** Compact shell: slide-over sidebar instead of inline column. */
  narrowLayout: boolean;
}

export function Header({
  currentPage,
  onNavigate,
  runningInstances,
  projects,
  attentionCount = 0,
  onOpenCommandPalette,
  sidebarHidden,
  onToggleSidebar,
  narrowLayout,
}: HeaderProps) {
  const stateLabel = getSystemStateLabel(runningInstances, projects, attentionCount);
  const palettePill = getPaletteShortcutPill();
  const hasActive = runningInstances.some(
    (r) => r.status === 'running' || r.status === 'starting'
  );

  return (
    <header
      className="flex h-14 shrink-0 items-center gap-4 border-b border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface-elevated))] px-4 shadow-[var(--shadow-header)] transition-[background-color,border-color,box-shadow] duration-200 ease-out"
      role="banner"
    >
      {/* Left: Sidebar toggle + logo + greeting */}
      <div className="flex min-w-0 items-center gap-2 sm:gap-3">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-pressed={!sidebarHidden}
          aria-expanded={!sidebarHidden}
          aria-label={
            sidebarHidden
              ? 'Show project list in sidebar — browse and search your projects'
              : narrowLayout
                ? 'Close project list sidebar'
                : 'Hide project list sidebar'
          }
          title={
            sidebarHidden
              ? 'Show project list — opens the left sidebar with your projects'
              : narrowLayout
                ? 'Close project list (Esc)'
                : 'Hide project list — more room for the main view'
          }
          className="flex h-[40px] w-[10.5rem] shrink-0 items-center justify-start gap-1.5 rounded-[var(--radius-md)] px-2 text-[rgb(var(--color-text-secondary))] hover:bg-white/[0.08] hover:text-[rgb(var(--color-text))] active:scale-[0.97] sm:px-2.5"
        >
          <svg className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
            <rect x="3.5" y="4.5" width="6.5" height="15" rx="1.75" strokeWidth={2} />
            <rect x="12.5" y="4.5" width="8" height="15" rx="1.75" strokeWidth={2} />
          </svg>
          <span className="hidden min-w-0 flex-1 truncate text-left text-[11px] font-semibold tracking-tight text-[rgb(var(--color-text-secondary))] sm:inline">
            {sidebarHidden ? 'Projects' : narrowLayout ? 'Close' : 'Hide'}
          </span>
        </button>
        <div className="flex items-center gap-0 select-none" aria-label="runmyrepo">
          <span className="font-mono text-[18px] leading-none font-light text-[rgb(var(--color-text-tertiary))]/75">{"{"}</span>
          <span className="ml-1 font-mono text-[17px] leading-none font-semibold text-[rgb(var(--color-text))]">run:</span>
          <span className="font-mono text-[17px] leading-none font-normal text-[rgb(var(--color-success))]/45">"</span>
          <span className="font-mono text-[17px] leading-none font-bold text-[rgb(var(--color-success))]">myrepo</span>
          <span className="font-mono text-[17px] leading-none font-normal text-[rgb(var(--color-success))]/45">"</span>
          <span className="ml-1 font-mono text-[18px] leading-none font-light text-[rgb(var(--color-text-tertiary))]/75">{"}"}</span>
        </div>
        <span className="hidden text-[13px] font-medium text-[rgb(var(--color-text-tertiary))] sm:inline">
          {getGreeting()}
        </span>
      </div>

      {/* Center: Current system state */}
      <div className="flex min-w-0 flex-1 justify-center">
        <p
          className="truncate text-center text-[13px] font-medium text-[rgb(var(--color-text-secondary))]"
          title={stateLabel}
        >
          {hasActive ? (
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-2 w-2 shrink-0 rounded-full bg-[rgb(var(--color-success))] animate-pulse"
                aria-hidden
              />
              {stateLabel}
            </span>
          ) : attentionCount > 0 ? (
            <span className="inline-flex items-center gap-1.5 text-[#f59e0b]">
              <span
                className="h-2 w-2 shrink-0 rounded-full bg-[#f59e0b]"
                aria-hidden
              />
              {stateLabel}
            </span>
          ) : (
            stateLabel
          )}
        </p>
      </div>

      {/* Right: Search or paste URL + Ctrl K, Settings */}
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => onOpenCommandPalette?.()}
          className="hidden sm:flex min-h-[40px] min-w-0 max-w-[min(min(320px,42vw),100%)] items-center gap-2.5 rounded-[var(--radius-pill)] border border-white/[0.09] bg-[rgb(var(--color-surface))] pl-4 pr-3 py-2 text-left shadow-[0_1px_0_0_rgba(255,255,255,0.05)] hover:border-[rgb(var(--color-primary))]/40 hover:bg-[rgb(var(--color-surface-elevated))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgb(var(--color-primary))]/45 focus-visible:ring-offset-2 focus-visible:ring-offset-[rgb(var(--color-surface-elevated))] active:scale-[0.99]"
        >
          <span className="truncate text-[13px] text-[rgb(var(--color-text-secondary))]">Search projects</span>
          <span className="shrink-0 text-[12px] text-[rgb(var(--color-text-tertiary))]">or</span>
          <svg className="h-4 w-4 shrink-0 text-[rgb(var(--color-primary))]" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z" />
          </svg>
          <span className="shrink-0 text-[12px] font-semibold text-[rgb(var(--color-primary))]">paste URL</span>
          <span className="ml-auto inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-white/[0.12] bg-[rgb(var(--color-bg))] px-2.5 py-1 font-mono text-[10px] font-semibold tracking-tight text-[rgb(var(--color-primary))]">
            {palettePill}
          </span>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('settings')}
          className={`flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[var(--radius-md)] transition-colors duration-200 ease-out active:scale-[0.97] ${
            currentPage === 'settings'
              ? 'bg-[rgb(var(--color-accent))]/20 text-[rgb(var(--color-accent))]'
              : 'text-[rgb(var(--color-text-secondary))] hover:bg-white/[0.08] hover:text-[rgb(var(--color-text))]'
          }`}
          aria-label="Settings"
          title="Settings (Ctrl+,)"
        >
          <svg
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
            />
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
            />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className={`flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[var(--radius-md)] transition-colors duration-200 ease-out active:scale-[0.97] ${
            currentPage === 'home'
              ? 'bg-[rgb(var(--color-primary))]/12 text-[rgb(var(--color-primary))]'
              : 'text-[rgb(var(--color-text-secondary))] hover:bg-white/[0.06] hover:text-[rgb(var(--color-text))]'
          }`}
          aria-label="Home"
          title="Home"
        >
          <svg
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"
            />
          </svg>
        </button>
      </div>
    </header>
  );
}
