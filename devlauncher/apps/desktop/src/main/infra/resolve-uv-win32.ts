/**
 * Resolve `uv` on Windows when it is not on PATH (common after `pip install uv`:
 * the executable lives next to `python.exe` under `Scripts\uv.exe`).
 */
import fs from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";

function parseUvCliArgs(argsString: string): string[] {
  const t = argsString.trim();
  if (!t) return [];
  return t.split(/\s+/).filter(Boolean);
}

/**
 * Old profiles used `uv run python script.py`, which requires `python` on PATH.
 * Canonical form is `uv run script.py`.
 */
export function normalizeUvRunArgs(args: string[]): string[] {
  const a = [...args];
  if (a.length >= 2 && a[0] === "run") {
    const second = a[1].replace(/\.exe$/i, "").toLowerCase();
    if (second === "python" || second === "python3") {
      a.splice(1, 1);
    }
  }
  return a;
}

/** For `python -m uv`, avoid resolving to venv python when `uv` is only installed globally. */
function envForPythonModuleUv(
  cwd: string,
  merged: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...merged };
  const venvScriptRoots = [".venv", "venv"].map((v) =>
    path.resolve(cwd, v, "Scripts").toLowerCase(),
  );
  const strip = (p: string): string =>
    p
      .split(path.delimiter)
      .map((s) => s.trim())
      .filter((segment) => {
        if (!segment) return false;
        const seg = path.resolve(segment).toLowerCase();
        return !venvScriptRoots.some((root) => seg === root);
      })
      .join(path.delimiter);
  out.PATH = strip(out.PATH ?? "");
  if (out.Path != null) out.Path = strip(out.Path);
  return out;
}

function wherePythonCandidates(
  cwd: string,
  env: NodeJS.ProcessEnv,
): string[] {
  try {
    const out = execSync("where.exe python", {
      encoding: "utf8",
      cwd,
      env,
      windowsHide: true,
      timeout: 8000,
    });
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((l) => l.length > 0 && !/^INFO:/i.test(l));
  } catch {
    return [];
  }
}

/** `…\project\.venv\Scripts\python.exe` — that env often has no `uv` package. */
function isProjectVenvPython(cwd: string, pyExe: string): boolean {
  const c = path.resolve(cwd).toLowerCase();
  const p = path.resolve(pyExe).toLowerCase();
  for (const vDir of [".venv", "venv"]) {
    const needle = path.join(c, vDir, "scripts", "python.exe").toLowerCase();
    if (p === needle) return true;
  }
  return false;
}

function canRunImportUv(
  pyExe: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
): boolean {
  try {
    execSync(`"${pyExe}" -c "import uv"`, {
      encoding: "utf8",
      cwd,
      env,
      windowsHide: true,
      timeout: 6000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve `python -m uv <cli…>` on Windows when the profile forced `.venv\\Scripts\\python.exe`:
 * that interpreter often lacks the `uv` package; prefer `py -3`, global Python, standalone `uv.exe`, etc.
 */
export function rewriteWin32UvModuleSpawnArgs(
  uvCliArgs: string[],
  cwd: string,
  merged: NodeJS.ProcessEnv,
): { command: string; args: string[] } {
  return spawnPythonModuleUv(uvCliArgs, cwd, merged);
}

function whereUvCandidates(cwd: string, env: NodeJS.ProcessEnv): string[] {
  try {
    const out = execSync("where.exe uv", {
      encoding: "utf8",
      cwd,
      env,
      windowsHide: true,
      timeout: 8000,
    });
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((l) => l.length > 0 && !/^INFO:/i.test(l));
  } catch {
    return [];
  }
}

function spawnPythonModuleUv(
  uvCliArgs: string[],
  cwd: string,
  merged: NodeJS.ProcessEnv,
): { command: string; args: string[] } {
  const modArgs = ["-m", "uv", ...uvCliArgs];
  const forModUv = envForPythonModuleUv(cwd, merged);

  const pyLauncher = path.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "py.exe",
  );
  if (fs.existsSync(pyLauncher)) {
    try {
      execSync(`"${pyLauncher}" -3 -c "import uv"`, {
        encoding: "utf8",
        cwd,
        env: forModUv,
        windowsHide: true,
        timeout: 8000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { command: pyLauncher, args: ["-3", ...modArgs] };
    } catch {
      /* try other interpreters */
    }
  }

  for (const pyExe of wherePythonCandidates(cwd, forModUv)) {
    if (!fs.existsSync(pyExe) || pyExe.toLowerCase().includes("windowsapps"))
      continue;
    if (isProjectVenvPython(cwd, pyExe)) continue;
    if (!canRunImportUv(pyExe, forModUv, cwd)) continue;
    return { command: pyExe, args: modArgs };
  }

  // Standalone `uv` (winget/cargo) — no `pip install uv`; `python -m uv` cannot work.
  for (const uvExe of whereUvCandidates(cwd, forModUv)) {
    if (!fs.existsSync(uvExe) || uvExe.toLowerCase().includes("windowsapps"))
      continue;
    return { command: uvExe, args: uvCliArgs };
  }

  if (fs.existsSync(pyLauncher)) {
    return { command: pyLauncher, args: ["-3", ...modArgs] };
  }

  return { command: "python", args: modArgs };
}

/** Rewrite `uv …` install line for cmd.exe / shell spawn. */
export function rewriteWin32UvInstallCommandLine(
  installCommand: string,
  projectPath: string,
  env: NodeJS.ProcessEnv,
): string {
  if (process.platform !== "win32") return installCommand;
  const trimmed = installCommand.trim();
  const m = trimmed.match(/^\s*uv\s*(.*)$/i);
  if (!m) return installCommand;
  const tail = (m[1] ?? "").trim();
  const args = normalizeUvRunArgs(parseUvCliArgs(tail));
  const { command, args: outArgs } = rewriteWin32UvIfNeeded("uv", args, projectPath, env);
  return [command, ...outArgs].join(" ");
}

/**
 * Prefer project `.venv\\Scripts\\uv.exe`, then `where uv`, then `Scripts` next to
 * `python.exe`, then `python -m uv` via {@link spawnPythonModuleUv}.
 */
export function rewriteWin32UvIfNeeded(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): { command: string; args: string[] } {
  if (process.platform !== "win32") return { command, args };
  const base = path.basename(command).replace(/\.exe$/i, "").toLowerCase();
  if (base !== "uv") return { command, args };
  args = normalizeUvRunArgs(args);
  if (path.isAbsolute(command) && fs.existsSync(command)) {
    return { command, args };
  }

  const merged: NodeJS.ProcessEnv = { ...process.env, ...env };

  for (const vDir of [".venv", "venv"]) {
    const uvExe = path.join(cwd, vDir, "Scripts", "uv.exe");
    if (fs.existsSync(uvExe)) {
      return { command: uvExe, args };
    }
  }

  try {
    const out = execSync("where.exe uv", {
      encoding: "utf8",
      cwd,
      env: merged,
      windowsHide: true,
      timeout: 8000,
    });
    const lines = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((l) => l.length > 0 && !/^INFO:/i.test(l));
    for (const candidate of lines) {
      if (
        fs.existsSync(candidate) &&
        !candidate.toLowerCase().includes("windowsapps")
      ) {
        return { command: candidate, args };
      }
    }
  } catch {
    /* uv not on PATH */
  }

  try {
    const out = execSync("where.exe python", {
      encoding: "utf8",
      cwd,
      env: merged,
      windowsHide: true,
      timeout: 8000,
    });
    const lines = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((l) => l.length > 0 && !/^INFO:/i.test(l));
    for (const pyExe of lines) {
      if (!fs.existsSync(pyExe) || pyExe.toLowerCase().includes("windowsapps"))
        continue;
      const dir = path.dirname(pyExe);
      const uvBesidePy = path.join(dir, "uv.exe");
      if (fs.existsSync(uvBesidePy)) {
        return { command: uvBesidePy, args };
      }
      const scriptsUv = path.join(dir, "Scripts", "uv.exe");
      if (fs.existsSync(scriptsUv)) {
        return { command: scriptsUv, args };
      }
    }
  } catch {
    /* no python */
  }

  return spawnPythonModuleUv(args, cwd, merged);
}
