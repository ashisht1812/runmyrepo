/** Picks the line that explains why an install failed. */

/**
 * Informational / progress markers that should NOT be surfaced as a failure
 * reason when a PM install exits non-zero. Picking e.g. Yarn Berry's
 * `➤ YN0070: Migrating from Yarn 1…` as the "error" is misleading — it is a
 * migration notice, not a failure. The real error is always on a later line
 * (or in the exit code with no stderr at all).
 *
 * Order matters: tests run top→bottom; the first match drops the line.
 */
const INFO_MARKER_PATTERNS: readonly RegExp[] = [
  // Yarn Berry / yarn 2+ progress + info:
  //   ➤ YN0000: · …
  //   ➤ YN0070: Migrating from Yarn 1; …
  //   ➤ YN0085: + lodash@…
  // The ✖ glyph marks actual errors → never drop lines containing it.
  /^\s*➤\s+YN/i,
  /YN0070:\s+Migrating from Yarn 1/i,
  // pnpm progress / warn / info stream (not fatal):
  //   Progress: resolved 123, reused 45, downloaded 0, added 0
  //   WARN  deprecated inflight@…
  //   .ign Ignored build scripts: …
  /^\s*Progress:\s/i,
  /^\s*(?:WARN|INFO|DEBUG|VERB)\b\s/,
  /^\s*\.ign\s/i,
  // npm noise:
  //   npm WARN deprecated …
  //   npm notice …
  /^\s*npm\s+(?:warn|notice|http|verbose|info)\b/i,
  // Deprecation warnings from any tool, unless the line is itself an error:
  /^(?!.*\berror\b).*(?:\bhas been deprecated\b|DeprecationWarning:|^DEPRECATION:)/i,
  // Bare glyph-only status lines that sometimes land first in stderr.
  /^\s*[·✓⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]+\s*$/,
  // pnpm workspace table output (stderr can surface WARN before a real ERR_* line):
  //   registry-template                        |  WARN  The field …
  /^\S+\s+\|\s+WARN\b/i,
  // pnpm informational scope line, not a failure reason:
  /^Scope:\s+all\s+\d+\s+workspace\s+projects\b/i,
];

function stripAnsi(text: string): string {
  return text.replace(
    /\u001b\[[0-9;]*[A-Za-z]/g,
    "",
  );
}

function isInformationalMarkerLine(line: string): boolean {
  const plain = stripAnsi(line);
  if (/[✖×]/.test(plain)) return false;
  return INFO_MARKER_PATTERNS.some((re) => re.test(plain));
}

/**
 * Returns the first line of `text` that looks like a real error message.
 * Skips blank lines and informational markers. If the output contains *only*
 * informational lines (e.g. yarn's YN0070 migration notice followed by no
 * real error), returns `null` so callers can fall through to a more honest
 * fallback such as `Exit code ${code}` — surfacing an info line as the
 * "error message" misleads users.
 */
function firstMeaningfulLine(text: string): string | null {
  for (const rawLine of text.split("\n")) {
    const trimmed = stripAnsi(rawLine).trim();
    if (!trimmed) continue;
    if (isInformationalMarkerLine(trimmed)) continue;
    return trimmed;
  }
  return null;
}

/**
 * Prefer skipping Yarn/pnpm/npm progress noise. If *everything* in both
 * streams was informational (e.g. Yarn Berry only printed `➤ YN0070:
 * Migrating from Yarn 1…`) we deliberately return `null` so callers fall
 * through to `Exit code N` — surfacing an info line as the "error message"
 * misleads users into thinking `YN0070` itself is the failure.
 */
export function firstMeaningfulInstallLine(stderr: string, stdout: string): string | null {
  return firstMeaningfulLine(stderr) ?? firstMeaningfulLine(stdout) ?? null;
}
