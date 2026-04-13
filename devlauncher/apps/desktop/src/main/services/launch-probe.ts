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
  ghost: {
    probeSchedule: [10000, 20000, 30000, 45000, 60000],
    probePath: "/ghost/",
  },
  django: {
    probePath: "/admin/",
    acceptableStatuses: [200, 301, 302],
  },
  fastapi: {
    probeSchedule: [2000, 4000, 7000, 12000, 20000, 35000],
    probePath: "/docs",
    acceptableStatuses: [200, 301, 302],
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
}> {
  const startTime = options?.startAt ?? Date.now();
  const maxWaitMs = options?.maxWaitMs ?? config.maxWait;
  let attempts = 0;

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
    } catch (e: unknown) {
      // Expected while booting: ECONNREFUSED, timeouts
      void e;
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
}> {
  const startTime = options?.startAt ?? Date.now();
  const maxWaitMs = options?.maxWaitMs ?? config.maxWait;
  const httpTimeoutMs = options?.httpTimeoutMs ?? config.httpTimeout;
  let attempts = 0;

  for (const probeAt of config.probeSchedule) {
    const elapsed = Date.now() - startTime;
    if (elapsed > maxWaitMs) break;
    if (probeAt < elapsed) continue;
    if (probeAt > elapsed)
      await new Promise((r) => setTimeout(r, probeAt - elapsed));
    if (child.exitCode != null) return { success: false, attempts };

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
      } catch {
        // Expected while booting.
      }
    }
  }

  return { success: false, attempts };
}
