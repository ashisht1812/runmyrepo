import { useState, useCallback } from 'react';
import type { AppSettings } from '@devlauncher/shared';

const WINGET_RUSTUP = 'winget install --id Rustlang.Rustup';

export function RustCargoMissingActions({ compact }: { compact?: boolean }) {
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pickCargoFolder = useCallback(async () => {
    setHint(null);
    setBusy(true);
    try {
      const picked = await window.devlauncher.dialog.showOpenDirectory({
        title: 'Select folder containing cargo.exe (often .cargo\\bin)',
      });
      if (picked.cancelled) return;
      const current = await window.devlauncher.settings.get();
      const next: AppSettings = { ...current, rustCargoBinDir: picked.path };
      const result = await window.devlauncher.settings.save(next);
      if (
        result &&
        typeof result === 'object' &&
        'error' in result &&
        typeof (result as { error: string }).error === 'string'
      ) {
        setHint((result as { error: string }).error);
        return;
      }
      setHint('Saved. Click Retry to run the install again.');
    } catch {
      setHint('Could not save path. Try again.');
    } finally {
      setBusy(false);
    }
  }, []);

  return (
    <div className={compact ? 'space-y-2' : 'space-y-2 pt-1'}>
      <p className="text-[11px] text-[rgb(var(--color-text-secondary))]">
        This repo needs Rust/cargo for postinstall steps, but cargo was not found. Install the toolchain,
        then retry — or choose the folder that contains{' '}
        <code className="font-mono text-[10px]">cargo.exe</code> (e.g. your user <code className="font-mono text-[10px]">.cargo\bin</code>).
      </p>
      {hint && (
        <p className="text-[11px] text-[rgb(var(--color-success))]" role="status">
          {hint}
        </p>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <code className="flex-1 break-all rounded bg-black/30 px-2 py-1.5 font-mono text-[10px] text-[rgb(var(--color-text-secondary))] select-all">
            {WINGET_RUSTUP}
          </code>
          <button
            type="button"
            onClick={() => void navigator.clipboard.writeText(WINGET_RUSTUP)}
            className="shrink-0 rounded border border-[rgb(var(--color-border))] px-2 py-1 text-[10px] font-medium text-[rgb(var(--color-text-tertiary))] hover:bg-white/5"
          >
            Copy
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void window.devlauncher.launch.openUrl('https://rustup.rs/')}
            className="rounded border border-[rgb(var(--color-accent))] px-2.5 py-1 text-[11px] font-medium text-[rgb(var(--color-accent))] hover:bg-[rgb(var(--color-accent))]/10"
          >
            Open rustup.rs
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void pickCargoFolder()}
            className="rounded bg-[rgb(var(--color-accent))] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Opening…' : 'Choose cargo folder…'}
          </button>
        </div>
      </div>
    </div>
  );
}
