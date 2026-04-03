import { useEffect, useState, useCallback, useRef } from "react";
import type { RunningInstance } from "@devlauncher/shared";

const LOG_POLL_MS = 800;
const MAX_CACHED_LINES = 500;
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

export function LogsPanel() {
  const [runningInstances, setRunningInstances] = useState<RunningInstance[]>(
    [],
  );
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<FilterMode>("all");
  const [liveTail, setLiveTail] = useState("");
  const [copyStatus, setCopyStatus] = useState<"idle" | "ok" | "fail">("idle");
  const cache = useLastLogsCache();
  const lastActiveInstanceIdRef = useRef<string | null>(null);

  // Pick which instance to show logs for: first running/starting, else last active (for cached).
  // Do not use project IDs here — logs.tail is keyed by process instance id only.
  const activeInstanceId =
    runningInstances.find(
      (r) => r.status === "running" || r.status === "starting",
    )?.id ?? lastActiveInstanceIdRef.current;
  const isLive = Boolean(
    activeInstanceId &&
    runningInstances.some(
      (r) =>
        r.id === activeInstanceId &&
        (r.status === "running" || r.status === "starting"),
    ),
  );

  useEffect(() => {
    if (activeInstanceId) lastActiveInstanceIdRef.current = activeInstanceId;
  }, [activeInstanceId]);

  // Subscribe to launch state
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

  // Poll logs for active instance; update cache; auto-expand when running and we have output
  useEffect(() => {
    if (!activeInstanceId) {
      setLiveTail("");
      return;
    }
    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      try {
        const tail = await window.devlauncher.logs.tail(activeInstanceId, 500);
        if (cancelled) return;
        setLiveTail(tail);
        cache.set(activeInstanceId, tail);
      } catch {
        if (!cancelled) setLiveTail("");
      }
    };
    void poll();
    const t = setInterval(poll, LOG_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [activeInstanceId, cache]);

  // Auto-expand when a run starts (live)
  useEffect(() => {
    if (isLive) setExpanded(true);
  }, [isLive]);

  const displayText = activeInstanceId
    ? liveTail || cache.get(activeInstanceId)
    : "";
  const lines = displayText ? displayText.split("\n") : [];
  const filteredLines =
    filter === "errors"
      ? lines.filter((line) => ERROR_LINE_REGEX.test(line))
      : lines;
  /** Strip [stdout] / [stderr] prefix so log content is cleaner in the UI. */
  const stripLogPrefix = (line: string) =>
    line.replace(/^\[(?:stdout|stderr)\]\s*/, "");
  const displayContent = filteredLines.map(stripLogPrefix).join("\n");

  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!displayContent || !containerRef.current) return;
    containerRef.current.scrollTop = containerRef.current.scrollHeight;
  }, [displayContent]);

  const handleClear = useCallback(async () => {
    if (!activeInstanceId) return;
    cache.clear(activeInstanceId);
    setLiveTail("");
    try {
      await window.devlauncher.logs.clear(activeInstanceId);
    } catch {
      // no-op
    }
  }, [activeInstanceId, cache]);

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
  const isEmpty = !activeInstanceId && !hasContent;

  return (
    <footer className="shrink-0 border-t border-[rgb(var(--color-border))] bg-[rgb(var(--color-sidebar))]">
      <div
        className="flex min-h-[44px] items-center gap-3 px-4 py-2"
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((e) => !e)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded((e) => !e);
          }
        }}
        aria-expanded={expanded}
        aria-label="Logs panel"
      >
        <span
          className={`inline-block transition-transform ${expanded ? "rotate-90" : ""}`}
          aria-hidden
        >
          ▶
        </span>
        <span className="text-[12px] font-medium tracking-[0.3px] text-[rgb(var(--color-text-tertiary))]">
          Logs
        </span>
        {isEmpty && (
          <span className="hidden text-[10px] text-[rgb(var(--color-text-tertiary))] sm:inline max-w-[200px] truncate sm:max-w-none">
            · Output appears when you run a project
          </span>
        )}
        {isLive && (
          <span className="rounded bg-[rgb(var(--color-success-bg))] px-2 py-0.5 text-[11px] font-medium text-[rgb(var(--color-success))]">
            Live
          </span>
        )}
        {expanded && (
          <>
            <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => setFilter("all")}
                className={`min-h-[32px] rounded px-2.5 text-[12px] font-medium ${
                  filter === "all"
                    ? "bg-[rgb(var(--color-primary))] text-white"
                    : "text-[rgb(var(--color-text-secondary))] hover:bg-black/5"
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setFilter("errors")}
                className={`min-h-[32px] rounded px-2.5 text-[12px] font-medium ${
                  filter === "errors"
                    ? "bg-[rgb(var(--color-primary))] text-white"
                    : "text-[rgb(var(--color-text-secondary))] hover:bg-black/5"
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
                className="min-h-[32px] rounded px-3 text-[12px] font-medium text-[rgb(var(--color-text-secondary))] hover:bg-black/5 hover:text-[rgb(var(--color-text))] disabled:opacity-50 disabled:pointer-events-none"
              >
                Clear logs
              </button>
              <button
                type="button"
                onClick={handleCopy}
                className="min-h-[32px] rounded px-3 text-[12px] font-medium text-[rgb(var(--color-text-secondary))] hover:bg-black/5 hover:text-[rgb(var(--color-text))]"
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
      {expanded && (
        <div
          ref={containerRef}
          className="max-h-[220px] overflow-auto border-t border-[rgb(var(--color-border-subtle))] bg-[rgb(var(--color-bg))] px-4 py-3 font-mono text-[12px] leading-relaxed text-[rgb(var(--color-text-secondary))]"
        >
          {isEmpty ? (
            <div className="space-y-2 text-[rgb(var(--color-text-secondary))]">
              <p className="text-[13px] text-[rgb(var(--color-text))]">
                Logs will appear here when a project runs.
              </p>
              <p className="text-[12px] text-[rgb(var(--color-text-tertiary))]">
                Nothing is wrong — this panel stays empty until you start an app
                from runmyrepo. Then stdout and stderr stream in live.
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
      )}
    </footer>
  );
}
