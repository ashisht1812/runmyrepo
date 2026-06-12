/** Rough client-side hints before any network preview (scan-friendly, not a promise). */
export type CloneUrlPreviewHeuristic = {
  seconds: number;
  stackLabel: string;
  sizeHint: string;
  costChip: string;
  costBadge: string;
  /** Human range e.g. "about 1 min", "1–2 min" (heuristic, not measured). */
  setupTimeRangeLabel: string;
};

/** Map heuristic seconds to a short setup-time range for UI (not a guarantee). */
export function setupTimeRangeLabelFromSeconds(seconds: number): string {
  if (seconds <= 0) return '—';
  if (seconds <= 55) return 'about 1 min';
  if (seconds <= 95) return '1–2 min';
  if (seconds <= 150) return '2–3 min';
  if (seconds <= 195) return '3–4 min';
  return 'a few minutes';
}

function baseSeconds(url: string): number {
  const t = url.trim();
  if (!t) return 0;
  let seconds = 48;
  if (/github\.com/i.test(t)) {
    const pathParts = t.replace(/^https?:\/\/github\.com\/?/i, '').split('/').filter(Boolean);
    seconds = 40 + Math.min(100, pathParts.length * 14);
    if (/\/tree\//i.test(t)) seconds += 18;
    if (/\.git$/i.test(t)) seconds -= 5;
  } else {
    seconds = 55;
  }
  return Math.min(210, Math.max(36, seconds));
}

function stackAndSize(url: string): { stackLabel: string; sizeHint: string } {
  const lower = url.trim().toLowerCase();
  if (/nuxt/.test(lower)) return { stackLabel: 'Nuxt', sizeHint: '~1.1 MB' };
  if (/next(\.js)?|remix|\/next-/.test(lower)) return { stackLabel: 'Next.js', sizeHint: '~1.2 MB' };
  if (/svelte/.test(lower)) return { stackLabel: 'SvelteKit', sizeHint: '~480 KB' };
  if (/vue/.test(lower)) return { stackLabel: 'Vue 3', sizeHint: '~540 KB' };
  if (/angular/.test(lower)) return { stackLabel: 'Angular', sizeHint: '~2.1 MB' };
  if (/astro/.test(lower)) return { stackLabel: 'Astro', sizeHint: '~620 KB' };
  if (lower.length > 90) return { stackLabel: 'Auto-detect', sizeHint: '~1.5 MB' };
  return { stackLabel: 'Auto-detect', sizeHint: '~312 KB' };
}

/** @deprecated use heuristicClonePreview */
export function heuristicCloneEstimate(url: string): { seconds: number; barPct: number } {
  const t = url.trim();
  if (!t) return { seconds: 0, barPct: 0 };
  const seconds = baseSeconds(t);
  const barPct = Math.min(88, Math.max(16, Math.round((seconds / 210) * 92)));
  return { seconds, barPct };
}

export function heuristicClonePreview(url: string): CloneUrlPreviewHeuristic {
  const t = url.trim();
  if (!t) {
    return {
      seconds: 0,
      stackLabel: 'Auto-detect',
      sizeHint: '—',
      costChip: '$0.00 estimate',
      costBadge: 'Free tier',
      setupTimeRangeLabel: '—',
    };
  }
  const seconds = baseSeconds(t);
  const { stackLabel, sizeHint } = stackAndSize(t);
  return {
    seconds,
    stackLabel,
    sizeHint,
    costChip: '$0.00 estimate',
    costBadge: 'Free tier',
    setupTimeRangeLabel: setupTimeRangeLabelFromSeconds(seconds),
  };
}

/** Softer label for “Detected:” line when we only have a URL heuristic. */
export function detectedStackPhrase(stackLabel: string): string {
  if (stackLabel === 'Auto-detect') return "We'll detect the stack from the repo";
  return stackLabel;
}
