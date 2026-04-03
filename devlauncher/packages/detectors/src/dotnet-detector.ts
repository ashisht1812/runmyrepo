import fs from "node:fs";
import type { ProjectType } from "@devlauncher/shared";
import type { Detector, SuggestedLaunchProfile } from "@devlauncher/shared";

/**
 * Read Properties/launchSettings.json and extract the first http/https ports
 * from the first "Project" commandName profile (or any profile as fallback).
 * Returns null ports when the file is absent or unparseable.
 */
async function readLaunchSettingsPorts(
  readFile: (rel: string) => Promise<string | null>,
): Promise<{ httpPort: number | null; httpsPort: number | null }> {
  const raw = await readFile("Properties/launchSettings.json");
  if (!raw) return { httpPort: null, httpsPort: null };
  try {
    const settings = JSON.parse(raw) as {
      profiles?: Record<string, { commandName?: string; applicationUrl?: string }>;
    };
    const profiles = settings.profiles ? Object.values(settings.profiles) : [];
    const target =
      profiles.find((p) => p.commandName === "Project") ?? profiles[0];
    if (!target?.applicationUrl) return { httpPort: null, httpsPort: null };
    let httpPort: number | null = null;
    let httpsPort: number | null = null;
    for (const url of target.applicationUrl.split(";")) {
      const m = url.trim().match(/^(https?):\/\/[^:]+:(\d+)/i);
      if (!m) continue;
      const p = parseInt(m[2]!, 10);
      if (p <= 0 || p >= 65536) continue;
      if (m[1]!.toLowerCase() === "http" && httpPort === null) httpPort = p;
      if (m[1]!.toLowerCase() === "https" && httpsPort === null) httpsPort = p;
    }
    return { httpPort, httpsPort };
  } catch {
    return { httpPort: null, httpsPort: null };
  }
}

function listSlnFiles(folderPath: string): string[] {
  try {
    return fs
      .readdirSync(folderPath)
      .filter((f) => f.toLowerCase().endsWith(".sln"));
  } catch {
    return [];
  }
}

/** Parse a `.sln` for relative `.csproj` paths (Visual Studio format). */
function csprojPathsFromSln(content: string): string[] {
  const out: string[] = [];
  const re =
    /Project\s*\(\s*"[^"]*"\s*\)\s*=\s*"[^"]*"\s*,\s*"([^"]+\.csproj)"/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const p = m[1]?.replace(/\\/g, "/");
    if (p) out.push(p);
  }
  return out;
}

async function resolveCsprojPathFromSln(
  folderPath: string,
  readFile: (rel: string) => Promise<string | null>,
): Promise<{ relPath: string; content: string } | null> {
  const slnNames = listSlnFiles(folderPath);
  for (const name of slnNames) {
    const content = await readFile(name);
    if (!content) continue;
    const candidates = csprojPathsFromSln(content);
    let best: { relPath: string; content: string; web: boolean } | null = null;
    for (const rel of candidates) {
      const normalized = rel.replace(/\\/g, "/");
      const projRaw = await readFile(normalized);
      if (!projRaw) continue;
      const isWeb =
        /Sdk="Microsoft\.NET\.Sdk\.Web"/i.test(projRaw) ||
        /<ProjectReference.*Web/i.test(projRaw);
      if (isWeb) {
        return { relPath: normalized, content: projRaw };
      }
      if (!best) best = { relPath: normalized, content: projRaw, web: false };
    }
    if (best) return { relPath: best.relPath, content: best.content };
  }
  return null;
}

export const dotnetDetector: Detector = async ({
  folderPath,
  signature,
  readFile,
}) => {
  if (!signature.hasCsproj && !signature.hasSln) return null;

  let csprojPath: string | null = null;
  if (signature.hasCsproj) {
    const match = signature.keyFiles.find((f) => f.endsWith(".csproj"));
    csprojPath = match ?? null;
  }
  if (!csprojPath && signature.keyFiles.length > 0) {
    csprojPath = signature.keyFiles.find((f) => f.endsWith(".csproj")) ?? null;
  }
  if (!csprojPath) {
    const entries = signature.keyFiles.filter((f) => f.endsWith(".csproj"));
    csprojPath = entries[0] ?? null;
  }

  let raw = csprojPath ? await readFile(csprojPath) : null;

  if (!raw && signature.hasSln) {
    const fromSln = await resolveCsprojPathFromSln(folderPath, readFile);
    if (fromSln) {
      csprojPath = fromSln.relPath;
      raw = fromSln.content;
    }
  }

  if (!raw || !csprojPath) return null;

  const isWeb =
    /Sdk="Microsoft\.NET\.Sdk\.Web"/i.test(raw) ||
    /<ProjectReference.*Web/i.test(raw);
  const isWinExe =
    /OutputType\s*=\s*["']WinExe["']/i.test(raw) ||
    /OutputType\s*>\s*WinExe/i.test(raw);

  const assemblyNameMatch = raw.match(
    /<AssemblyName>\s*([^<]+)\s*<\/AssemblyName>/i,
  );
  const stemFromPath =
    csprojPath
      .replace(/\.csproj$/i, "")
      .split(/[/\\]/)
      .pop() || null;
  const projectName = assemblyNameMatch?.[1]?.trim() || stemFromPath || null;

  const type: ProjectType = isWinExe
    ? "dotnet_desktop_app"
    : isWeb
      ? "dotnet_web_app"
      : "dotnet_web_app";
  const framework = isWeb ? "ASP.NET Core" : isWinExe ? "WPF/WinForms" : ".NET";

  const normalizedCsproj = csprojPath.replace(/\\/g, "/");
  const needsProjectFlag =
    /[/\\]/.test(normalizedCsproj) ||
    (signature.hasSln && !signature.hasCsproj);

  const runArgs: string[] = needsProjectFlag
    ? ["run", "--project", normalizedCsproj]
    : ["run"];

  // Prefer ports from launchSettings.json; fall back to ASP.NET Core defaults.
  const { httpPort, httpsPort } = await readLaunchSettingsPorts(readFile);
  const httpP = httpPort ?? 5000;
  const httpsP = httpsPort ?? 5001;

  const webPorts = isWeb
    ? httpsPort !== null ? [httpP, httpsP] : [httpP]
    : [];
  const webUrls = isWeb
    ? httpsPort !== null
      ? [`http://localhost:${httpP}`, `https://localhost:${httpsP}`]
      : [`http://localhost:${httpP}`]
    : [];

  const profiles: SuggestedLaunchProfile[] = [
    {
      name: "run",
      kind: "command",
      command: "dotnet",
      args: runArgs,
      exePath: null,
      workingDirectory: ".",
      env: {},
      expectedPorts: webPorts,
      expectedUrls: webUrls,
      isDefault: true,
    },
  ];

  if (isWeb) {
    profiles.push({
      name: "watch",
      kind: "command",
      command: "dotnet",
      args: ["watch", ...runArgs],
      exePath: null,
      workingDirectory: ".",
      env: {},
      expectedPorts: webPorts,
      expectedUrls: webUrls,
      isDefault: false,
    });
  }

  return {
    type,
    framework,
    language: "C#",
    confidence: 0.9,
    suggestedLaunchProfiles: profiles,
    metadata: projectName ? { projectName } : {},
  };
};
