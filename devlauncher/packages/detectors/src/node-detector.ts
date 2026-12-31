import type { ProjectType } from "@devlauncher/shared";
import type {
  Detector,
  FileSignature,
  SuggestedLaunchProfile,
} from "@devlauncher/shared";

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

interface PackageJson {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function inferPort(scripts: Record<string, string> | undefined): number | null {
  if (!scripts) return null;
  const dev = scripts.dev ?? scripts.start;
  if (!dev) return null;
  const match = dev.match(/(?:port|--port|=)\s*(\d+)/i) ?? dev.match(/:(\d+)/);
  if (match?.[1] == null) return null;
  const port = parseInt(match[1], 10);
  return port > 0 && port < 65536 ? port : null;
}

function inferFramework(pkg: PackageJson): {
  type: ProjectType;
  framework: string | null;
  flags: { hasNx: boolean; hasTurbo: boolean; hasLerna: boolean };
} {
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const keys = Object.keys(deps).map((k) => k.toLowerCase());

  const hasNx = keys.some((k) => k === "nx" || k.startsWith("@nx/"));
  const hasTurbo = keys.some((k) => k === "turbo");
  const hasLerna = keys.some((k) => k === "lerna");
  const hasElectron = keys.some(
    (k) =>
      k === "electron" ||
      k === "electron-builder" ||
      k === "electron-forge" ||
      k === "electron-vite",
  );
  const hasTauri =
    keys.some((k) => k.startsWith("@tauri-apps/")) ||
    Object.values(pkg.scripts ?? {}).some((s) => /\btauri\b/i.test(s));

  if (hasElectron) {
    return {
      type: "generic_desktop_app",
      framework: "Electron",
      flags: { hasNx, hasTurbo, hasLerna },
    };
  }
  if (hasTauri) {
    return {
      type: "generic_desktop_app",
      framework: "Tauri",
      flags: { hasNx, hasTurbo, hasLerna },
    };
  }

  if (keys.some((k) => k === "next"))
    return {
      type: "node_web_app",
      framework: "Next.js",
      flags: { hasNx, hasTurbo, hasLerna },
    };
  if (
    keys.some((k) => k === "nuxt") ||
    keys.some((k) => k.startsWith("nuxt")) ||
    keys.some((k) => k.startsWith("@nuxt/"))
  )
    return {
      type: "node_web_app",
      framework: "Nuxt",
      flags: { hasNx, hasTurbo, hasLerna },
    };

  // Specific framework checks must run before generic build/runtime deps.
  if (keys.some((k) => k === "@sveltejs/kit")) {
    return {
      type: "node_web_app",
      framework: "SvelteKit",
      flags: { hasNx, hasTurbo, hasLerna },
    };
  }
  if (keys.some((k) => k === "astro")) {
    return {
      type: "node_web_app",
      framework: "Astro",
      flags: { hasNx, hasTurbo, hasLerna },
    };
  }
  if (
    keys.some((k) => k === "@remix-run/react") ||
    keys.some((k) => k.startsWith("@remix-run/")) ||
    keys.some((k) => k.startsWith("remix-")) ||
    Object.values(pkg.scripts ?? {}).some((s) => /\bremix\b/i.test(s))
  ) {
    return {
      type: "node_web_app",
      framework: "Remix",
      flags: { hasNx, hasTurbo, hasLerna },
    };
  }

  // Storybook: common dev-server for UI component repos.
  if (keys.some((k) => k === "storybook" || k.startsWith("@storybook/"))) {
    return {
      type: "node_web_app",
      framework: "Storybook",
      flags: { hasNx, hasTurbo, hasLerna },
    };
  }
  if (
    keys.some((k) => k === "vite") ||
    keys.some((k) => k === "@vitejs/plugin-react")
  ) {
    return {
      type: "node_web_app",
      framework: "Vite",
      flags: { hasNx, hasTurbo, hasLerna },
    };
  }
  if (keys.some((k) => k === "react") || keys.some((k) => k === "react-dom")) {
    return {
      type: "node_web_app",
      framework: "React",
      flags: { hasNx, hasTurbo, hasLerna },
    };
  }
  if (keys.some((k) => k === "express"))
    return {
      type: "node_api",
      framework: "Express",
      flags: { hasNx, hasTurbo, hasLerna },
    };

  const base: { type: ProjectType; framework: string | null } =
    pkg.scripts?.dev || pkg.scripts?.start
      ? { type: "node_web_app", framework: null }
      : { type: "node_web_app", framework: null };

  return { ...base, flags: { hasNx, hasTurbo, hasLerna } };
}

function defaultPortForFramework(framework: string | null | undefined): number {
  const k = framework?.toLowerCase().trim();
  if (!k) return 3000;
  if (k.includes("next")) return 3000;
  if (k.includes("nuxt")) return 3000;
  if (k.includes("vite")) return 5173;
  if (k.includes("svelte")) return 5173;
  if (k.includes("astro")) return 4321;
  if (k.includes("storybook")) return 6006;
  if (k.includes("remix")) return 3000;
  if (k.includes("react")) return 3000;
  return 3000;
}

function packageManagerFromLockfile(signature: FileSignature): string {
  // bun first: bun projects use workspace:* and `bun run --filter`, which
  // npm/pnpm cannot resolve. A bun.lock means the repo expects bun.
  if (signature.hasBunLock) return "bun";
  if (signature.hasPnpmLock) return "pnpm";
  if (signature.hasYarnLock) return "yarn";
  return "npm";
}

async function buildNxLaunchProfile(
  _folderPath: string,
  pkg: PackageJson,
  port: number | null,
  _signature: FileSignature,
  readFile: (filePath: string) => Promise<string | null>,
): Promise<SuggestedLaunchProfile | null> {
  // Nx monorepo detection: require nx dependency and workspace config.
  const scripts = pkg.scripts ?? {};
  const hasNxScript = Object.values(scripts).some(
    (v) => v && v.includes("nx "),
  );

  if (!hasNxScript) return null;

  let projectName: string | null = null;
  try {
    const rawProjectJson = await readFile("project.json");
    if (rawProjectJson) {
      const pj = parseJson<{
        name?: string;
        targets?: Record<string, unknown>;
      }>(rawProjectJson);
      if (pj?.name && typeof pj.name === "string") {
        projectName = pj.name.trim();
      }
    }
  } catch {
    // ignore and fall back
  }

  const baseDir = ".";
  const url = port ? `http://localhost:${port}` : null;

  return {
    name: "serve",
    kind: "command",
    command: "npx",
    args: projectName ? ["nx", "serve", projectName] : ["nx", "serve"],
    exePath: null,
    workingDirectory: baseDir,
    env: {},
    expectedPorts: port ? [port] : [],
    expectedUrls: url ? [url] : [],
    isDefault: true,
  };
}

/** Turbo 2 defaults to low concurrency; many persistent `dev` tasks require a higher cap or startup fails. */
const TURBO_RUN_DEV_CONCURRENCY = 999;

function buildTurboLaunchProfile(port: number | null): SuggestedLaunchProfile {
  const baseDir = ".";
  const url = port ? `http://localhost:${port}` : null;
  return {
    name: "dev",
    kind: "command",
    command: "npx",
    args: ["turbo", "run", "dev", `--concurrency=${TURBO_RUN_DEV_CONCURRENCY}`],
    exePath: null,
    workingDirectory: baseDir,
    env: {},
    expectedPorts: port ? [port] : [],
    expectedUrls: url ? [url] : [],
    isDefault: true,
  };
}

/** Many Turborepo apps expose the web UI from a single package — faster to boot than full `turbo run dev`. */
function buildTurboChildAppLaunchProfile(
  relativeDir: string,
  displayLabel: string,
  port: number | null,
  signature: FileSignature,
  webPkg: PackageJson,
): SuggestedLaunchProfile {
  const pm = packageManagerFromLockfile(signature);
  const scripts = webPkg.scripts ?? {};
  const script = scripts.dev ? "dev" : scripts.start ? "start" : null;
  const webPort = inferPort(scripts) ?? port ?? 3000;
  const url = `http://localhost:${webPort}`;
  return {
    name: displayLabel,
    kind: "command",
    command: pm,
    args: script ? ["run", script] : ["run", "dev"],
    exePath: null,
    workingDirectory: relativeDir,
    env: {},
    expectedPorts: [webPort],
    expectedUrls: [url],
    isDefault: true,
  };
}

const TURBO_APP_DIR_CANDIDATES: { dir: string; label: string }[] = [
  { dir: "apps/web", label: "Web app (apps/web)" },
  { dir: "apps/frontend", label: "Frontend (apps/frontend)" },
  { dir: "apps/client", label: "Client (apps/client)" },
  { dir: "frontend", label: "Frontend (frontend)" },
  { dir: "web", label: "Web (web)" },
];

async function tryFirstTurboRunnablePackage(
  readFile: (filePath: string) => Promise<string | null>,
  port: number | null,
  signature: FileSignature,
): Promise<SuggestedLaunchProfile | null> {
  for (const { dir, label } of TURBO_APP_DIR_CANDIDATES) {
    const raw = await readFile(`${dir}/package.json`);
    const pkg = parseJson<PackageJson>(raw);
    if (pkg && (pkg.scripts?.dev || pkg.scripts?.start)) {
      return buildTurboChildAppLaunchProfile(dir, label, port, signature, pkg);
    }
  }
  return null;
}

function buildDefaultLaunchProfiles(
  pkg: PackageJson,
  port: number | null,
  signature: FileSignature,
): SuggestedLaunchProfile[] {
  const scripts = pkg.scripts ?? {};
  const profiles: SuggestedLaunchProfile[] = [];
  const baseDir = ".";
  const pm = packageManagerFromLockfile(signature);

  if (scripts.dev) {
    const cmd = scripts.dev.split(/\s+/)[0];
    const isPackageManager =
      cmd === "npx" ||
      cmd === "pnpm" ||
      cmd === "yarn" ||
      cmd === "npm" ||
      cmd === "bun";
    const command = isPackageManager
      ? cmd === "bun" || signature.hasBunLock
        ? "bun"
        : scripts.dev.includes("pnpm")
          ? "pnpm"
          : scripts.dev.includes("yarn")
            ? "yarn"
            : "npm"
      : pm;
    const args =
      isPackageManager || cmd === "vite" || cmd === "next"
        ? ["run", "dev"]
        : ["run", "dev"];
    const url = port ? `http://localhost:${port}` : null;
    profiles.push({
      name: "dev",
      kind: "command",
      command,
      args,
      exePath: null,
      workingDirectory: baseDir,
      env: {},
      expectedPorts: port ? [port] : [],
      expectedUrls: url ? [url] : [],
      isDefault: true,
    });
  }
  if (scripts.start && !scripts.dev) {
    const portStart = port ?? 3000;
    profiles.push({
      name: "start",
      kind: "command",
      command: pm,
      args: ["run", "start"],
      exePath: null,
      workingDirectory: baseDir,
      env: {},
      expectedPorts: [portStart],
      expectedUrls: [`http://localhost:${portStart}`],
      isDefault: true,
    });
  }

  // Fallback only when we have no profile yet: use the first runnable script that exists (dev, start, serve, develop).
  if (profiles.length === 0) {
    const runnable = (["dev", "start", "serve", "develop"] as const).find(
      (s) => scripts[s],
    );
    if (runnable && (scripts.build || pkg.dependencies)) {
      const portFallback = port ?? 3000;
      profiles.push({
        name: runnable,
        kind: "command",
        command: pm,
        args: ["run", runnable],
        exePath: null,
        workingDirectory: baseDir,
        env: {},
        expectedPorts: [portFallback],
        expectedUrls: [`http://localhost:${portFallback}`],
        isDefault: true,
      });
    }
  }

  // Packages without a dev server often document `npm test` / `npm run lint` in the README.
  if (profiles.length === 0) {
    if (scripts.test) {
      profiles.push({
        name: "test",
        kind: "command",
        command: pm,
        args: ["run", "test"],
        exePath: null,
        workingDirectory: baseDir,
        env: {},
        expectedPorts: [],
        expectedUrls: [],
        isDefault: true,
      });
    } else if (scripts.lint) {
      profiles.push({
        name: "lint",
        kind: "command",
        command: pm,
        args: ["run", "lint"],
        exePath: null,
        workingDirectory: baseDir,
        env: {},
        expectedPorts: [],
        expectedUrls: [],
        isDefault: true,
      });
    }
  }
  return profiles;
}

function lockfileOnlyLaunchProfile(
  signature: FileSignature,
): SuggestedLaunchProfile[] {
  const pm = signature.hasPnpmLock
    ? "pnpm"
    : signature.hasYarnLock
      ? "yarn"
      : "npm";
  const portFallback = 5173;
  return [
    {
      name: "dev",
      kind: "command",
      command: pm,
      args: ["run", "dev"],
      exePath: null,
      workingDirectory: ".",
      env: {},
      expectedPorts: [portFallback],
      expectedUrls: [`http://localhost:${portFallback}`],
      isDefault: true,
    },
  ];
}

export const nodeDetector: Detector = async ({
  folderPath,
  signature,
  readFile,
}) => {
  // Laravel ships a package.json for its assets, but the app itself is PHP.
  if (signature.hasArtisan) return null;
  if (!signature.hasPackageJson) {
    const lockOnly =
      signature.hasPnpmLock ||
      signature.hasYarnLock ||
      signature.hasPackageLock;
    if (!lockOnly) return null;
    return {
      type: "node_web_app",
      framework: "Node",
      language: "JavaScript",
      confidence: 0.55,
      suggestedLaunchProfiles: lockfileOnlyLaunchProfile(signature),
      metadata: {},
    };
  }

  const raw = await readFile("package.json");
  const pkg = parseJson<PackageJson>(raw);
  if (!pkg) return null;

  const inferred = inferFramework(pkg);
  const { type } = inferred;
  let { framework } = inferred;
  const { hasNx, hasTurbo, hasLerna } = inferred.flags;

  // Prefer explicit modern workspace frameworks when present.
  if (hasNx) framework = "Nx";
  else if (hasTurbo) framework = "Turborepo";
  else if (hasLerna) framework = "Lerna";

  const scripts = pkg.scripts ?? {};
  const portFallback = defaultPortForFramework(framework);
  const port = inferPort(scripts) ?? portFallback;

  let suggestedLaunchProfiles: SuggestedLaunchProfile[] = [];

  // Nx monorepo: prefer npx nx serve <project> when workspace config is present.
  if (hasNx) {
    const nxProfile = await buildNxLaunchProfile(
      folderPath,
      pkg,
      port,
      signature,
      readFile,
    );
    if (nxProfile) {
      suggestedLaunchProfiles.push(nxProfile);
    }
  }

  // Turborepo: prefer `apps/web` dev when present (common for Next apps in monorepos).
  if (suggestedLaunchProfiles.length === 0 && hasTurbo) {
    const childProfile = await tryFirstTurboRunnablePackage(
      readFile,
      port,
      signature,
    );
    if (childProfile) {
      suggestedLaunchProfiles.push(childProfile);
      const turboAll = buildTurboLaunchProfile(port);
      turboAll.isDefault = false;
      turboAll.name = "Turbo (all packages)";
      suggestedLaunchProfiles.push(turboAll);
    } else {
      suggestedLaunchProfiles.push(buildTurboLaunchProfile(port));
    }
  }

  // Default Node heuristics as a final fallback.
  if (suggestedLaunchProfiles.length === 0) {
    suggestedLaunchProfiles = buildDefaultLaunchProfiles(pkg, port, signature);
  }

  return {
    type,
    framework,
    language: "JavaScript",
    confidence: 0.9,
    suggestedLaunchProfiles,
    metadata: {},
  };
};
