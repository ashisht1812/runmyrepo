import type { ProjectHealth } from '@devlauncher/shared';

const BADGE_LABELS: Record<ProjectHealth['issues'][number], string> = {
  broken_path: 'Broken',
  missing_deps: 'Needs install',
  failed_run: 'Error',
  inactive: 'Inactive',
};

const BADGE_CLASSES: Record<ProjectHealth['issues'][number], string> = {
  broken_path: 'bg-[rgb(var(--color-danger))]/20 text-[rgb(var(--color-danger))]',
  missing_deps: 'bg-[rgb(var(--color-warning))]/20 text-[rgb(var(--color-warning))]',
  failed_run: 'bg-[rgb(var(--color-danger))]/20 text-[rgb(var(--color-danger))]',
  inactive: 'bg-white/10 text-[rgb(var(--color-text-tertiary))]',
};

interface HealthBadgesProps {
  health: ProjectHealth | null | undefined;
  /** Smaller badges for list view */
  size?: 'sm' | 'md';
}

export function HealthBadges({ health, size = 'md' }: HealthBadgesProps) {
  if (!health?.issues?.length) return null;

  const textSize = size === 'sm' ? 'text-[10px]' : 'text-[11px]';
  const px = size === 'sm' ? 'px-1.5' : 'px-2';
  const py = size === 'sm' ? 'py-0.5' : 'py-0.5';

  return (
    <span className="flex flex-wrap items-center gap-1">
      {health.issues.map((issue) => (
        <span
          key={issue}
          className={`rounded-[var(--radius-sm)] font-medium ${BADGE_CLASSES[issue]} ${px} ${py} ${textSize}`}
        >
          {BADGE_LABELS[issue]}
        </span>
      ))}
    </span>
  );
}
