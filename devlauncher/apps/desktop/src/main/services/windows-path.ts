import { execSync, execFileSync } from "node:child_process";
import path from "node:path";

/** Cached Machine+User PATH (registry); avoids spawning PowerShell on every probe during analyze. */
let cachedWinLoginPathPrefix: string | null | undefined;

export function getWinLoginPathPrefix(): string {
  if (process.platform !== "win32") return "";
  if (cachedWinLoginPathPrefix !== undefined) {
    return cachedWinLoginPathPrefix ?? "";
  }
  try {
    const out = execSync(
      `powershell.exe -NoProfile -NonInteractive -Command "$m=[Environment]::ExpandEnvironmentVariables([Environment]::GetEnvironmentVariable('Path','Machine')); $u=[Environment]::ExpandEnvironmentVariables([Environment]::GetEnvironmentVariable('Path','User')); Write-Output ($m + ';' + $u)"`,
      {
        encoding: "utf8",
        timeout: 12000,
        windowsHide: true,
      },
    ).trim();
    cachedWinLoginPathPrefix = out || null;
  } catch {
    cachedWinLoginPathPrefix = null;
  }
  return cachedWinLoginPathPrefix ?? "";
}

// Preserve the inherited Git selection; only append absolute login directories.
export function gitEnv(env = process.env, loginPath = getWinLoginPathPrefix()): NodeJS.ProcessEnv {
  if (!loginPath) return env;
  const dirs = loginPath.split(";").map(p => p.trim()).filter(p => path.win32.isAbsolute(p));
  const key = Object.keys(env).find(k => k.toUpperCase() === "PATH") ?? "PATH";
  return { ...env, [key]: [env[key], ...dirs].filter(Boolean).join(";") };
}

export function getGitVersion(): string | null {
  try {
    return execFileSync("git", ["--version"], {
      env: gitEnv(), encoding: "utf8", timeout: 5000, windowsHide: true,
    }).trim() || null;
  } catch {
    return null;
  }
}
