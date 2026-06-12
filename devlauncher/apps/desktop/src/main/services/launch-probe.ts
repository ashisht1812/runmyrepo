import type { ChildProcess } from "node:child_process";

export interface LaunchProbeConfig {
  probeSchedule: number[]; // ms since process start
  httpTimeout: number;
  maxWait: number;
  port: number;
  probePath: string;
  acceptableStatuses: number[];
}

export const DEFAULT_PROBE_CONFIG: LaunchProbeConfig = {
  probeSchedule: [2000, 4000, 7000, 12000, 20000, 30000, 45000, 60000],
  httpTimeout: 3000,
  maxWait: 60000,
  port: 3000,
  probePath: "/",
  acceptableStatuses: [200, 301, 302, 304, 307, 308, 401, 403],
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
    acceptableStatuses: [200, 301, 302],
  },
  fastapi: {
    probeSchedule: [
      2000, 4000, 7000, 12000, 20000, 35000, 50000, 70000, 90000, 120000,
    ],
    probePath: "/",
    acceptableStatuses: [200, 301, 302, 307, 308, 401, 403, 404],
    maxWait: 120_000,
  },
  flask: {
    probeSchedule: [2000, 4000, 7000, 12000, 20000],
    probePath: "/",
    acceptableStatuses: [200, 404, 401, 403],
  },
  streamlit: {
    probeSchedule: [3000, 6000, 10000, 15000, 25000],
    probePath: "/_stcore/health",
    acceptableStatuses: [200],
  },
  "json-server": {
    probeSchedule: [1500, 3000, 5000, 8000, 12000],
    probePath: "/db",
    acceptableStatuses: [200],
  },
};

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

    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), config.httpTimeout);
      const res = await fetch(
        `http://127.0.0.1:${config.port}${config.probePath}`,
        {
          signal: controller.signal,
          redirect: "manual",
        },
      );
      clearTimeout(t);

      if (config.acceptableStatuses.includes(res.status)) {
        return {
          success: true,
          statusCode: res.status,
          respondedAt: Date.now() - startTime,
          attempts,
        };
      }
      if (res.status >= 500 && res.status < 600) {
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
    } catch (e: unknown) {
      // Expected while booting: ECONNREFUSED, timeouts
      void e;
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
      try {
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), httpTimeoutMs);
        const res = await fetch(`http://127.0.0.1:${port}${config.probePath}`, {
          signal: controller.signal,
          redirect: "manual",
        });
        clearTimeout(t);
        if (config.acceptableStatuses.includes(res.status)) {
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
      } catch {
        // Expected while booting.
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
