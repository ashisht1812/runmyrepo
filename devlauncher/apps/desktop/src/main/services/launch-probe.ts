import type { ChildProcess } from "node:child_process";

export interface LaunchProbeConfig {
  probeSchedule: number[]; // ms since process start
  httpTimeout: number;
  maxWait: number;
  port: number;
  probePath: string;
}

export const DEFAULT_PROBE_CONFIG: LaunchProbeConfig = {
  probeSchedule: [2000, 4000, 7000, 12000, 20000, 30000, 45000, 60000],
  httpTimeout: 3000,
  maxWait: 60000,
  port: 3000,
  probePath: "/",
};

export const FRAMEWORK_PROBE_OVERRIDES: Record<
  string,
  Partial<LaunchProbeConfig>
> = {
  /** Root `turbo run dev` often needs a full graph compile before any server answers. */
  turborepo: {
    httpTimeout: 10000,
    probeSchedule: [
      8000, 15000, 25000, 40000, 60000, 90000, 120000, 150000, 180000,
    ],
    maxWait: 180_000,
  },
  /** Nx serve can be slow on first run (graph + cache). */
  nx: {
    httpTimeout: 10000,
    probeSchedule: [
      8000, 15000, 25000, 40000, 60000, 90000, 120000, 150000, 180000,
    ],
    maxWait: 180_000,
  },
  next: {
    httpTimeout: 10000,
    probeSchedule: [
      5000, 10000, 20000, 35000, 50000, 60000, 75000, 90000, 105000, 120000,
      150000, 180000, 210000, 240000,
    ],
    maxWait: 240_000,
  },
  /** Astro dev can sit on cold compile past the default 60s cap. */
  astro: {
    httpTimeout: 10000,
    probeSchedule: [
      5000, 10000, 20000, 35000, 50000, 60000, 90000, 120000, 150000, 180000,
    ],
    maxWait: 180_000,
  },
  /** Remix/Vite dev server first compile. */
  remix: {
    httpTimeout: 10000,
    probeSchedule: [
      5000, 10000, 20000, 35000, 50000, 60000, 75000, 90000, 120000, 150000,
      180000,
    ],
    maxWait: 180_000,
  },
  /** SvelteKit/Vite cold start. */
  svelte: {
    httpTimeout: 10000,
    probeSchedule: [
      5000, 10000, 20000, 35000, 50000, 60000, 90000, 120000, 150000, 180000,
    ],
    maxWait: 180_000,
  },
  /** Spring Boot + Docker Compose (e.g. Petclinic) can exceed 60s before the JVM answers. */
  spring: {
    httpTimeout: 10000,
    probeSchedule: [
      10000, 20000, 35000, 50000, 70000, 90000, 120000, 150000, 180000, 210000,
      240000,
    ],
    maxWait: 300_000,
  },
  ghost: {
    probeSchedule: [10000, 20000, 30000, 45000, 60000],
    probePath: "/ghost/",
  },
  django: {
    probePath: "/admin/",
  },
  fastapi: {
    probeSchedule: [
      2000, 4000, 7000, 12000, 20000, 35000, 50000, 70000, 90000, 120000,
    ],
    probePath: "/",
    maxWait: 120_000,
  },
  flask: {
    probeSchedule: [2000, 4000, 7000, 12000, 20000],
    probePath: "/",
  },
  streamlit: {
    probeSchedule: [3000, 6000, 10000, 15000, 25000],
    probePath: "/_stcore/health",
  },
  "json-server": {
    probeSchedule: [1500, 3000, 5000, 8000, 12000],
    probePath: "/db",
  },
};

/** APIs may have no root page, but dedicated health URLs must work. */
export function isServerUp(status: number, probePath = "/"): boolean {
  if (probePath === "/_stcore/health" || probePath === "/db") return status === 200;
  return (status >= 200 && status < 400) ||
    (probePath === "/" && [401, 403, 404].includes(status));
}

export const CRASH_PATTERNS: RegExp[] = [
  /Error: Cannot find module/i,
  /MODULE_NOT_FOUND/i,
  /SyntaxError:/i,
  /EADDRINUSE/i,
  /EACCES.*permission/i,
  /\bnpm ERR!\b/i,
  /Error: ENOENT/i,
];

export const NOT_CRASH_PATTERNS: RegExp[] = [
  /ExperimentalWarning/i,
  /DeprecationWarning/i,
  /caniuse-lite is outdated/i,
  /\bWARN\b/i,
  /\bWarning:\b/i,
];

export function mergeProbeConfig(
  framework: string | null | undefined,
  base: LaunchProbeConfig,
): LaunchProbeConfig {
  const key = (framework ?? "").toLowerCase().trim();
  const override = key ? FRAMEWORK_PROBE_OVERRIDES[key] : undefined;
  const merged: LaunchProbeConfig = { ...base, ...(override ?? {}) };
  merged.maxWait = Math.max(merged.maxWait, ...merged.probeSchedule, 0);
  return merged;
}

/**
 * Loopback hosts to probe, in order. Dev servers vary in which family they bind:
 * Vite (and other Node servers) often bind IPv6 `::1` only, so a `127.0.0.1`
 * probe gets ECONNREFUSED even though the app is up on `localhost`/`[::1]`.
 * Trying both families avoids a false "no server responded" timeout. ECONNREFUSED
 * is instant, so the unused family adds negligible latency.
 */
const PROBE_HOSTS = ["127.0.0.1", "[::1]"] as const;

/** Fetch a port across both loopback families; returns the first response, or null if all refused/timed out. */
async function fetchProbe(
  port: number,
  probePath: string,
  timeoutMs: number,
): Promise<Response | null> {
  for (const host of PROBE_HOSTS) {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`http://${host}:${port}${probePath}`, {
        signal: controller.signal,
        redirect: "manual",
      });
      clearTimeout(t);
      return res;
    } catch {
      clearTimeout(t);
      // try the next address family
    }
  }
  return null;
}

/**
 * High-precision signals that a *server-rendered* response is a dead-end rather
 * than a working app. Deliberately conservative: each pattern is something a
 * healthy app would never serve at its root, so false positives are unlikely.
 *
 * NOTE: this only sees what the server returns. Client-rendered SPAs (React/Vite)
 * send an empty `<div id="root">` shell and render their real content — including
 * any "not ready" splash — in the browser, so those are NOT detectable here. For
 * that, the success banner stays honest about only verifying "server responding".
 */
const PLACEHOLDER_CONTENT_PATTERNS: { rx: RegExp; reason: string }[] = [
  {
    rx: /Cannot\s+(GET|POST)\s+\//i,
    reason: "the server has no route for `/` (Express default response)",
  },
  {
    rx: /\b(site|page|service)\s+is\s+(temporarily\s+)?(down|unavailable)\b/i,
    reason: "the page reports the service is down or unavailable",
  },
  {
    rx: /\bbe\s+right\s+back\b|under\s+maintenance|maintenance\s+mode/i,
    reason: "the page is a maintenance placeholder",
  },
  {
    rx: /waiting\s+for\s+(the\s+|a\s+)?(preview|dev|build|backend|api)\s*server/i,
    reason: "the page is waiting for another server that isn't running",
  },
];

export function detectPlaceholderText(text: string): string | null {
  for (const { rx, reason } of PLACEHOLDER_CONTENT_PATTERNS) {
    if (rx.test(text)) return reason;
  }
  return null;
}

/**
 * Fetch the served page once and check for server-rendered dead-end markers.
 * Returns a human-readable reason, or null when the page looks like a real app
 * (or can't be read). Caps the body read so a huge page can't stall the launch.
 */
export async function detectPlaceholderPage(
  port: number,
  probePath: string,
  timeoutMs: number,
): Promise<string | null> {
  const res = await fetchProbe(port, probePath, timeoutMs);
  if (res == null) return null;
  if (res.status === 404 && probePath === "/") {
    return "the server has no page at `/` (normal for an API; try one of its own routes)";
  }
  const ct = res.headers.get("content-type") ?? "";
  if (!/text\/html|text\/plain|application\/json/i.test(ct) && ct !== "") {
    return null; // binary / non-page response — not a placeholder we can judge
  }
  let body: string;
  try {
    body = (await res.text()).slice(0, 65536);
  } catch {
    return null;
  }
  return detectPlaceholderText(body);
}

export async function progressiveProbe(
  config: LaunchProbeConfig,
  child: ChildProcess,
  options?: { startAt?: number; maxWaitMs?: number },
): Promise<{
  success: boolean;
  statusCode?: number;
  respondedAt?: number;
  attempts: number;
  /** Server kept answering 5xx (e.g. Next compile error) — do not wait for full probe window */
  persistent5xx?: boolean;
}> {
  const startTime = options?.startAt ?? Date.now();
  const maxWaitMs = options?.maxWaitMs ?? config.maxWait;
  let attempts = 0;
  let consecutive5xx = 0;
  let last5xx: number | undefined;

  for (const probeAt of config.probeSchedule) {
    const elapsed = Date.now() - startTime;
    if (elapsed > maxWaitMs) break;
    if (probeAt < elapsed) continue;
    if (probeAt > elapsed)
      await new Promise((r) => setTimeout(r, probeAt - elapsed));

    if (child.exitCode != null) return { success: false, attempts };
    attempts++;

    const res = await fetchProbe(
      config.port,
      config.probePath,
      config.httpTimeout,
    );
    if (res == null) {
      // No response on either family yet — expected while booting.
      consecutive5xx = 0;
    } else if (isServerUp(res.status, config.probePath)) {
      return {
        success: true,
        statusCode: res.status,
        respondedAt: Date.now() - startTime,
        attempts,
      };
    } else if (res.status >= 500 && res.status < 600) {
      last5xx = res.status;
      consecutive5xx++;
      if (consecutive5xx >= 2) {
        return {
          success: false,
          attempts,
          statusCode: last5xx,
          persistent5xx: true,
        };
      }
    } else {
      consecutive5xx = 0;
    }
  }
  return { success: false, attempts };
}

export async function progressiveProbePorts(
  config: LaunchProbeConfig,
  child: ChildProcess,
  ports: number[],
  options?: { startAt?: number; maxWaitMs?: number; httpTimeoutMs?: number },
): Promise<{
  success: boolean;
  statusCode?: number;
  respondedAt?: number;
  attempts: number;
  port?: number;
  persistent5xx?: boolean;
}> {
  const startTime = options?.startAt ?? Date.now();
  const maxWaitMs = options?.maxWaitMs ?? config.maxWait;
  const httpTimeoutMs = options?.httpTimeoutMs ?? config.httpTimeout;
  let attempts = 0;
  let consecutive5xxTicks = 0;

  for (const probeAt of config.probeSchedule) {
    const elapsed = Date.now() - startTime;
    if (elapsed > maxWaitMs) break;
    if (probeAt < elapsed) continue;
    if (probeAt > elapsed)
      await new Promise((r) => setTimeout(r, probeAt - elapsed));
    if (child.exitCode != null) return { success: false, attempts };

    let saw5xxPort: number | undefined;
    let last5xxStatus: number | undefined;

    // Try all candidate ports at this probe time.
    for (const port of ports) {
      attempts++;
      const res = await fetchProbe(port, config.probePath, httpTimeoutMs);
      if (res == null) continue; // refused/timed out on both families — still booting
      if (isServerUp(res.status, config.probePath)) {
        return {
          success: true,
          port,
          statusCode: res.status,
          respondedAt: Date.now() - startTime,
          attempts,
        };
      }
      if (res.status >= 500 && res.status < 600) {
        saw5xxPort = port;
        last5xxStatus = res.status;
      }
    }

    if (saw5xxPort != null) {
      consecutive5xxTicks++;
      if (consecutive5xxTicks >= 2) {
        return {
          success: false,
          attempts,
          port: saw5xxPort,
          statusCode: last5xxStatus,
          persistent5xx: true,
        };
      }
    } else {
      consecutive5xxTicks = 0;
    }
  }

  return { success: false, attempts };
}
