/**
 * README cross-check for Node projects: disambiguate `node_web_app` (deps like React)
 * from library-style repos whose README documents `npm test` only.
 * See docs/DETECTORS.md (Node — README cross-check).
 */

export const README_NODE_LIBRARY_CROSSCHECK_NOTE =
  "This looks like a library or utility package. The README documents npm test as the primary command. No dev server detected.";

export type ReadmeNodeLibraryCrosscheck = {
  note: string;
  /** Suggested cap for detector confidence when cross-check matches */
  suggestedConfidenceCap: number;
};

function hasNoDevServerScripts(scripts: Record<string, unknown>): boolean {
  return !["start", "dev", "serve", "develop"].some(
    (k) => typeof scripts[k] === "string",
  );
}

function hasTestScript(scripts: Record<string, unknown>): boolean {
  return typeof scripts.test === "string";
}

/** True when README documents running a dev server or visiting localhost */
function readmeSuggestsDevServerOrLocalhost(readme: string): boolean {
  if (/\blocalhost\b/i.test(readme) || /\b127\.0\.0\.1\b/.test(readme)) {
    return true;
  }
  if (
    /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:dev|start|serve)\b/i.test(readme) ||
    /\b(?:npm|pnpm|yarn)\s+run\s+(?:dev|start|serve)\b/i.test(readme) ||
    /\bnext\s+dev\b/i.test(readme) ||
    /\b(?:nuxt|vite|astro|remix)\s+(?:dev|preview)\b/i.test(readme)
  ) {
    return true;
  }
  return false;
}

function readmeDocumentsTestCommand(readme: string): boolean {
  return /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?test\b/i.test(readme);
}

/**
 * When package.json has `test` but no `start`/`dev`/`serve`/`develop`, and the README
 * documents `npm test` (or pnpm/yarn) but does not document a dev server or localhost,
 * treat as a library-style README (e.g. deepmerge) — downgrade confidence and surface a note.
 */
export function analyzeReadmeNodeLibraryCrosscheck(
  readmeContent: string | null | undefined,
  scripts: Record<string, unknown> | undefined,
): ReadmeNodeLibraryCrosscheck | null {
  const s = scripts ?? {};
  if (!hasTestScript(s) || !hasNoDevServerScripts(s)) return null;
  const readme = readmeContent?.trim();
  if (!readme) return null;
  if (readmeSuggestsDevServerOrLocalhost(readme)) return null;
  if (!readmeDocumentsTestCommand(readme)) return null;
  return {
    note: README_NODE_LIBRARY_CROSSCHECK_NOTE,
    suggestedConfidenceCap: 0.52,
  };
}
