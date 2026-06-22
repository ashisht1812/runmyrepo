import fs from "node:fs";
import path from "node:path";

export type ProjectClassificationType =
  | "app"
  | "library"
  | "monorepo"
  | "static"
  | "unknown";

export interface ProjectClassification {
  type: ProjectClassificationType;
  confidence: number; // 0-1
  reason: string;
  suggestion?: string;
  exampleDirs?: string[];
  monorepoStructure?: boolean;
}

type PackageJsonLike = Record<string, unknown> & {
  bin?: unknown;
  exports?: unknown;
  files?: unknown;
  main?: unknown;
  module?: unknown;
  name?: unknown;
  private?: unknown;
  publishConfig?: unknown;
  scripts?: unknown;
  version?: unknown;
  workspaces?: unknown;
};

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function readPackageJson(p: string): PackageJsonLike | null {
  return asObject(safeReadJson(p)) as PackageJsonLike | null;
}

function fileExists(p: string): boolean {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function safeReadJson(p: string): unknown | null {
  try {
    const raw = fs.readFileSync(p, "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const VITE_CONFIG_NAMES = [
  "vite.config.ts",
  "vite.config.mjs",
  "vite.config.js",
  "vite.config.cjs",
] as const;

/** Vite apps often ship a root index.html; do not classify those as static-only. */
function hasViteProjectRootSignals(projectPath: string): boolean {
  for (const name of VITE_CONFIG_NAMES) {
    if (fileExists(path.join(projectPath, name))) return true;
  }
  const pkg = safeReadJson(path.join(projectPath, "package.json")) as Record<
    string,
    unknown
  > | null;
  if (!pkg || typeof pkg !== "object") return false;
  const depLike = (k: string) =>
    (pkg as Record<string, unknown>)[k] as Record<string, unknown> | undefined;
  const deps = {
    ...depLike("dependencies"),
    ...depLike("devDependencies"),
  };
  if (
    "vite" in deps ||
    "@vitejs/plugin-vue" in deps ||
    "@vitejs/plugin-react" in deps ||
    "@vitejs/plugin-react-swc" in deps
  ) {
    return true;
  }
  const scripts = depLike("scripts");
  if (!scripts || typeof scripts !== "object") return false;
  const combined = ["dev", "start", "serve", "build"]
    .map((key) => String((scripts as Record<string, unknown>)[key] ?? ""))
    .join(" ");
  return /\bvite\b/i.test(combined);
}

function readUtf8(p: string): string | null {
  try {
    return fs.readFileSync(p, "utf-8");
  } catch {
    return null;
  }
}

function npmPackageShortName(pkg: unknown): string | null {
  if (!pkg || typeof pkg !== "object") return null;
  const n = (pkg as { name?: unknown }).name;
  if (typeof n !== "string") return null;
  return n
    .replace(/^@[^/]+\//, "")
    .toLowerCase()
    .trim();
}

const NPM_FRAMEWORK_SOURCE_NAMES = new Set([
  "express",
  "fastify",
  "hono",
  "koa",
]);

/** PEP 621 / flit-style name in pyproject.toml */
function inferPythonDistributionName(projectPath: string): string | null {
  const pp = readUtf8(path.join(projectPath, "pyproject.toml"));
  if (!pp) return null;
  const projectBlock = /\[project\][\s\S]*?(?=\n\[|\Z)/i.exec(pp);
  const block = projectBlock ? projectBlock[0] : pp;
  const m = block.match(/^\s*name\s*=\s*["']([^"']+)["']/im);
  return m ? m[1]!.trim().toLowerCase() : null;
}

/** True if requirements.txt / Pipfile lists `pkg` as a dependency (not a comment). */
function requirementsListHasPackage(
  content: string | null,
  pkg: string,
): boolean {
  if (!content) return false;
  const n = pkg.toLowerCase();
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const stripped = line.trim();
    if (!stripped || stripped.startsWith("#")) continue;
    if (/^-\s*r\b/i.test(stripped) || /^--/.test(stripped)) continue;
    const head = stripped
      .split(/[\s<[>=!~;]/)[0]
      ?.trim()
      .toLowerCase();
    if (!head) continue;
    if (head.replace(/_/g, "-") === n.replace(/_/g, "-")) return true;
  }
  return false;
}

const PYTHON_WEB_RUN_PACKAGES = [
  "fastapi",
  "flask",
  "uvicorn",
  "gunicorn",
  "hypercorn",
  "granian",
  "streamlit",
  "gradio",
  "django",
  "starlette",
  "litestar",
  "quart",
  "sanic",
] as const;

/** Flask/FastAPI/etc. in manifests → runnable app even without main.py at repo root. */
function pythonDepsSuggestRunnableApp(projectPath: string): boolean {
  const req = readUtf8(path.join(projectPath, "requirements.txt"));
  const pip = readUtf8(path.join(projectPath, "Pipfile"));
  const pp = readUtf8(path.join(projectPath, "pyproject.toml"));
  for (const pkg of PYTHON_WEB_RUN_PACKAGES) {
    if (
      requirementsListHasPackage(req, pkg) ||
      requirementsListHasPackage(pip, pkg)
    ) {
      return true;
    }
    if (pp && new RegExp(`\\b${pkg}\\b`, "i").test(pp)) return true;
  }
  return false;
}

function hasPythonAppEntryFile(projectPath: string): boolean {
  const rootNames = [
    "autoapp.py",
    "app.py",
    "demo_app.py",
    "flasky.py",
    "main.py",
    "hello.py",
    "wsgi.py",
    "asgi.py",
    "__main__.py",
    "run.py",
    "server.py",
  ];
  if (rootNames.some((f) => fileExists(path.join(projectPath, f)))) return true;
  try {
    const entries = fs.readdirSync(projectPath);
    if (
      entries.some(
        (e) => /^main_.+\.py$/i.test(e) || /^run_.+\.py$/i.test(e),
      )
    ) {
      return true;
    }
  } catch {
    /* ignore */
  }
  const nested = [
    "src/main.py",
    "src/app.py",
    "app/main.py",
    "backend/main.py",
    "api/main.py",
  ];
  return nested.some((rel) =>
    fileExists(path.join(projectPath, ...rel.split("/"))),
  );
}

function countPackageJsonUnder(dir: string, maxDepth1Only = true): number {
  if (!fileExists(dir)) return 0;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    let count = 0;
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const sub = path.join(dir, e.name);
      const candidate = path.join(sub, "package.json");
      if (fileExists(candidate)) count++;
      if (!maxDepth1Only) count += countPackageJsonUnder(sub, false);
    }
    return count;
  } catch {
    return 0;
  }
}

function countRootChildPackageJson(projectPath: string): number {
  try {
    const entries = fs.readdirSync(projectPath, { withFileTypes: true });
    let count = 0;
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (e.name === "node_modules" || e.name === ".git") continue;
      const candidate = path.join(projectPath, e.name, "package.json");
      if (fileExists(candidate)) count++;
    }
    return count;
  } catch {
    return 0;
  }
}

function getExamplesCandidateDirs(projectPath: string): string[] {
  const dirs = ["examples", "example", "sample", "samples"];
  return dirs
    .map((d) => path.join(projectPath, d))
    .filter((p) => fileExists(p));
}

function normalizeSourceRepoName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isKnownFrameworkSourceName(name: string | null): boolean {
  if (!name) return false;
  return NPM_FRAMEWORK_SOURCE_NAMES.has(normalizeSourceRepoName(name));
}

function hasAnyDirectory(projectPath: string, names: string[]): boolean {
  return names.some((name) => fileExists(path.join(projectPath, name)));
}

function hasAnyFile(projectPath: string, names: string[]): boolean {
  return names.some((name) => fileExists(path.join(projectPath, name)));
}

function rootHasAppEntrypoint(projectPath: string): boolean {
  if (
    hasAnyFile(projectPath, [
      "next.config.js",
      "next.config.mjs",
      "next.config.ts",
      "astro.config.js",
      "astro.config.mjs",
      "astro.config.ts",
      "nuxt.config.js",
      "nuxt.config.ts",
      "remix.config.js",
      "remix.config.mjs",
      "remix.config.ts",
      "svelte.config.js",
      "svelte.config.cjs",
      "svelte.config.ts",
      "vite.config.js",
      "vite.config.mjs",
      "vite.config.ts",
      "server.js",
      "server.ts",
      "main.go",
      "manage.py",
      "app.py",
      "main.py",
      "Dockerfile",
    ])
  ) {
    return true;
  }
  return (
    fileExists(path.join(projectPath, "app")) ||
    fileExists(path.join(projectPath, "pages")) ||
    fileExists(path.join(projectPath, "src", "app")) ||
    fileExists(path.join(projectPath, "src", "pages")) ||
    fileExists(path.join(projectPath, "src", "routes"))
  );
}

function rootStartScriptLooksOrchestrated(
  scripts: Record<string, unknown>,
): boolean {
  const combined = ["start", "dev", "serve", "develop"]
    .map((key) => String(scripts[key] ?? ""))
    .filter(Boolean)
    .join(" && ");
  if (!combined) return false;
  return (
    /\b(?:turbo|lerna|nx|workspace|workspaces)\b/i.test(combined) ||
    /\bpnpm\s+(?:-r|--recursive|--filter)\b/i.test(combined) ||
    /\byarn\s+workspace\b/i.test(combined) ||
    /\bnpm\s+run\s+\S+\s+--workspace\b/i.test(combined)
  );
}

function rootStartScriptLooksDocsOrExamples(
  scripts: Record<string, unknown>,
): boolean {
  const combined = ["start", "dev", "serve", "develop"]
    .map((key) => String(scripts[key] ?? ""))
    .filter(Boolean)
    .join(" && ");
  if (!combined) return false;
  return /\b(?:docs?|website|playground|demo|example|benchmark|storybook)\b/i.test(
    combined,
  );
}

function looksLikeFrameworkSourceRepo(
  projectPath: string,
  packageShortName: string | null,
  scripts: Record<string, unknown>,
): boolean {
  if (isKnownFrameworkSourceName(packageShortName)) return true;
  if (
    hasAnyDirectory(projectPath, [
      "benchmarks",
      "fixtures",
      "playgrounds",
      "playground",
      "examples",
      "example",
      "docs",
      "website",
    ]) &&
    (rootStartScriptLooksOrchestrated(scripts) ||
      rootStartScriptLooksDocsOrExamples(scripts))
  ) {
    return true;
  }
  return false;
}

function rootMonorepoLooksRunnableApp(
  projectPath: string,
  packageShortName: string | null,
  scripts: Record<string, unknown>,
): boolean {
  if (rootStartScriptLooksOrchestrated(scripts)) return false;
  if (rootStartScriptLooksDocsOrExamples(scripts)) return false;
  if (looksLikeFrameworkSourceRepo(projectPath, packageShortName, scripts)) {
    return false;
  }
  return rootHasAppEntrypoint(projectPath);
}

/** True when package.json has scripts for local development/verification (e.g. npm test). */
function hasNpmWorkflowScript(scripts: Record<string, unknown>): boolean {
  const keys = Object.keys(scripts);
  const primary = [
    "test",
    "pretest",
    "lint",
    "typecheck",
    "check",
    "ci",
    "coverage",
  ];
  if (primary.some((k) => typeof scripts[k] === "string")) return true;
  return keys.some(
    (k) =>
      k.startsWith("test:") ||
      k.startsWith("lint:") ||
      k.startsWith("typecheck:"),
  );
}

export function classifyProject(projectPath: string): ProjectClassification {
  const pkgPath = path.join(projectPath, "package.json");
  const pyProjectPath = path.join(projectPath, "pyproject.toml");
  const requirementsPath = path.join(projectPath, "requirements.txt");
  const setupPyPath = path.join(projectPath, "setup.py");
  const cargoPath = path.join(projectPath, "Cargo.toml");
  const goModPath = path.join(projectPath, "go.mod");

  const dockerfilePath = path.join(projectPath, "Dockerfile");
  const dockerComposePath = path.join(projectPath, "docker-compose.yml");
  const dockerComposeYamlPath = path.join(projectPath, "docker-compose.yaml");
  const composeAlt1 = fileExists(path.join(projectPath, "compose.yml"));
  const composeAlt2 = fileExists(path.join(projectPath, "compose.yaml"));

  // Monorepo signals: packages/ or apps/ with multiple package.json files,
  // or workspace tools in root (turbo.json, workspaces).
  const packagesCount = countPackageJsonUnder(
    path.join(projectPath, "packages"),
  );
  const appsCount = countPackageJsonUnder(path.join(projectPath, "apps"));
  const rootChildPackagesCount = countRootChildPackageJson(projectPath);
  const turboJson = fileExists(path.join(projectPath, "turbo.json"));
  const pnpmWorkspace = fileExists(
    path.join(projectPath, "pnpm-workspace.yaml"),
  );
  const lernaJson = fileExists(path.join(projectPath, "lerna.json"));
  const rootPkg = fileExists(pkgPath) ? readPackageJson(pkgPath) : null;
  const npmShort = npmPackageShortName(rootPkg);
  const hasWorkspaces =
    rootPkg != null &&
    (Array.isArray(rootPkg.workspaces) || typeof rootPkg.workspaces === "object");

  const hasDockerConfig =
    fileExists(dockerfilePath) ||
    fileExists(dockerComposePath) ||
    fileExists(dockerComposeYamlPath) ||
    composeAlt1 ||
    composeAlt2;

  // Static detection: root index.html / public entry points.
  const indexHtml = path.join(projectPath, "index.html");
  const publicIndex = fileExists(
    path.join(projectPath, "public", "index.html"),
  );
  const hasStaticEntrypoint = fileExists(indexHtml) || publicIndex;
  if (hasStaticEntrypoint && !hasViteProjectRootSignals(projectPath)) {
    return {
      type: "static",
      confidence: 0.8,
      reason: "Static HTML entry point found",
    };
  }

  const pkgJson = rootPkg;
  const scripts: Record<string, unknown> =
    pkgJson &&
    typeof pkgJson === "object" &&
    pkgJson.scripts &&
    typeof pkgJson.scripts === "object"
      ? (pkgJson.scripts as Record<string, unknown>)
      : {};
  const hasPkgScripts = Object.keys(scripts).length > 0;

  const hasStartScript = ["start", "dev", "serve", "develop"].some(
    (k) => typeof scripts[k] === "string",
  );
  const hasBuildLikeScript = ["build", "compile"].some(
    (k) => typeof scripts[k] === "string",
  );
  const hasMonorepoSignals =
    packagesCount + appsCount >= 2 ||
    rootChildPackagesCount >= 2 ||
    turboJson ||
    hasWorkspaces ||
    pnpmWorkspace ||
    lernaJson;

  if (hasMonorepoSignals) {
    if (
      looksLikeFrameworkSourceRepo(projectPath, npmShort, scripts) &&
      !rootMonorepoLooksRunnableApp(projectPath, npmShort, scripts)
    ) {
      return {
        type: "monorepo",
        confidence: 0.82,
        reason: npmShort
          ? `Workspace root package "${npmShort}" looks like framework/package source rather than a single runnable app`
          : "Workspace root looks like framework/package source rather than a single runnable app",
        suggestion:
          "This repo looks like framework source code. Try examples/ or a specific package/app inside the workspace.",
        exampleDirs: getExamplesCandidateDirs(projectPath),
        monorepoStructure: true,
      };
    }
    if (
      hasStartScript &&
      rootMonorepoLooksRunnableApp(projectPath, npmShort, scripts)
    ) {
      return {
        type: "app",
        confidence: 0.72,
        reason:
          "Workspace root has app entrypoints plus a runnable start/dev script",
        suggestion:
          "This repo also has monorepo structure; if the root launch is not what you want, open a specific package folder.",
        monorepoStructure: true,
      };
    }
    return {
      type: "monorepo",
      confidence: 0.85,
      reason: turboJson
        ? "turbo.json detected (monorepo)"
        : pnpmWorkspace
          ? "pnpm-workspace.yaml detected (monorepo)"
          : lernaJson
            ? "lerna.json detected (monorepo)"
            : hasWorkspaces
              ? "package.json workspaces detected (monorepo)"
              : "Multiple package.json files in packages/ or apps/",
      suggestion:
        "This repo looks like a workspace. Pick which package/app you want to run.",
      monorepoStructure: true,
    };
  }
  const hasExportsOrMainEarly =
    pkgJson &&
    typeof pkgJson === "object" &&
    (typeof (pkgJson as { main?: unknown }).main === "string" ||
      typeof (pkgJson as { exports?: unknown }).exports !== "undefined" ||
      typeof (pkgJson as { module?: unknown }).module === "string");

  if (
    pkgJson &&
    typeof pkgJson === "object" &&
    hasExportsOrMainEarly &&
    !hasStartScript
  ) {
    const isPrivate = (pkgJson as { private?: unknown }).private === true;
    if (!isPrivate) {
      return {
        type: "library",
        confidence: 0.75,
        reason:
          "Published npm package (main/exports/module) with no dev/start/serve script",
        suggestion:
          "This is a library package. Use examples/ or a consuming app to run it.",
        exampleDirs: getExamplesCandidateDirs(projectPath),
      };
    }
  }

  if (
    pkgJson &&
    typeof pkgJson === "object" &&
    hasStartScript &&
    hasExportsOrMainEarly
  ) {
    const devScript = String(
      scripts.dev ?? scripts.start ?? scripts.serve ?? scripts.develop ?? "",
    );
    if (
      /\b(?:docs|storybook|test|example|playground|demo|vitest|jest|mocha|tap|cypress|playwright)\b/i.test(
        devScript,
      )
    ) {
      return {
        type: "library",
        confidence: 0.7,
        reason:
          "Package has dev/start script oriented to docs, tests, or examples—not a primary app server",
        exampleDirs: getExamplesCandidateDirs(projectPath),
      };
    }
  }

  if (
    pkgJson &&
    typeof pkgJson === "object" &&
    hasStartScript &&
    hasExportsOrMainEarly &&
    looksLikeFrameworkSourceRepo(projectPath, npmShort, scripts)
  ) {
    return {
      type: "library",
      confidence: 0.78,
      reason: npmShort
        ? `npm package "${npmShort}" is a known framework/source repo (start/dev is for tooling or examples)`
        : "Package looks like framework/source repo (start/dev is for tooling or examples)",
      exampleDirs: getExamplesCandidateDirs(projectPath),
    };
  }

  // CLI packages can run even without a "start" script.
  const hasBin = !!(
    pkgJson &&
    typeof pkgJson === "object" &&
    (pkgJson.bin != null ||
      typeof pkgJson.bin === "string" ||
      typeof pkgJson.bin === "object")
  );

  // json-server repo itself is the package source; without a start/dev script it should be treated as a library.
  if (
    pkgJson &&
    typeof pkgJson === "object" &&
    typeof pkgJson.name === "string" &&
    pkgJson.name.toLowerCase().includes("json-server") &&
    !hasStartScript
  ) {
    return {
      type: "library",
      confidence: 0.9,
      reason:
        "Package source repo (json-server) with no runnable start/dev script",
      suggestion:
        "This is the json-server package source. To run json-server, install it in another project (or run an example).",
      exampleDirs: getExamplesCandidateDirs(projectPath),
    };
  }

  // Strong library signal: publishable package metadata with no dev server intent.
  if (pkgJson && typeof pkgJson === "object") {
    const isPrivate = pkgJson.private === true;
    const hasVersion = typeof pkgJson.version === "string";
    const hasName = typeof pkgJson.name === "string";
    const hasFilesField = Array.isArray(pkgJson.files);
    const hasPublishConfig = typeof pkgJson.publishConfig === "object";
    const hasExportsOrMain =
      typeof pkgJson.main === "string" ||
      typeof pkgJson.exports !== "undefined" ||
      typeof pkgJson.module === "string";

    if (
      !isPrivate &&
      hasName &&
      hasVersion &&
      !hasStartScript &&
      !hasBin &&
      !hasNpmWorkflowScript(scripts) &&
      (hasFilesField || hasPublishConfig || hasExportsOrMain)
    ) {
      return {
        type: "library",
        confidence: 0.9,
        reason: "Publishable package (name/version) with no start/dev script",
        suggestion:
          "RunMyRepo does not auto-run this project layout yet. Open the folder and follow the README build/run steps manually (or try an examples folder).",
        exampleDirs: getExamplesCandidateDirs(projectPath),
      };
    }
  }
  if (hasPkgScripts && hasStartScript) {
    return {
      type: "app",
      confidence: 0.8,
      reason: "package.json defines a start/dev/serve script",
    };
  }
  if (hasBin) {
    return {
      type: "app",
      confidence: 0.75,
      reason: "package.json defines a CLI entry (bin)",
    };
  }

  // Python app entry points (very lightweight heuristics).
  if (
    fileExists(pyProjectPath) ||
    fileExists(requirementsPath) ||
    fileExists(setupPyPath)
  ) {
    // Django-style apps often have manage.py
    if (fileExists(path.join(projectPath, "manage.py"))) {
      return {
        type: "app",
        confidence: 0.7,
        reason: "manage.py detected (likely runnable dev server)",
      };
    }

    if (hasPythonAppEntryFile(projectPath)) {
      return {
        type: "app",
        confidence: 0.65,
        reason: "Python entry module detected (root or common src/ layout)",
      };
    }

    const pyDist = inferPythonDistributionName(projectPath);
    if (pyDist) {
      const norm = pyDist.replace(/_/g, "-");
      for (const pkg of PYTHON_WEB_RUN_PACKAGES) {
        if (norm === pkg.replace(/_/g, "-")) {
          return {
            type: "library",
            confidence: 0.82,
            reason: `Python distribution "${pyDist}" matches a framework package name (likely framework source repo)`,
            exampleDirs: getExamplesCandidateDirs(projectPath),
          };
        }
      }
    }

    if (pythonDepsSuggestRunnableApp(projectPath)) {
      return {
        type: "app",
        confidence: 0.78,
        reason:
          "Python web stack in requirements/pyproject (e.g. Flask, FastAPI, uvicorn)",
      };
    }

    return {
      type: "library",
      confidence: 0.8,
      reason: "Python project detected but no obvious app entry point",
      suggestion:
        "RunMyRepo may not auto-run this project type yet. Check `examples/` or use the README commands manually from a terminal.",
      exampleDirs: getExamplesCandidateDirs(projectPath),
    };
  }

  // Go app: only root main.go or cmd/** with package main (not examples/ elsewhere).
  if (fileExists(goModPath)) {
    const goFileHasPackageMain = (file: string): boolean => {
      const raw = readUtf8(file);
      return !!(raw && /package\s+main\b/.test(raw));
    };

    const hasMainUnderDir = (dir: string, maxDepth: number): boolean => {
      if (maxDepth < 0 || !fileExists(dir)) return false;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return false;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (hasMainUnderDir(full, maxDepth - 1)) return true;
          continue;
        }
        if (!e.isFile() || !e.name.endsWith(".go")) continue;
        if (goFileHasPackageMain(full)) return true;
      }
      return false;
    };

    const rootMainGo = path.join(projectPath, "main.go");
    const hasGoMain =
      (fileExists(rootMainGo) && goFileHasPackageMain(rootMainGo)) ||
      hasMainUnderDir(path.join(projectPath, "cmd"), 12);
    if (hasGoMain)
      return {
        type: "app",
        confidence: 0.75,
        reason: "Go binary entry (package main in root main.go or under cmd/)",
      };
    return {
      type: "library",
      confidence: 0.7,
      reason: "Go module without root main.go or cmd/ main package",
      suggestion:
        "RunMyRepo may not auto-run this project type yet. Try `examples/` if present, or follow the README build/run steps manually.",
      exampleDirs: getExamplesCandidateDirs(projectPath),
    };
  }

  // Rust: Cargo.toml but no binary target => library.
  if (fileExists(cargoPath)) {
    const raw = (() => {
      try {
        return fs.readFileSync(cargoPath, "utf-8");
      } catch {
        return "";
      }
    })();
    const hasBinTarget =
      /\[\[bin\]\]/.test(raw) ||
      fileExists(path.join(projectPath, "src", "main.rs")) ||
      fileExists(path.join(projectPath, "src", "bin"));
    if (hasBinTarget)
      return {
        type: "app",
        confidence: 0.7,
        reason: "Rust binary target detected (bin/main.rs)",
      };
    return {
      type: "library",
      confidence: 0.85,
      reason: "Cargo.toml has no [[bin]] (library crate)",
    };
  }

  // General JS/TS: if package exists but no start/dev/serve, assume library.
  if (pkgJson) {
    const hasExportsOrMain =
      typeof pkgJson.main === "string" ||
      typeof pkgJson.exports !== "undefined" ||
      typeof pkgJson.module === "string";
    if (hasExportsOrMain || hasBuildLikeScript) {
      if (hasNpmWorkflowScript(scripts)) {
        return {
          type: "app",
          confidence: 0.72,
          reason:
            "Library-style package with test/verify scripts (npm test, lint, etc.)",
          suggestion:
            "Use Run for the default script (often tests), or pick another from the Scripts tab.",
          exampleDirs: getExamplesCandidateDirs(projectPath),
        };
      }
      const suggestion = getExamplesCandidateDirs(projectPath).length
        ? "RunMyRepo does not auto-run this folder yet. Try `examples/` for runnable projects, or run README commands manually in a terminal."
        : "RunMyRepo does not auto-run this folder yet. Follow the README build/run instructions manually in a terminal.";
      return {
        type: "library",
        confidence: 0.8,
        reason: "No runnable scripts detected in package.json",
        suggestion,
        exampleDirs: getExamplesCandidateDirs(projectPath),
      };
    }
    return {
      type: "unknown",
      confidence: 0.2,
      reason: "Unable to infer runnable entry points",
      suggestion: "Check the README for setup instructions.",
    };
  }

  if (hasDockerConfig) {
    return {
      type: "app",
      confidence: 0.6,
      reason:
        "Docker configuration found with no stronger library/monorepo signals",
      suggestion:
        "This project may run primarily through Docker. Review setup steps before launching.",
    };
  }

  return {
    type: "unknown",
    confidence: 0.1,
    reason: "No package manifests detected",
    suggestion: "Check the README for setup instructions.",
  };
}
