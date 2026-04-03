import type { ProjectType } from "@devlauncher/shared";
import type { Detector, SuggestedLaunchProfile } from "@devlauncher/shared";

function pythonExecutable(): string {
  return process.platform === "win32" ? "python" : "python3";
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

function uvicornProfile(
  modulePath: string,
  port: number,
  isDefault: boolean,
): SuggestedLaunchProfile {
  const py = pythonExecutable();
  return {
    name: `uvicorn ${modulePath}`,
    kind: "command",
    command: py,
    args: [
      "-m",
      "uvicorn",
      modulePath,
      "--reload",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    exePath: null,
    workingDirectory: ".",
    env: {},
    expectedPorts: [port],
    expectedUrls: [`http://localhost:${port}`],
    isDefault,
  };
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
  const managePy = signature.hasManagePy;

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
      name: "runserver",
      kind: "command",
      command: py,
      args: ["manage.py", "runserver", `0.0.0.0:${port}`],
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
        "app.py",
        "main.py",
        "wsgi.py",
        "src/app.py",
        "execution/app.py",
      ])) ?? "app.py";
    profiles.push({
      name: "flask run",
      kind: "command",
      command: py,
      args: [
        "-m",
        "flask",
        "--app",
        entry.replace(/\\/g, "/"),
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
        "app.py",
        "main.py",
        "src/app.py",
      ])) ?? "app.py";
    profiles.push({
      name: "streamlit",
      kind: "command",
      command: py,
      args: ["-m", "streamlit", "run", entry.replace(/\\/g, "/")],
      exePath: null,
      workingDirectory: ".",
      env: {},
      expectedPorts: [8501],
      expectedUrls: ["http://localhost:8501"],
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
    const moduleCandidates = [
      "main:app",
      "app.main:app",
      "src.main:app",
      "api.main:app",
    ];
    let first = true;
    for (const mod of moduleCandidates) {
      profiles.push(uvicornProfile(mod, port, first));
      first = false;
    }
  } else {
    const entry = await firstExistingPyEntry(readFile, [
      "main.py",
      "app.py",
      "src/main.py",
      "execution/app.py",
    ]);
    if (entry) {
      profiles.push({
        name: "run module",
        kind: "command",
        command: py,
        args: [entry.replace(/\\/g, "/")],
        exePath: null,
        workingDirectory: ".",
        env: {},
        expectedPorts: [port],
        expectedUrls: [`http://localhost:${port}`],
        isDefault: true,
      });
    }
    profiles.push(uvicornProfile("main:app", port, profiles.length === 0));
  }

  const projectName = projectNameFromPyproject(pyproject);

  return {
    type,
    framework,
    language: "Python",
    confidence,
    suggestedLaunchProfiles: profiles,
    metadata: projectName ? { projectName } : {},
  };
};
