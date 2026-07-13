import type { ProjectType } from "@devlauncher/shared";
import type { Detector, FileSignature, SuggestedLaunchProfile } from "@devlauncher/shared";

function pythonExecutable(): string {
  return process.platform === "win32" ? "python" : "python3";
}

/** Lightweight trace for detector inference. Off unless DEVLAUNCHER_DEBUG_DETECT is set. */
function trace(...args: unknown[]): void {
  if (!process.env.DEVLAUNCHER_DEBUG_DETECT) return;
  try {
    // eslint-disable-next-line no-console
    console.log("[PY-DETECT]", ...args);
  } catch {
    // no-op (renderer-side fallback)
  }
}

/** Check requirements.txt or Pipfile for package names (case-insensitive). */
function hasDep(content: string | null, name: string): boolean {
  if (!content) return false;
  const lower = content.toLowerCase();
  const n = name.toLowerCase();
  if (
    lower.includes(n + "==") ||
    lower.includes(n + ">=") ||
    lower.includes(n + "~=") ||
    lower.includes(`"${n}"`) ||
    lower.includes(`'${n}'`) ||
    lower.includes(n + " =")
  ) {
    return true;
  }
  for (const line of lower.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    if (/^[-=]/.test(t)) continue;
    const head = t.split(/[\s[;]/)[0];
    if (head === n) return true;
  }
  return false;
}

/** Extract project name from pyproject.toml ([project] or [tool.poetry] name = "..." ). */
function projectNameFromPyproject(content: string | null): string | null {
  if (!content || !content.trim()) return null;
  let inProject = false;
  let inPoetry = false;
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inProject = trimmed === "[project]";
      inPoetry = trimmed === "[tool.poetry]";
      continue;
    }
    if ((inProject || inPoetry) && /^\s*name\s*=\s*/.test(line)) {
      const match = line.match(/name\s*=\s*["']([^"']+)["']/);
      if (match?.[1]?.trim()) return match[1].trim();
      return null;
    }
  }
  return null;
}

async function firstExistingPyEntry(
  readFile: (p: string) => Promise<string | null>,
  candidates: string[],
): Promise<string | null> {
  for (const c of candidates) {
    const raw = await readFile(c);
    if (raw?.trim()) return c;
  }
  return null;
}

/**
 * Look for a `FastAPI(` / `app = FastAPI()` binding — used to justify an
 * uvicorn launch profile when `pyproject.toml` doesn't even mention the dep
 * (common in research repos pinning it transitively).
 */
async function hasFastApiBinding(
  readFile: (p: string) => Promise<string | null>,
  entries: string[],
): Promise<boolean> {
  for (const e of entries) {
    const raw = await readFile(e);
    if (!raw) continue;
    if (
      /from\s+fastapi\s+import|FastAPI\s*\(/.test(raw) ||
      /app\s*=\s*FastAPI\s*\(/.test(raw)
    ) {
      return true;
    }
  }
  return false;
}

async function findFastApiModuleCandidates(
  readFile: (p: string) => Promise<string | null>,
): Promise<string[]> {
  const candidates = [
    ["app.main:app", "app/main.py"],
    ["main:app", "main.py"],
    ["src.main:app", "src/main.py"],
    ["api.main:app", "api/main.py"],
  ] as const;
  const found: string[] = [];
  for (const [modulePath, filePath] of candidates) {
    if (await hasFastApiBinding(readFile, [filePath])) {
      found.push(modulePath);
    }
  }
  return found.length > 0
    ? found
    : candidates.map(([modulePath]) => modulePath);
}

function uvicornProfile(
  modulePath: string,
  port: number,
  isDefault: boolean,
  useUv: boolean,
): SuggestedLaunchProfile {
  const py = pythonExecutable();
  const command = useUv ? "uv" : py;
  const args = useUv
    ? [
        "run",
        "-m",
        "uvicorn",
        modulePath,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ]
    : [
        "-m",
        "uvicorn",
        modulePath,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ];
  return {
    name: `uvicorn ${modulePath}${useUv ? " (uv)" : ""}`,
    kind: "command",
    command,
    args,
    exePath: null,
    workingDirectory: ".",
    env: {},
    expectedPorts: [port],
    expectedUrls: [`http://localhost:${port}`],
    isDefault,
  };
}

function scriptProfile(
  entry: string,
  port: number,
  isDefault: boolean,
  useUv: boolean,
  opts?: { cli?: boolean },
): SuggestedLaunchProfile {
  const py = pythonExecutable();
  const normalized = entry.replace(/\\/g, "/");
  const command = useUv ? "uv" : py;
  /** `uv run script.py` uses the project env; do not use `uv run python …` — Windows often has no `python` on PATH. */
  const args = useUv ? ["run", normalized] : [normalized];
  const cli = opts?.cli === true;
  const httpHints = cli
    ? { expectedPorts: [] as number[], expectedUrls: [] as string[] }
    : { expectedPorts: [port], expectedUrls: [`http://localhost:${port}`] };
  return {
    name: useUv ? `uv run ${normalized}` : `python ${normalized}`,
    kind: "command",
    command,
    args,
    exePath: null,
    workingDirectory: ".",
    env: {},
    expectedPorts: httpHints.expectedPorts,
    expectedUrls: httpHints.expectedUrls,
    isDefault,
  };
}

/** Root `main_idea2video.py` / `run_foo.py` names from file signature (sorted). */
function rootMainPyCandidates(signature: { keyFiles: string[] }): string[] {
  return signature.keyFiles
    .filter(
      (f) => /^main_.+\.py$/i.test(f) || /^run_.+\.py$/i.test(f),
    )
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Second pass when the primary detector returned no runnable profiles: same entry
 * discovery as the generic Python branch (ViMax `main_idea2video.py`, etc.).
 */
export async function pythonScriptFallbackProfiles(
  signature: Pick<FileSignature, "keyFiles">,
  readFile: (p: string) => Promise<string | null>,
): Promise<SuggestedLaunchProfile[]> {
  const uvLock = await readFile("uv.lock");
  const useUv = Boolean(uvLock);
  const port = 8000;
  const rootScripts = rootMainPyCandidates(signature);
  const entry = await firstExistingPyEntry(readFile, [
    // Prefer `main_idea2video.py`-style roots over generic `main.py` when both exist.
    ...rootScripts,
    "autoapp.py",
    "flasky.py",
    "demo_app.py",
    "main.py",
    "app.py",
    "src/main.py",
    "execution/app.py",
    "main_app.py",
    "main_server.py",
    "main_web.py",
    "main_api.py",
  ]);
  if (!entry) return [];
  const base = entry.replace(/\\/g, "/");
  const cli =
    /^main_.+\.py$/i.test(base) || /^run_.+\.py$/i.test(base);
  return [scriptProfile(entry, port, true, useUv, { cli })];
}

export const pythonDetector: Detector = async ({ signature, readFile }) => {
  const hasPy =
    signature.hasPyprojectToml ||
    signature.hasRequirementsTxt ||
    signature.hasPipfile ||
    signature.hasManagePy;
  if (!hasPy) return null;

  let type: ProjectType = "python_web_app";
  let framework: string | null = null;
  let confidence = 0.6;

  const pyproject = await readFile("pyproject.toml");
  const requirements = await readFile("requirements.txt");
  const pipfile = await readFile("Pipfile");
  const uvLock = await readFile("uv.lock");
  const managePy = signature.hasManagePy;
  const useUv = Boolean(uvLock);
  trace("inputs", {
    hasPyproject: Boolean(pyproject),
    hasRequirements: Boolean(requirements),
    hasPipfile: Boolean(pipfile),
    hasUvLock: Boolean(uvLock),
    managePy,
    useUv,
  });

  const reqContent = requirements ?? "";
  const pipContent = pipfile ?? "";

  if (
    managePy ||
    reqContent.includes("django") ||
    pipContent.includes("django")
  ) {
    type = "python_web_app";
    framework = "Django";
    confidence = 0.95;
  } else if (
    hasDep(reqContent, "flask") ||
    hasDep(pipContent, "flask") ||
    (pyproject && pyproject.toLowerCase().includes("flask"))
  ) {
    type = "python_web_app";
    framework = "Flask";
    confidence = 0.95;
  } else if (
    hasDep(reqContent, "fastapi") ||
    hasDep(pipContent, "fastapi") ||
    (pyproject && pyproject.toLowerCase().includes("fastapi"))
  ) {
    type = "python_web_app";
    framework = "FastAPI";
    confidence = 0.95;
  } else if (
    hasDep(reqContent, "streamlit") ||
    hasDep(pipContent, "streamlit") ||
    (pyproject && pyproject.includes("streamlit"))
  ) {
    type = "python_web_ui";
    framework = "Streamlit";
    confidence = 0.95;
  } else if (
    hasDep(reqContent, "gradio") ||
    hasDep(pipContent, "gradio") ||
    (pyproject && pyproject.includes("gradio"))
  ) {
    type = "python_web_ui";
    framework = "Gradio";
    confidence = 0.95;
  } else if (pyproject || requirements || pipfile) {
    framework = null;
    confidence = 0.7;
  }

  const profiles: SuggestedLaunchProfile[] = [];
  const py = pythonExecutable();
  const port = 8000;

  if (managePy) {
    profiles.push({
      name: useUv ? "uv run manage.py runserver" : "runserver",
      kind: "command",
      command: useUv ? "uv" : py,
      args: useUv
        ? ["run", "manage.py", "runserver", `0.0.0.0:${port}`]
        : ["manage.py", "runserver", `0.0.0.0:${port}`],
      exePath: null,
      workingDirectory: ".",
      env: {},
      expectedPorts: [port],
      expectedUrls: [`http://localhost:${port}`],
      isDefault: true,
    });
  } else if (framework === "Flask") {
    const entry =
      (await firstExistingPyEntry(readFile, [
        "autoapp.py",
        "flasky.py",
        "app.py",
        "project/app.py",
        "main.py",
        "hello.py",
        "wsgi.py",
        "src/app.py",
        "execution/app.py",
      ])) ?? "app.py";
    const flaskAppTarget = entry
      .replace(/\\/g, "/")
      .replace(/\.py$/i, "")
      .replace(/\//g, ".");
    profiles.push({
      name: "flask run",
      kind: "command",
      command: py,
      args: [
        "-m",
        "flask",
        "--app",
        flaskAppTarget,
        "run",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      exePath: null,
      workingDirectory: ".",
      env: { FLASK_ENV: "development" },
      expectedPorts: [port],
      expectedUrls: [`http://localhost:${port}`],
      isDefault: true,
    });
  } else if (framework === "Streamlit") {
    const entry =
      (await firstExistingPyEntry(readFile, [
        "Home.py",
        "streamlit_app.py",
        "demo_app.py",
        "app.py",
        "main.py",
        "src/app.py",
      ])) ?? "app.py";
    profiles.push({
      name: "streamlit",
      kind: "command",
      command: py,
      args: [
        "-m",
        "streamlit",
        "run",
        entry.replace(/\\/g, "/"),
        "--server.headless=true",
        "--browser.gatherUsageStats=false",
        "--server.address=127.0.0.1",
        "--server.port=8501",
      ],
      exePath: null,
      workingDirectory: ".",
      env: {
        STREAMLIT_BROWSER_GATHER_USAGE_STATS: "false",
        STREAMLIT_SERVER_HEADLESS: "true",
        STREAMLIT_SERVER_PORT: "8501",
        BROWSER: "none",
      },
      expectedPorts: [8501],
      expectedUrls: [
        "http://localhost:8501",
        "http://127.0.0.1:8501",
      ],
      isDefault: true,
    });
  } else if (framework === "Gradio") {
    const entry =
      (await firstExistingPyEntry(readFile, [
        "app.py",
        "main.py",
        "src/app.py",
      ])) ?? "app.py";
    profiles.push({
      name: "gradio",
      kind: "command",
      command: py,
      args: [entry.replace(/\\/g, "/")],
      exePath: null,
      workingDirectory: ".",
      env: {},
      expectedPorts: [7860],
      expectedUrls: ["http://localhost:7860"],
      isDefault: true,
    });
  } else if (framework === "FastAPI") {
    const moduleCandidates = await findFastApiModuleCandidates(readFile);
    let first = true;
    for (const mod of moduleCandidates) {
      profiles.push(uvicornProfile(mod, port, first, useUv));
      first = false;
    }
  } else {
    const rootScripts = rootMainPyCandidates(signature);
    const entry = await firstExistingPyEntry(readFile, [
      ...rootScripts,
      "autoapp.py",
      "flasky.py",
      "demo_app.py",
      "main.py",
      "app.py",
      "hello.py",
      "src/main.py",
      "execution/app.py",
      "main_app.py",
      "main_server.py",
      "main_web.py",
      "main_api.py",
    ]);
    trace("generic-python branch", { entry, rootScripts });
    if (entry) {
      const base = entry.replace(/\\/g, "/");
      const cli =
        /^main_.+\.py$/i.test(base) || /^run_.+\.py$/i.test(base);
      profiles.push(scriptProfile(entry, port, true, useUv, { cli }));
    }

    // Only offer an uvicorn fallback if the code itself binds a FastAPI app.
    // For CLI/research repos (e.g. `uv sync` + `main_*.py` scripts) an
    // uvicorn guess just yields "No module named uvicorn" and confuses users.
    const fastApiHere = await hasFastApiBinding(
      readFile,
      [
        "main.py",
        "app.py",
        "src/main.py",
        "app/main.py",
        "api/main.py",
      ],
    );
    trace("fastapi binding scan", { fastApiHere });
    if (fastApiHere) {
      profiles.push(
        uvicornProfile("main:app", port, profiles.length === 0, useUv),
      );
    }
  }

  const projectName = projectNameFromPyproject(pyproject);

  trace("result", {
    type,
    framework,
    confidence,
    profileCount: profiles.length,
    defaultProfile:
      profiles.find((p) => p.isDefault)?.name ?? "(none)",
    profiles: profiles.map((p) => ({
      name: p.name,
      command: p.command,
      args: p.args,
    })),
  });

  return {
    type,
    framework,
    language: "Python",
    confidence,
    suggestedLaunchProfiles: profiles,
    metadata: projectName ? { projectName } : {},
  };
};
