/** Dispatched to navigate the shell to Settings (see App.tsx listener). */
export const OPEN_SETTINGS_EVENT = "devlauncher:open-settings";

export function dispatchOpenSettings(): void {
  window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT));
}
