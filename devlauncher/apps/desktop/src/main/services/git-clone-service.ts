/**
 * Git clone execution with progress parsing and directory size.
 */

import { randomUUID } from 'node:crypto';
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import process from 'node:process';
import fs from 'node:fs';
import path from 'node:path';
import { gitEnv } from './windows-path.js';

/** Get free disk space in bytes for the filesystem containing the given path. Uses fs.statfsSync when available (Node 18.15+), with Windows wmic fallback. */
export function getFreeDiskSpace(dirPath: string): number {
  const normalized = path.resolve(dirPath);
  try {
    const fsStatfsSync = (fs as unknown as { statfsSync?: (p: string) => { bfree: number; bsize: number } }).statfsSync;
    if (typeof fsStatfsSync === 'function') {
      const s = fsStatfsSync(normalized);
      const free = Number(s.bfree) * Number(s.bsize);
      if (Number.isFinite(free) && free >= 0) return free;
    }
  } catch {
    // fall through to Windows fallback
  }
  if (process.platform === 'win32') {
    try {
      const root = path.parse(normalized).root || dirPath;
      const driveLetter = (root.replace(/[\\/]$/, '').slice(0, 1) || 'C').toUpperCase();
      const out = execSync(
        `wmic logicaldisk where "DeviceID='${driveLetter}:'" get FreeSpace /value`,
        { encoding: 'utf8', windowsHide: true }
      );
      const match = out.match(/FreeSpace=(\d+)/);
      return match ? parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER;
    } catch {
      // ignore
    }
  }
  return Number.MAX_SAFE_INTEGER;
}
import type { CloneProgress } from '@devlauncher/shared';

export interface CloneOptions {
  url: string;
  destination: string;
  shallow: boolean;
  branch: string | null;
}

export interface CloneResult {
  success: boolean;
  destination: string;
  durationSeconds: number;
  sizeBytes: number;
  error: string | null;
}

const RECEIVING_RE = /Receiving objects:\s+(\d+)%\s+\((\d+)\/(\d+)\)(?:,\s+([\d.]+)\s+(\w+iB))?/;
const RESOLVING_RE = /Resolving deltas:\s+(\d+)%/;
const COMPRESSING_RE = /Compressing objects:\s+(\d+)%/;
const CHECKING_OUT_RE = /Checking out files:\s*(\d+)\s*%/;

function parseSizeToBytes(sizeStr: string, unit: string): number {
  const n = parseFloat(sizeStr);
  if (Number.isNaN(n)) return 0;
  const u = (unit || '').toLowerCase();
  if (u === 'kib') return Math.round(n * 1024);
  if (u === 'mib') return Math.round(n * 1024 * 1024);
  if (u === 'gib') return Math.round(n * 1024 * 1024 * 1024);
  if (u === 'kb') return Math.round(n * 1000);
  if (u === 'mb') return Math.round(n * 1000 * 1000);
  if (u === 'gb') return Math.round(n * 1000 * 1000 * 1000);
  return 0;
}

/**
 * Recursively compute total size of all files in a directory (cross-platform).
 */
export function getDirectorySize(dirPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(dirPath)) {
      resolve(0);
      return;
    }
    let total = 0;
    function walk(dir: string): void {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        reject(e);
        return;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        try {
          const stat = fs.statSync(full);
          if (stat.isFile()) total += stat.size;
          else if (stat.isDirectory()) walk(full);
        } catch {
          // skip symlinks or permission errors
        }
      }
    }
    try {
      walk(dirPath);
      resolve(total);
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * Resolve destination path: basePath/repoName, or repoName-2, -3, ... up to -99 if it exists.
 */
export function resolveDestination(basePath: string, repoName: string): string {
  const normalized = path.normalize(basePath);
  let candidate = path.join(normalized, repoName);
  if (!fs.existsSync(candidate)) return candidate;
  for (let i = 2; i <= 999; i++) {
    candidate = path.join(normalized, `${repoName}-${i}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  const suffix = Date.now().toString(36);
  candidate = path.join(normalized, `${repoName}-${suffix}`);
  if (!fs.existsSync(candidate)) return candidate;
  return path.join(normalized, `${repoName}-fallback-${randomUUID().slice(0, 8)}`);
}

function rmRecursiveSync(dir: string): void {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) rmRecursiveSync(full);
    else fs.unlinkSync(full);
  }
  fs.rmdirSync(dir);
}

/**
 * Clone a repo; returns a promise and a cancel function. Progress is reported via onProgress.
 */
export function cloneRepo(
  options: CloneOptions,
  onProgress: (progress: CloneProgress) => void
): { promise: Promise<CloneResult>; cancel: () => void } {
  const { url, destination, shallow, branch } = options;
  let child: ChildProcess | null = null;
  const startTime = Date.now();

  const cancel = () => {
    if (child) {
      child.kill('SIGTERM');
      child = null;
      try {
        if (fs.existsSync(destination)) rmRecursiveSync(destination);
      } catch {
        // ignore cleanup errors
      }
    }
  };

  if (fs.existsSync(destination)) {
    throw new Error('DESTINATION_EXISTS');
  }

  const parentDir = path.dirname(destination);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }

  const args: string[] = ['clone', '--progress'];
  if (process.platform === 'win32') args.push('-c', 'core.longpaths=true');
  if (shallow) args.push('--depth', '1');
  if (branch) args.push('--branch', branch);
  args.push(url, destination);

  const promise = new Promise<CloneResult>((resolve) => {
    child = spawn('git', args, { env: gitEnv(), stdio: ['pipe', 'pipe', 'pipe'] });

    let stderr = '';
    let lastPercent = 0;
    let lastPhase = 'Starting…';
    let receivedBytes = 0;
    let lastProgressTime = Date.now();

    const sendProgress = (phase: string, percent: number) => {
      lastPhase = phase;
      lastPercent = percent;
      lastProgressTime = Date.now();
      onProgress({
        status: 'cloning',
        phase,
        percent,
        receivedBytes,
        totalBytes: 0,
        elapsedSeconds: (Date.now() - startTime) / 1000,
        error: null,
      });
    };

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;
      const lines = text.split(/\r?\n/);
      for (const line of lines) {
        const receiving = line.match(RECEIVING_RE);
        if (receiving) {
          const [, pct, , , sizeStr, unit] = receiving;
          const p = Math.min(100, parseInt(pct, 10));
          if (sizeStr && unit) receivedBytes = parseSizeToBytes(sizeStr, unit);
          sendProgress(`Receiving objects: ${p}%`, p);
          continue;
        }
        const resolving = line.match(RESOLVING_RE);
        if (resolving) {
          const pct = parseInt(resolving[1], 10);
          sendProgress(`Resolving deltas: ${pct}%`, Math.min(100, pct));
          continue;
        }
        const compressing = line.match(COMPRESSING_RE);
        if (compressing) {
          const pct = parseInt(compressing[1], 10);
          sendProgress(`Compressing objects: ${pct}%`, Math.min(100, pct));
          continue;
        }
        const checkingOut = line.match(CHECKING_OUT_RE);
        if (checkingOut) {
          const pct = parseInt(checkingOut[1], 10);
          sendProgress(`Checking out files: ${pct}%`, Math.min(100, pct));
        }
      }
    });

    // When git is silent (e.g. "Resolving deltas" on huge repos), send a pulse so the UI shows activity and elapsed time.
    const progressPulse = setInterval(() => {
      if (!child) {
        clearInterval(progressPulse);
        return;
      }
      const elapsed = (Date.now() - startTime) / 1000;
      if (Date.now() - lastProgressTime > 1500) {
        const pulsePercent = lastPercent === 0 ? 8 : Math.min(95, lastPercent + 5);
        const phase = lastPercent === 0 && lastPhase.startsWith('Resolving')
          ? 'Resolving deltas… (may take a while for large repos)'
          : lastPhase.includes('…') ? lastPhase : `${lastPhase} …`;
        onProgress({
          status: 'cloning',
          phase,
          percent: pulsePercent,
          receivedBytes,
          totalBytes: 0,
          elapsedSeconds: elapsed,
          error: null,
        });
        lastProgressTime = Date.now();
      }
    }, 1500);

    child.on('error', (err) => {
      clearInterval(progressPulse);
      child = null;
      try {
        if (fs.existsSync(destination)) rmRecursiveSync(destination);
      } catch {
        // ignore
      }
      resolve({
        success: false,
        destination,
        durationSeconds: (Date.now() - startTime) / 1000,
        sizeBytes: 0,
        error: err.message,
      });
    });

    child.on('exit', async (code) => {
      clearInterval(progressPulse);
      child = null;
      const durationSeconds = (Date.now() - startTime) / 1000;
      if (code !== 0) {
        try {
          if (fs.existsSync(destination)) rmRecursiveSync(destination);
        } catch {
          // ignore
        }
        const lines = stderr.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        let errorMsg: string;
        const fatalLine = lines.find((l) => /^\s*fatal:/.test(l) || /^\s*error:/.test(l));
        if (fatalLine) {
          errorMsg = fatalLine.replace(/^\s*fatal:\s*/i, '').replace(/^\s*error:\s*/i, '');
        } else if (lines.length > 0) {
          errorMsg = lines.slice(-3).join(' ');
        } else {
          errorMsg = `Git exited with code ${code}`;
        }
        if (stderr.includes('Repository not found')) errorMsg = 'Repository not found or not accessible';
        else if (stderr.includes('Authentication failed')) errorMsg = 'Authentication required for private repository';
        else if (stderr.includes('already exists and is not an empty directory')) errorMsg = 'Destination folder already exists';
        else if (stderr.includes('Filename too long') || stderr.includes('ENAMETOOLONG')) errorMsg = 'Path or filename too long. Try a shorter destination path (e.g. C:\\Dev\\AFFINE).';
        else if (stderr.includes('git restore') || stderr.includes('checkout')) errorMsg = errorMsg ? `${errorMsg} (exit ${code})` : `Checkout failed (exit ${code}). Try a shorter destination path (e.g. C:\\Dev\\AFFINE) or clone without shallow.`;
        resolve({
          success: false,
          destination,
          durationSeconds,
          sizeBytes: 0,
          error: errorMsg,
        });
        return;
      }
      let sizeBytes = 0;
      try {
        sizeBytes = await getDirectorySize(destination);
      } catch {
        // ignore
      }
      resolve({
        success: true,
        destination,
        durationSeconds,
        sizeBytes,
        error: null,
      });
    });
  });

  return { promise, cancel };
}
