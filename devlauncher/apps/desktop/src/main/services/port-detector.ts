import type { ChildProcess } from 'node:child_process';

// Patterns to match in stdout/stderr (order by specificity)
export const PORT_PATTERNS: RegExp[] = [
  // Explicit URL patterns (highest confidence)
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})/i,
  // Vite/Remix specific: "Local: http://localhost:5173/"
  /Local:\s+https?:\/\/(?:localhost|127\.0\.0\.1):(\d{2,5})/i,
  // Django: "Starting development server at http://127.0.0.1:8000/"
  /development\s+server\s+at\s+https?:\/\/[\w.]+:(\d{2,5})/i,
  // Flask: "Running on http://127.0.0.1:5000"
  /Running\s+on\s+https?:\/\/[\w.]+:(\d{2,5})/i,
  // Streamlit: "Local URL: http://localhost:8501"
  /Local\s+URL:\s+https?:\/\/[\w.]+:(\d{2,5})/i,
  // Streamlit: "Network URL: http://192.168.1.5:8501"
  /Network\s+URL:\s*https?:\/\/[\d.]+:(\d{2,5})/i,
  // Gradio: "Running on local URL:  http://127.0.0.1:7860"
  /local\s+URL:\s+https?:\/\/[\w.]+:(\d{2,5})/i,
  // json-server: "http://localhost:3000" standalone line
  /^\s*https?:\/\/localhost:(\d{2,5})\s*$/im,
  // json-server: "Home" section with URL after it
  /Home\s*\n\s*https?:\/\/localhost:(\d{2,5})/im,
  // Go servers: "Listening on :8080"
  /listening\s+on\s+:(\d{2,5})/i,
  // "listening on port X" variations (the end of each skips IP addresses: "started on 127.0.0.1")
  /listening\s+(?:on\s+)?(?:port\s+)?:?(\d{2,5})\b(?!\.\d)/i,
  /started\s+(?:on\s+)?(?:port\s+)?:?(\d{2,5})\b(?!\.\d)/i,
  /ready\s+(?:on\s+)?(?:port\s+)?:?(\d{2,5})\b(?!\.\d)/i,
  /running\s+(?:on\s+)?(?:port\s+)?:?(\d{2,5})\b(?!\.\d)/i,
  /server\s+(?:on\s+)?(?:port\s+)?:?(\d{2,5})\b(?!\.\d)/i,
  /serving\s+(?:on|at)\s+(?:port\s+)?:?(\d{2,5})\b(?!\.\d)/i,
  // Generic ":PORT" at end of a URL-like string
  /https?:\/\/[^:]+:(\d{2,5})\/?/i,
  // "port X" standalone (lowest confidence)
  /\bport\s+:?(\d{2,5})\b/i,
];

// Common default ports by framework (fallback if stdout parsing fails)
export const DEFAULT_PORTS: Record<string, number[]> = {
  next: [3000],
  nuxt: [3000],
  react: [3000],
  vue: [5173, 8080],
  vite: [5173],
  svelte: [5173],
  astro: [4321],
  storybook: [6006],
  angular: [4200],
  express: [3000],
  fastify: [3000],
  nest: [3000],
  flask: [5000],
  django: [8000],
  fastapi: [8000],
  streamlit: [8501],
  gradio: [7860],
  rails: [3000],
  sinatra: [4567],
  hanami: [3000],
  quarkus: [8080],
  micronaut: [8080],
  ktor: [8080],
  jakarta: [8080],
  ruby: [3000, 4567, 9292],
  phoenix: [4000],
  gin: [8080],
  spring: [8080],
  "spring boot": [8080],
  laravel: [8000],
  static: [3000, 5000, 8080],
  'json-server': [3000],
};

export type PortDetectionMethod = 'stdout_parse' | 'framework_default' | 'port_scan';

/**
 * Strip ANSI escape codes. Dev servers (notably Vite) color their output and
 * bold the port number, so the raw line is `http://localhost:\x1b[1m5190\x1b[22m/`
 * — an escape sequence sits between the colon and the digits, which defeats the
 * port regexes. Strip before matching or we miss the real port and fall back to
 * the expected default (e.g. :3000), opening whatever else is on that port.
 */
function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
}

export function extractPort(text: string): number | null {
  const clean = stripAnsi(text);
  for (const rx of PORT_PATTERNS) {
    const m = clean.match(rx);
    if (!m?.[1]) continue;
    const p = parseInt(m[1], 10);
    if (p > 0 && p < 65536) return p;
  }
  return null;
}

/**
 * Attach realtime stdout/stderr listeners that parse ports from output.
 * Resolves once a port is detected, or null on timeout / process exit.
 */
export async function detectPortFromProcessOutput(
  child: ChildProcess,
  options: { timeoutMs: number }
): Promise<{ port: number; method: PortDetectionMethod; line: string } | null> {
  const timeoutMs = Math.max(0, options.timeoutMs);
  const t0 = Date.now();

  let done = false;
  const buffers = { out: '', err: '' };

  const finish = (v: { port: number; method: PortDetectionMethod; line: string } | null) => {
    done = true;
    cleanup();
    return v;
  };

  const onData = (which: 'out' | 'err') => (chunk: Buffer) => {
    if (done) return;
    buffers[which] += chunk.toString('utf-8');
    // line-buffer
    const parts = buffers[which].split(/\r?\n/);
    buffers[which] = parts.pop() ?? '';
    for (const line of parts) {
      const port = extractPort(line);
      if (port) {
        resultResolve(finish({ port, method: 'stdout_parse', line }));
        return;
      }
    }
  };

  const onExit = () => {
    if (done) return;
    resultResolve(finish(null));
  };

  const outHandler = onData('out');
  const errHandler = onData('err');
  child.stdout?.on('data', outHandler);
  child.stderr?.on('data', errHandler);
  child.once('exit', onExit);

  let timer: NodeJS.Timeout | null = null;
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      if (done) return;
      resultResolve(finish(null));
    }, timeoutMs);
  }

  const cleanup = () => {
    if (timer) clearTimeout(timer);
    child.stdout?.off('data', outHandler);
    child.stderr?.off('data', errHandler);
    child.off('exit', onExit);
  };

  let resultResolve!: (v: { port: number; method: PortDetectionMethod; line: string } | null) => void;
  const result = await new Promise<{ port: number; method: PortDetectionMethod; line: string } | null>((res) => {
    resultResolve = res;
    // quick exit if already dead
    if (child.exitCode != null) res(null);
  });

  // Avoid unused lint about t0 in some setups; keep for debugging hooks.
  void t0;
  return result;
}

