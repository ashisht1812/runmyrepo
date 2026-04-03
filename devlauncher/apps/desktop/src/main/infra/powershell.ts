/**
 * PowerShell helpers for Windows (port checks, etc.).
 */

import { spawnSync } from 'node:child_process';
import { logger } from './logger.js';

/**
 * Run a PowerShell one-liner and return stdout (utf-8).
 * Uses array arguments to avoid shell interpolation / command injection.
 */
export function runPowerShell(script: string): string {
  try {
    const result = spawnSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf-8', timeout: 10_000 }
    );
    if (result.error) {
      logger.debug('PowerShell spawn error', result.error);
      return '';
    }
    return result.stdout ?? '';
  } catch (e) {
    logger.debug('PowerShell unexpected error', e);
    return '';
  }
}
