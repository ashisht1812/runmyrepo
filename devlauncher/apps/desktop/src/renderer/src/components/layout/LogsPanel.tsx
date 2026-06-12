import { useEffect, useState, useCallback, useRef } from "react";
import type { RunningInstance } from "@devlauncher/shared";
import { useAdaptivePollMs } from "../../lib/use-adaptive-poll-ms";

const LOG_POLL_MS_VISIBLE = 1200;
const LOG_POLL_MS_HIDDEN = 4500;
const MAX_CACHED_LINES = 500;
const PEEK_PX = 44;
const ERROR_LINE_REGEX =
  /error|Error|ERROR|failed|Failed|FAILED|exception|Exception|EXCEPTION|EADDRINUSE|ECONNREFUSED/i;

type FilterMode = "all" | "errors";

/** In-memory cache: last logs per instance (session). Key = instanceId. */
function useLastLogsCache() {
  const cacheRef = useRef<Record<string, string>>({});

  const get = useCallback((instanceId: string): string => {
    return cacheRef.current[instanceId] ?? "";
  }, []);

  const set = useCallback((instanceId: string, text: string) => {
    const lines = text.split("\n");
    const capped =
      lines.length > MAX_CACHED_LINES
        ? lines.slice(-MAX_CACHED_LINES).join("\n")
        : text;
    cacheRef.current[instanceId] = capped;
  }, []);

  const clear = useCallback((instanceId: string) => {
    delete cacheRef.current[instanceId];
  }, []);

  return { get, set, clear };
}

const SETUP_LOGS_EVENT = "devlauncher:setup-logs-focus";

type LogsPanelProps = {
  /** Sidebar selection: tail setup/install logs keyed by project id when nothing is running. */
  focusProjectId?: string | null;
};

export function LogsPanel({ focusProjectId = null }: LogsPanelProps) {
  const logPollMs = useAdaptivePollMs(LOG_POLL_MS_VISIBLE, LOG_POLL_MS_HIDDEN);
  const [runningInstances, setRunningInstances] = useState<RunningInstance[]>(
    [],
  );
  /** Clone/setup pipeline writes install logs under project id; tail this while a clone flow owns the project. */
  const [setupLogProjectId, setSetupLogProjectId] = useState<string | null>(
    null,
  );
  /** Slide-up drawer: collapsed peek bar by default; expands on tap or open-logs event. */
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [filter, setFilter] = useState<FilterMode>("all");
  const [liveTail, setLiveTail] = useState("");
  const [copyStatus, setCopyStatus] = useState<"idle" | "ok" | "fail">("idle");
  const cache = useLastLogsCache();
  const lastLogSourceIdRef = useRef<string | null>(null);

  const runningInstance = runningInstances.find(
    (r) => r.status === "running" || r.status === "starting",
  );
  const runningInstanceId = runningInstance?.id ?? null;

  const logSourceId =
    setupLogProjectId ??
    runningInstanceId ??
    focusProjectId ??
    lastLogSourceIdRef.current;

  const isLive = Boolean(
    logSourceId &&
      runningInstanceId &&
      logSourceId === runningInstanceId &&
      runningInstances.some(
        (r) =>
          r.id === runningInstanceId &&
          (r.status === "running" || r.status === "starting"),
      ),
  );

  useEffect(() => {
    const onSetupFocus = (ev: Event) => {
      const d = (ev as CustomEvent<{ projectId: string | null }>).detail;
      setSetupLogProjectId(d?.projectId ?? null);
    };
    window.addEventListener(SETUP_LOGS_EVENT, onSetupFocus);
    return () => window.removeEventListener(SETUP_LOGS_EVENT, onSetupFocus);
  }, []);

  useEffect(() => {
    if (logSourceId) lastLogSourceIdRef.current = logSourceId;
  }, [logSourceId]);

  useEffect(() => {
    const load = async () => {
      const list = await window.devlauncher.launch.listAll();
      setRunningInstances(list);
    };
    void load();
    const unsub = window.devlauncher.launch.onState((list) => {
      setRunningInstances(list);
    });
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!logSourceId) {
      setLiveTail("");
      return;
    }
    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      try {
        const tail = await window.devlauncher.logs.tail(logSourceId, 500);
        if (cancelled) return;
        setLiveTail(tail);
        cache.set(logSourceId, tail);
      } catch {
        if (!cancelled) setLiveTail("");
      }
    };
    void poll();
    const t = setInterval(poll, logPollMs);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [logSourceId, cache, logPollMs]);

  useEffect(() => {
    const onOpen = () => setDrawerOpen(true);
    window.addEventListener("devlauncher:open-logs", onOpen);
    return () => window.removeEventListener("devlauncher:open-logs", onOpen);
  }, []);

  const displayText = logSourceId
    ? liveTail || cache.get(logSourceId)
    : "";
  const lines = displayText ? displayText.split("\n") : [];
  const filteredLines =
    filter === "errors"
      ? lines.filter((line) => ERROR_LINE_REGEX.test(line))
      : lines;
  const stripLogPrefix = (line: string) =>
    line.replace(/^\[(?:stdout|stderr)\]\s*/, "");
  const displayContent = filteredLines.map(stripLogPrefix).join("\n");

  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!displayContent || !containerRef.current || !drawerOpen) return;
    containerRef.current.scrollTop = containerRef.current.scrollHeight;
  }, [displayContent, drawerOpen]);

  const handleClear = useCallback(async () => {
    if (!logSourceId) return;
    cache.clear(logSourceId);
    setLiveTail("");
    try {
      await window.devlauncher.logs.clear(logSourceId);
    } catch {
      // no-op
    }
  }, [logSourceId, cache]);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(displayContent || "");
      setCopyStatus("ok");
      setTimeout(() => setCopyStatus("idle"), 1500);
    } catch {
      setCopyStatus("fail");
      setTimeout(() => setCopyStatus("idle"), 1500);
    }
  }, [displayContent]);

  const hasContent = displayContent.length > 0;
  const isEmpty = !logSourceId && !hasContent;

  const toggleDrawer = useCallback(() => {
    setDrawerOpen((o) => !o);
  }, []);

  return (
    <>
      {drawerOpen && (
        <button
          type="button"
          className="fixed inset-0 z-[48] bg-black/35 backdrop-blur-[1px] transition-opacity duration-300 ease-out"
          aria-label="Close logs drawer"
          onClick={() => setDrawerOpen(false)}
        />
      )}
      <footer
        className={`fixed bottom-0 left-0 right-0 z-[50] flex flex-col overflow-hidden border-t border-white/[0.07] bg-[rgb(var(--color-sidebar))]/88 backdrop-blur-xl shadow-[0_-12px_48px_-16px_rgb(0_0_0_/_0.55)] transition-[max-height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          drawerOpen
            ? "max-h-[min(42vh,400px)]"
            : ""
        }`}
        style={drawerOpen ? undefined : { maxHeight: PEEK_PX }}
      >
        <div
          className={`flex h-11 shrink-0 cursor-pointer items-center gap-3 px-4 transition-colors duration-200 ease-out hover:bg-white/[0.04] active:scale-[0.995] ${
            drawerOpen ? "border-b border-white/[0.05] bg-white/[0.02]" : ""
          }`}
          role="button"
          tabIndex={0}
          onClick={toggleDrawer}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggleDrawer();
            }
          }}
          aria-expanded={drawerOpen}
          aria-label={drawerOpen ? "Collapse logs" : "Expand logs"}
        >
          <span
            className={`inline-block text-[rgb(var(--color-text-tertiary))] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              drawerOpen ? "rotate-90" : ""
            }`}
            aria-hidden
          >
            ▶
          </span>
          <span className="text-[12px] font-semibold tracking-wide text-[rgb(var(--color-text-secondary))]">
            Logs
          </span>
          {!drawerOpen && isLive && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[rgb(var(--color-success))]/15 px-2 py-0.5 text-[10px] font-medium text-[rgb(var(--color-success))]">
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-[rgb(var(--color-success))]"
                aria-hidden
              />
              Live
            </span>
          )}
          {!drawerOpen && setupLogProjectId && !isLive && (
            <span className="hidden text-[10px] text-[rgb(var(--color-accent))]/90 sm:inline">
              Setup
            </span>
          )}
          {!drawerOpen && !isLive && !setupLogProjectId && (
            <span className="hidden text-[10px] text-[rgb(var(--color-text-tertiary))]/70 sm:inline">
              Tap for output
            </span>
          )}
          {drawerOpen && (
            <>
              <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => setFilter("all")}
                  className={`min-h-[32px] rounded-lg px-2.5 text-[12px] font-medium transition-colors duration-150 ${
                    filter === "all"
                      ? "bg-[rgb(var(--color-primary))] text-white shadow-sm"
                      : "text-[rgb(var(--color-text-secondary))] hover:bg-white/[0.06]"
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setFilter("errors")}
                  className={`min-h-[32px] rounded-lg px-2.5 text-[12px] font-medium transition-colors duration-150 ${
                    filter === "errors"
                      ? "bg-[rgb(var(--color-primary))] text-white shadow-sm"
                      : "text-[rgb(var(--color-text-secondary))] hover:bg-white/[0.06]"
                  }`}
                >
                  Errors only
                </button>
              </div>
              <div
                className="ml-auto flex items-center gap-2"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={handleClear}
                  disabled={!hasContent}
                  className="min-h-[32px] rounded-lg px-3 text-[12px] font-medium text-[rgb(var(--color-text-secondary))] transition-colors hover:bg-white/[0.06] hover:text-[rgb(var(--color-text))] disabled:pointer-events-none disabled:opacity-45"
                >
                  Clear logs
                </button>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="min-h-[32px] rounded-lg px-3 text-[12px] font-medium text-[rgb(var(--color-text-secondary))] transition-colors hover:bg-white/[0.06] hover:text-[rgb(var(--color-text))]"
                >
                  {copyStatus === "ok"
                    ? "Copied"
                    : copyStatus === "fail"
                      ? "Copy failed"
                      : "Copy logs"}
                </button>
              </div>
            </>
          )}
        </div>

        <div
          ref={containerRef}
          className="min-h-0 flex-1 overflow-auto bg-[rgb(var(--color-bg))]/50 px-4 py-3 font-mono text-[12px] leading-relaxed text-[rgb(var(--color-text-secondary))]"
        >
          {isEmpty ? (
            <div className="space-y-2 text-[rgb(var(--color-text-secondary))]">
              <p className="text-[13px] text-[rgb(var(--color-text))]">
                Logs appear when you run a project or when setup installs
                dependencies (clone pipeline).
              </p>
              <p className="text-[12px] text-[rgb(var(--color-text-tertiary))]/85">
                Open this drawer during install to see npm/pnpm output. Nothing
                is wrong when it&apos;s empty and nothing is running.
              </p>
            </div>
          ) : !hasContent ? (
            <p className="text-[rgb(var(--color-text-tertiary))]">
              (no output yet)
            </p>
          ) : (
            <pre className="whitespace-pre-wrap break-all">
              {filteredLines.map((line, i) => {
                const isError = ERROR_LINE_REGEX.test(line);
                const displayLine = stripLogPrefix(line);
                return (
                  <span
                    key={i}
                    className={
                      isError
                        ? "block -mx-1 px-1 text-[rgb(var(--color-danger))] bg-[rgb(var(--color-danger))]/10"
                        : undefined
                    }
                  >
                    {displayLine}
                    {i < filteredLines.length - 1 ? "\n" : ""}
                  </span>
                );
              })}
            </pre>
          )}
        </div>
      </footer>
    </>
  );
}
