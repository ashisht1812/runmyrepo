import { execSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";

async function waitForPidExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
      await new Promise((r) => setTimeout(r, 150));
    } catch {
      return true;
    }
  }
  return false;
}

/** Kill a Unix process group (detached spawn) with SIGTERM then SIGKILL. */
export async function killUnixProcessTree(pid: number): Promise<void> {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
  }
  if (await waitForPidExit(pid, 3000)) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone or inaccessible
    }
  }
}

export function killWindowsProcessTree(pid: number): void {
  execSync(`taskkill /T /F /PID ${pid}`, {
    stdio: "ignore",
    windowsHide: true,
    timeout: 5000,
  });
}

/** Kill a spawned child and its descendants (npm/node trees on Windows). */
export function killChildProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || pid <= 0) {
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    if (process.platform === "win32") {
      killWindowsProcessTree(pid);
    } else {
      void killUnixProcessTree(pid);
    }
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
}
