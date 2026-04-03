import type { AppSettings } from '@devlauncher/shared';

/**
 * Load and save settings via IPC. Milestone 2+: extend for scan roots editing.
 */
export function useSettings() {
  return {
    get: () => window.devlauncher.settings.get(),
    save: (s: AppSettings) => window.devlauncher.settings.save(s),
  };
}
