/**
 * Simple main-process logger. In dev, writes to console; can be extended to file.
 */

const PREFIX = '[runmyrepo]';

export const logger = {
  info(...args: unknown[]): void {
    console.info(PREFIX, ...args);
  },
  warn(...args: unknown[]): void {
    console.warn(PREFIX, ...args);
  },
  error(...args: unknown[]): void {
    console.error(PREFIX, ...args);
  },
  debug(...args: unknown[]): void {
    if (process.env.DEBUG) {
      console.debug(PREFIX, ...args);
    }
  },
};
