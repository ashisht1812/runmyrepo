import { useState, useEffect, useCallback, useRef } from 'react';
import type { Project, GitHubRepoRef, GitHubRepoMeta } from '@devlauncher/shared';
import { isGitHubUrl, parseGitHubUrl } from '@devlauncher/shared/utils/github-url';
import { getProjectDisplayName } from '../../lib/utils';

const DEBOUNCE_MS = 300;

type CloneOption = 'full_setup' | 'clone_only' | 'preview';
type ExistingOption = 'open_existing' | 'pull_latest' | 'clone_fresh';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  projects: Project[];
  onSelectProject: (id: string) => void;
  onOpenCloneFlow: (params: {
    repoRef: GitHubRepoRef;
    repoMeta: GitHubRepoMeta | null;
    option: CloneOption;
    existingProjectId?: string;
    existingPath?: string;
  }) => void;
}

function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z" />
    </svg>
  );
}

function LayersIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function DownloadIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function InfoIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4M12 8h.01" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CommandPalette({
  open,
  onClose,
  projects,
  onSelectProject,
  onOpenCloneFlow,
}: CommandPaletteProps) {
  const [input, setInput] = useState('');
  const [urlMode, setUrlMode] = useState(false);
  const [repoRef, setRepoRef] = useState<GitHubRepoRef | null>(null);
  const [repoMeta, setRepoMeta] = useState<GitHubRepoMeta | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [metaLoading, setMetaLoading] = useState(false);
  const [existingCheck, setExistingCheck] = useState<{ projectId: string; path: string } | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!open) {
      setInput('');
      setUrlMode(false);
      setRepoRef(null);
      setRepoMeta(null);
      setMetaError(null);
      setExistingCheck(null);
      setSelectedIndex(0);
      return;
    }
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      const trimmed = input.trim();
      if (isGitHubUrl(trimmed)) {
        const ref = parseGitHubUrl(trimmed);
        if (ref) {
          setUrlMode(true);
          setRepoRef(ref);
          setRepoMeta(null);
          setMetaError(null);
          setMetaLoading(true);
          setExistingCheck(null);
          setSelectedIndex(0);
          window.devlauncher.clone.fetchMeta(ref.owner, ref.repo).then((res) => {
            if ('error' in res) {
              setMetaError(res.message);
              setMetaLoading(false);
              return;
            }
            setRepoMeta(res);
            setMetaLoading(false);
            window.devlauncher.clone.checkExisting(ref.url).then((r) => {
              if (r.exists && r.projectId && r.path) setExistingCheck({ projectId: r.projectId, path: r.path });
              else setExistingCheck(null);
            });
          });
        }
      } else {
        setUrlMode(false);
        setRepoRef(null);
        setRepoMeta(null);
        setMetaError(null);
        setExistingCheck(null);
        setSelectedIndex(0);
      }
    }, DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [open, input]);

  const filteredProjects = !urlMode && input.trim()
    ? projects.filter((p) =>
        getProjectDisplayName(p).toLowerCase().includes(input.trim().toLowerCase())
      )
    : [];

  const optionCount = urlMode && repoRef
    ? existingCheck
      ? 3
      : 3
    : 0;
  const maxIndex = urlMode ? optionCount - 1 : Math.max(0, filteredProjects.length - 1);
  const clampedIndex = Math.min(Math.max(0, selectedIndex), maxIndex);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((i) => Math.min(i + 1, maxIndex));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        setSelectedIndex((i) => (i + 1) % (maxIndex + 1));
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (urlMode && repoRef) {
          if (existingCheck) {
            if (clampedIndex === 0) {
              onClose();
              onSelectProject(existingCheck.projectId);
            } else if (clampedIndex === 1) {
              onClose();
              window.devlauncher.clone.pullLatest(existingCheck.projectId).then((r) => {
                if (r.success) {
                  // Could show toast "Updated to latest"
                }
              });
            } else {
              onClose();
              onOpenCloneFlow({ repoRef, repoMeta, option: 'full_setup' });
            }
          } else {
            const option: CloneOption = clampedIndex === 0 ? 'full_setup' : clampedIndex === 1 ? 'clone_only' : 'preview';
            onClose();
            onOpenCloneFlow({ repoRef, repoMeta, option });
          }
        } else if (filteredProjects[clampedIndex]) {
          onClose();
          onSelectProject(filteredProjects[clampedIndex].id);
        }
      }
    },
    [urlMode, repoRef, existingCheck, clampedIndex, maxIndex, filteredProjects, onClose, onSelectProject, onOpenCloneFlow]
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[15vh] bg-black/50"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onKeyDown={handleKeyDown}
    >
      <div
        className="w-full max-w-xl rounded-[var(--radius-lg)] border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-[rgb(var(--color-border))] px-4 py-3">
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Search projects or paste a GitHub URL…"
            className="w-full bg-transparent text-[14px] text-[rgb(var(--color-text))] placeholder:text-[rgb(var(--color-text-tertiary))] focus:outline-none"
            aria-label="Search or GitHub URL"
            autoComplete="off"
          />
        </div>

        <div className="max-h-[60vh] overflow-y-auto px-4 py-3">
          {urlMode && repoRef && (
            <>
              <div className="flex items-center gap-2 mb-2">
                <LayersIcon className="h-4 w-4 text-[rgb(var(--color-primary))]" />
                <span className="text-[10px] text-[rgb(var(--color-text-tertiary))]">GitHub repository detected</span>
              </div>
              <div className="rounded-lg border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface-elevated))] p-2.5 mb-3 flex items-center gap-3">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-[rgb(var(--color-bg))] text-[rgb(var(--color-text-tertiary))]">
                  <GitHubIcon className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-[rgb(var(--color-text))] truncate">
                    {repoRef.owner} / {repoRef.repo}
                  </p>
                  {metaLoading && (
                    <p className="text-[10px] text-[rgb(var(--color-text-tertiary))] animate-pulse">Loading…</p>
                  )}
                  {!metaLoading && repoMeta && (
                    <p className="text-[10px] text-[rgb(var(--color-text-tertiary))] truncate">
                      {repoMeta.description ?? 'No description'}
                    </p>
                  )}
                  {!metaLoading && metaError && (
                    <p className="text-[10px] text-[rgb(var(--color-warning))]">{metaError}</p>
                  )}
                  {!metaLoading && repoMeta && (
                    <div className="flex flex-wrap items-center gap-2 mt-1 text-[9px] text-[rgb(var(--color-text-tertiary))]">
                      <span>{repoMeta.stars.toLocaleString()} ★</span>
                      {repoMeta.primaryLanguage && <span>{repoMeta.primaryLanguage}</span>}
                      {repoMeta.sizeKB > 0 && (
                        <span>{repoMeta.sizeKB >= 1024 ? `${(repoMeta.sizeKB / 1024).toFixed(1)} GB` : `${repoMeta.sizeKB} MB`}</span>
                      )}
                      {repoMeta.license && <span>{repoMeta.license}</span>}
                    </div>
                  )}
                </div>
              </div>

              {existingCheck ? (
                <div className="space-y-0.5">
                  {[
                    { idx: 0, label: 'Open existing project', sublabel: existingCheck.path, action: () => { onClose(); onSelectProject(existingCheck.projectId); } },
                    { idx: 1, label: 'Pull latest changes', sublabel: 'Run git pull on the existing clone', action: () => { onClose(); window.devlauncher.clone.pullLatest(existingCheck.projectId).then(() => {}); } },
                    { idx: 2, label: 'Clone fresh copy', sublabel: 'Clone to a new directory alongside the existing one', action: () => { onClose(); onOpenCloneFlow({ repoRef, repoMeta, option: 'full_setup' }); },
                    },
                  ].map(({ idx, label, sublabel, action }) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={action}
                      className={`w-full flex items-center gap-3 rounded-md px-3 py-2.5 text-left transition-colors ${
                        clampedIndex === idx
                          ? 'bg-[rgb(var(--color-primary))]/10 text-[rgb(var(--color-primary))]'
                          : 'text-[rgb(var(--color-text))] hover:bg-white/5'
                      }`}
                    >
                      <DownloadIcon className={`h-3.5 w-3.5 shrink-0 ${clampedIndex === idx ? 'text-[rgb(var(--color-primary))]' : 'text-[rgb(var(--color-text-tertiary))]'}`} />
                      <div className="min-w-0 flex-1">
                        <p className="text-[12px] font-medium">{label}</p>
                        <p className="text-[10px] text-[rgb(var(--color-text-tertiary))] truncate">{sublabel}</p>
                      </div>
                      <kbd className="rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-1.5 py-0.5 text-[9px] font-mono">Enter</kbd>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {[
                    { idx: 0, label: 'Clone, set up, and run', sublabel: 'Full pipeline: clone, install deps, configure .env, launch', option: 'full_setup' as CloneOption },
                    { idx: 1, label: 'Clone only', sublabel: `Download and add to catalog`, option: 'clone_only' as CloneOption },
                    { idx: 2, label: 'Preview setup steps', sublabel: "See what's needed before cloning", option: 'preview' as CloneOption },
                  ].map(({ idx, label, sublabel, option }) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenCloneFlow({ repoRef, repoMeta, option });
                      }}
                      className={`w-full flex items-center gap-3 rounded-md px-3 py-2.5 text-left transition-colors ${
                        clampedIndex === idx
                          ? 'bg-[rgb(var(--color-primary))]/10 text-[rgb(var(--color-primary))]'
                          : 'text-[rgb(var(--color-text))] hover:bg-white/5'
                      }`}
                    >
                      <DownloadIcon className={`h-3.5 w-3.5 shrink-0 ${clampedIndex === idx ? 'text-[rgb(var(--color-primary))]' : 'text-[rgb(var(--color-text-tertiary))]'}`} />
                      <div className="min-w-0 flex-1">
                        <p className="text-[12px] font-medium">{label}</p>
                        <p className="text-[10px] text-[rgb(var(--color-text-tertiary))] truncate">{sublabel}</p>
                      </div>
                      <kbd className="rounded border border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] px-1.5 py-0.5 text-[9px] font-mono">Enter</kbd>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}

          {!urlMode && input.trim() && (
            <div className="space-y-0.5">
              {filteredProjects.length === 0 ? (
                <p className="py-4 text-center text-[13px] text-[rgb(var(--color-text-tertiary))]">No projects match</p>
              ) : (
                filteredProjects.map((project, idx) => (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      onSelectProject(project.id);
                    }}
                    className={`w-full flex items-center gap-3 rounded-md px-3 py-2.5 text-left transition-colors ${
                      clampedIndex === idx ? 'bg-[rgb(var(--color-primary))]/10' : 'hover:bg-white/5'
                    }`}
                  >
                    <span className="text-[13px] font-medium text-[rgb(var(--color-text))] truncate">
                      {getProjectDisplayName(project)}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}

          {!urlMode && !input.trim() && (
            <p className="py-4 text-center text-[13px] text-[rgb(var(--color-text-tertiary))]">
              Type to search projects or paste a GitHub URL
            </p>
          )}
        </div>

        <div className="border-t border-[rgb(var(--color-border))] px-4 py-2 flex items-center gap-4 text-[10px] text-[rgb(var(--color-text-tertiary))]">
          <span>Enter to confirm</span>
          <span>Tab to switch option</span>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );
}
