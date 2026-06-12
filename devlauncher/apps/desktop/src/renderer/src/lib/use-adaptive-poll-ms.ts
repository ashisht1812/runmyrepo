import { useEffect, useState } from "react";

/**
 * While the document is hidden, use a slower interval to cut renderer ↔ main IPC load.
 */
export function useAdaptivePollMs(
  visibleMs: number,
  hiddenMs: number,
): number {
  const [ms, setMs] = useState(visibleMs);
  useEffect(() => {
    const sync = () => setMs(document.hidden ? hiddenMs : visibleMs);
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [visibleMs, hiddenMs]);
  return ms;
}
