import type { ReadmeInstructions } from "@devlauncher/shared";
import { hasDevServerSignal, isReadmeRunCommand } from "@devlauncher/shared";
import type { LaunchProfileInsert } from "./inventory-service.js";

const NON_SHELL_README_TOKENS = new Set([
  "from",
  "import",
  "def",
  "class",
  "return",
  "const",
  "let",
  "var",
  "function",
  "public",
  "private",
  "protected",
]);

function hasShellControlSyntax(line: string): boolean {
  return /[;|<>`]/.test(line) || /(?:^|\s)(?:&&|\|\||&)(?:\s|$)/.test(line) || /\$\(/.test(line);
}

function isSafeRelativeWorkingDirectory(dir: string): boolean {
  const normalized = dir.replace(/\\/g, "/").trim();
  if (!normalized || normalized === ".") return true;
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return false;
  return !normalized.split("/").some((part) => part === "..");
}

export function parseReadmeShellCommand(raw: string): {
  command: string;
  args: string[];
  workingDirectory: string;
  env: Record<string, string>;
} | null {
  let s = raw.trim();
  if (!s || !isReadmeRunCommand(s)) return null;
  // Multiline README snippets are frequently source code blocks, not shell commands.
  if (/[\r\n]/.test(s)) return null;

  const env: Record<string, string> = {};
  const envPair = /^([A-Za-z_][A-Za-z0-9_]*)=(\S+)\s+/;
  for (;;) {
    const m = s.match(envPair);
    if (!m) break;
    env[m[1]!] = m[2]!;
    s = s.slice(m[0].length);
  }

  let workingDirectory = ".";
  const cdAnd = /^cd\s+([^\s&]+?)\s*&&\s*(.+)$/i.exec(s);
  if (cdAnd) {
    workingDirectory = cdAnd[1]!.replace(/^["']|["']$/g, "");
    if (!isSafeRelativeWorkingDirectory(workingDirectory)) return null;
    s = cdAnd[2]!.trim();
    if (!isReadmeRunCommand(s)) return null;
  }
  if (hasShellControlSyntax(s)) return null;

  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;

  const command = parts[0]!;
  const args = parts.slice(1);
  if (command.toLowerCase() === "cd" && args.length === 0) return null;
  if (NON_SHELL_README_TOKENS.has(command.toLowerCase())) return null;

  return { command, args, workingDirectory, env };
}

function insertCommandKey(p: LaunchProfileInsert): string {
  return `${(p.command ?? "").toLowerCase()}\0${(p.args ?? []).join("\0").toLowerCase()}\0${(p.workingDirectory ?? ".").toLowerCase()}\0${JSON.stringify(p.env ?? {})}`;
}

function insertCommandKeyCore(
  p: Pick<LaunchProfileInsert, "command" | "args" | "workingDirectory" | "env">,
): string {
  return `${(p.command ?? "").toLowerCase()}\0${(p.args ?? []).join("\0").toLowerCase()}\0${(p.workingDirectory ?? ".").toLowerCase()}\0${JSON.stringify(p.env ?? {})}`;
}

function fullCommandLower(p: LaunchProfileInsert): string {
  return `${p.command ?? ""} ${(p.args ?? []).join(" ")}`.trim().toLowerCase();
}

function insertFullCommandLine(p: LaunchProfileInsert): string {
  return `${p.command ?? ""} ${(p.args ?? []).join(" ")}`.trim();
}

/** Prefer README lines that run a local dev server over Docker Compose or production `start`. */
function scoreReadmeLaunchInsert(p: LaunchProfileInsert): number {
  const line = insertFullCommandLine(p).toLowerCase();
  let s = 0;
  if (/\bdocker(?:\s+compose|\s+run)\b/.test(line)) s -= 120;
  if (/\bcompose\s+up\b/.test(line)) s -= 100;
  // Production server that does not run on Windows; the detected dev command is better.
  if (/\bgunicorn\b/.test(line)) s -= 100;
  if (/\b(?:npm|pnpm|yarn|bun)\s+run\s+dev\b/.test(line)) s += 85;
  if (/\b(?:npm|pnpm|yarn)\s+run\s+start\b/.test(line)) s += 12;
  if (/\bmvnw|spring-boot:run|gradlew.*bootrun\b/.test(line)) s += 75;
  if (
    /\bnext\s+dev|vite|astro\s+dev|nuxt\s+dev|remix\s+dev|pnpm\s+dev|yarn\s+dev\b/.test(
      line,
    )
  ) {
    s += 70;
  }
  if (/\bdev\b/.test(line)) s += 22;
  return s;
}

function pickBestReadmeWithDevSignal(
  extras: LaunchProfileInsert[],
): LaunchProfileInsert | undefined {
  const candidates = extras.filter((ex) =>
    hasDevServerSignal(insertFullCommandLine(ex)) &&
    scoreReadmeLaunchInsert(ex) > 0,
  );
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];
  return [...candidates].sort(
    (a, b) => scoreReadmeLaunchInsert(b) - scoreReadmeLaunchInsert(a),
  )[0];
}

function commandsEssentiallySame(a: string, b: string): boolean {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (!na || !nb) return false;
  if (na === nb) return true;
  return na.includes(nb) || nb.includes(na);
}

function buildReadmeInserts(
  projectId: string,
  existing: LaunchProfileInsert[],
  readme: ReadmeInstructions,
): LaunchProfileInsert[] {
  const candidates = [
    readme.runCommand,
    ...(readme.runSectionCommands ?? []),
  ].filter((c): c is string => Boolean(c && c.trim()));

  const seen = new Set<string>();
  const inserts: LaunchProfileInsert[] = [];
  const existingKeys = new Set(existing.map((p) => insertCommandKey(p)));
  const existingLines = existing.map(fullCommandLower).filter(Boolean);

  const port = readme.readmePort;
  const expectedPorts = port != null ? [port] : [];
  const expectedUrls =
    port != null ? [`http://localhost:${port}`] : ([] as string[]);

  for (const cmdRaw of candidates) {
    const trimmed = cmdRaw.trim();
    const dedupeKey = trimmed.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const parsed = parseReadmeShellCommand(trimmed);
    if (!parsed) continue;
    if (!hasDevServerSignal(trimmed)) continue;

    const insert: LaunchProfileInsert = {
      projectId,
      name:
        trimmed.length > 40
          ? `README: ${trimmed.slice(0, 37)}…`
          : `README: ${trimmed}`,
      kind: "command",
      command: parsed.command,
      args: parsed.args,
      exePath: null,
      workingDirectory: parsed.workingDirectory,
      env: parsed.env,
      expectedPorts,
      expectedUrls,
      isDefault: false,
      source: "readme",
    };

    if (existingKeys.has(insertCommandKey(insert))) continue;

    const line = `${parsed.command} ${parsed.args.join(" ")}`
      .trim()
      .toLowerCase();
    const overlaps = existingLines.some((ex) =>
      commandsEssentiallySame(ex, line),
    );
    if (overlaps) continue;

    inserts.push(insert);
    existingKeys.add(insertCommandKey(insert));
    existingLines.push(fullCommandLower(insert));
  }

  return inserts;
}

/** README-derived launch profiles are merged in; top README command becomes the default profile when parseable. */
/** Detected profiles minus those the user has edited; an edited default stays the only default. */
export function withoutEditedProfiles(
  detected: LaunchProfileInsert[],
  edited: Pick<LaunchProfileInsert, "name" | "isDefault">[],
): LaunchProfileInsert[] {
  const editedNames = new Set(edited.map((p) => p.name));
  const editedDefault = edited.some((p) => p.isDefault);
  return detected
    .filter((p) => !editedNames.has(p.name))
    .map((p) => (editedDefault ? { ...p, isDefault: false } : p));
}

export function mergeReadmeLaunchProfileInserts(
  projectId: string,
  baseProfiles: LaunchProfileInsert[],
  readme: ReadmeInstructions | null,
): LaunchProfileInsert[] {
  if (!readme?.runCommand?.trim()) return baseProfiles;

  const parsedPrimary = parseReadmeShellCommand(readme.runCommand.trim());
  const extras = buildReadmeInserts(projectId, baseProfiles, readme);
  const clearDefaults = baseProfiles.map((p) => ({ ...p, isDefault: false }));

  if (extras.length > 0) {
    const defaultBase = baseProfiles.find((p) => p.isDefault);
    const defaultKey = defaultBase ? insertCommandKey(defaultBase) : null;
    const withSignal = pickBestReadmeWithDevSignal(extras);
    if (withSignal) {
      const rest = extras
        .filter((x) => x !== withSignal)
        .map((p) => ({ ...p, isDefault: false }));
      return [...clearDefaults, { ...withSignal, isDefault: true }, ...rest];
    }
    const restoredDefaults = clearDefaults.map((p) => ({
      ...p,
      isDefault:
        defaultKey !== null ? insertCommandKey(p) === defaultKey : false,
    }));
    if (!restoredDefaults.some((p) => p.isDefault)) {
      const fallback =
        restoredDefaults.find((p) => p.source === "detected") ??
        restoredDefaults[0];
      if (fallback) {
        const fk = insertCommandKey(fallback);
        for (const p of restoredDefaults) {
          p.isDefault = insertCommandKey(p) === fk;
        }
      }
    }
    return [
      ...restoredDefaults,
      ...extras.map((p) => ({ ...p, isDefault: false })),
    ];
  }

  if (!parsedPrimary) return baseProfiles;

  if (!hasDevServerSignal(readme.runCommand.trim())) {
    return baseProfiles;
  }

  const primaryCore = insertCommandKeyCore({
    command: parsedPrimary.command,
    args: parsedPrimary.args,
    workingDirectory: parsedPrimary.workingDirectory,
    env: parsedPrimary.env,
  });
  const primaryLine = `${parsedPrimary.command} ${parsedPrimary.args.join(" ")}`
    .trim()
    .toLowerCase();
  let matched = false;
  const promoted = clearDefaults.map((p) => {
    if (
      insertCommandKeyCore({
        command: p.command ?? "",
        args: p.args ?? [],
        workingDirectory: p.workingDirectory ?? ".",
        env: p.env ?? {},
      }) === primaryCore
    ) {
      matched = true;
      return { ...p, isDefault: true };
    }
    const pl = fullCommandLower(p);
    if (
      pl &&
      (commandsEssentiallySame(pl, primaryLine) ||
        commandsEssentiallySame(primaryLine, pl))
    ) {
      matched = true;
      return { ...p, isDefault: true };
    }
    return p;
  });
  return matched ? promoted : baseProfiles;
}
