import type { ReadmeInstructions } from "@devlauncher/shared";
import { hasDevServerSignal, isReadmeRunCommand } from "@devlauncher/shared";
import type { LaunchProfileInsert } from "./inventory-service.js";

export function parseReadmeShellCommand(raw: string): {
  command: string;
  args: string[];
  workingDirectory: string;
  env: Record<string, string>;
} | null {
  let s = raw.trim();
  if (!s || !isReadmeRunCommand(s)) return null;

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
    s = cdAnd[2]!.trim();
    if (!isReadmeRunCommand(s)) return null;
  }

  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;

  const command = parts[0]!;
  const args = parts.slice(1);
  if (command.toLowerCase() === "cd" && args.length === 0) return null;

  return { command, args, workingDirectory, env };
}

function insertCommandKey(p: LaunchProfileInsert): string {
  return `${(p.command ?? "").toLowerCase()}\0${(p.args ?? []).join("\0").toLowerCase()}\0${(p.workingDirectory ?? ".").toLowerCase()}\0${JSON.stringify(p.env ?? {})}`;
}

function insertCommandKeyCore(
  p: Pick<
    LaunchProfileInsert,
    "command" | "args" | "workingDirectory" | "env"
  >,
): string {
  return `${(p.command ?? "").toLowerCase()}\0${(p.args ?? []).join("\0").toLowerCase()}\0${(p.workingDirectory ?? ".").toLowerCase()}\0${JSON.stringify(p.env ?? {})}`;
}

function fullCommandLower(p: LaunchProfileInsert): string {
  return `${p.command ?? ""} ${(p.args ?? []).join(" ")}`.trim().toLowerCase();
}

function insertFullCommandLine(p: LaunchProfileInsert): string {
  return `${p.command ?? ""} ${(p.args ?? []).join(" ")}`.trim();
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
    const withSignal = extras.find((ex) =>
      hasDevServerSignal(insertFullCommandLine(ex)),
    );
    if (withSignal) {
      const rest = extras
        .filter((x) => x !== withSignal)
        .map((p) => ({ ...p, isDefault: false }));
      return [
        ...clearDefaults,
        { ...withSignal, isDefault: true },
        ...rest,
      ];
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
