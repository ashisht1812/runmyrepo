/**
 * Simple main-process logger. In dev, writes to console; can be extended to file.
 */

const PREFIX = '[runmyrepo]';

function writeSafely(
  method: 'info' | 'warn' | 'error' | 'debug',
  args: unknown[],
): void {
  try {
    if (method === 'info') console.info(PREFIX, ...args);
    else if (method === 'warn') console.warn(PREFIX, ...args);
    else if (method === 'error') console.error(PREFIX, ...args);
    else console.debug(PREFIX, ...args);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EPIPE') return;
    try {
      console.error(PREFIX, 'logger failed', e);
    } catch {
      // Logging must never crash the app.
    }
  }
}

export const logger = {
  info(...args: unknown[]): void {
    writeSafely('info', args);
  },
  warn(...args: unknown[]): void {
    writeSafely('warn', args);
  },
  error(...args: unknown[]): void {
    writeSafely('error', args);
  },
  debug(...args: unknown[]): void {
    if (process.env.DEBUG) {
      writeSafely('debug', args);
    }
  },
};
