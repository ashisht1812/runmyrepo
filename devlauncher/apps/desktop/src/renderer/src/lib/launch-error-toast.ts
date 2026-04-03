import { ensureUserFacingError } from "@devlauncher/shared";

/** Dispatches a global launch error for App.tsx to show as a themed banner (replaces window.alert). */
export const LAUNCH_ERROR_EVENT = "devlauncher:launch-error";

export function showLaunchError(message: string): void {
  const detail = ensureUserFacingError(message);
  window.dispatchEvent(
    new CustomEvent(LAUNCH_ERROR_EVENT, { detail: { message: detail } }),
  );
}