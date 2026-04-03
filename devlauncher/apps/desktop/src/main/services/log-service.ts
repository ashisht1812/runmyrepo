/**
 * Log service: buffer process stdout/stderr per instance, tail for UI.
 * Strips ANSI escape codes so the log displays cleanly.
 */

const MAX_LINES = 2000;
const LOGS = new Map<string, string[]>();

/** Strip ANSI escape sequences (colors, bold, etc.) from terminal output. */
function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').replace(/\x1b\]8;[^\\]*\\[\x07\x1b\\]/g, '');
}

/** npm/pnpm script echo lines: strip unnecessary quotes around argv (e.g. `"--"` → `--`). Works after `[stdout] ` prefix. */
function sanitizeNpmScriptEchoLine(line: string): string {
  const runIdx = line.indexOf('> ');
  if (runIdx < 0) return line;
  const head = line.slice(0, runIdx);
  const tail = line.slice(runIdx);
  if (!/^>\s/.test(tail.trimStart())) return line;
  const fixed = tail.replace(/"([^"]+?)"/g, (_, inner) => (/\s/.test(inner) ? `"${inner}"` : inner));
  return head + fixed;
}

function ensure(instanceId: string): string[] {
  let lines = LOGS.get(instanceId);
  if (!lines) {
    lines = [];
    LOGS.set(instanceId, lines);
  }
  return lines;
}

export function appendLog(instanceId: string, stream: 'stdout' | 'stderr', chunk: string): void {
  const lines = ensure(instanceId);
  const raw = chunk.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (const line of raw.split('\n')) {
    const cleaned = sanitizeNpmScriptEchoLine(stripAnsi(line));
    if (cleaned.length > 0) lines.push(`[${stream}] ${cleaned}`);
    else if (line.length > 0) lines.push('');
  }
  while (lines.length > MAX_LINES) lines.shift();
}

export function clearLog(instanceId: string): void {
  LOGS.delete(instanceId);
}

export const logService = {
  getTail(instanceId: string, lines: number = 500): Promise<string> {
    const buf = LOGS.get(instanceId);
    if (!buf || buf.length === 0) return Promise.resolve('');
    const tail = buf.slice(-Math.min(lines, buf.length));
    return Promise.resolve(tail.join('\n'));
  },
  getLogFilePath(_instanceId: string): string | null {
    return null;
  },
};
