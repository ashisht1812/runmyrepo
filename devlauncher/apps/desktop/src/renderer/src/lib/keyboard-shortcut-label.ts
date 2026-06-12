/** Palette shortcut for display in pills (Electron renderer). */
export function getPaletteShortcutPill(): string {
  if (typeof navigator === 'undefined') return 'Ctrl K';
  const ua = navigator.userAgent || '';
  const p = navigator.platform || '';
  const mac = /Mac|iPhone|iPod|iPad/i.test(p) || /Mac OS/.test(ua);
  return mac ? '⌘K' : 'Ctrl K';
}
