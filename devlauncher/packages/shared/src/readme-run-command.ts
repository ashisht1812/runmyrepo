/**
 * README “run” command filtering, pattern matching, and ranking (README-first launch).
 * Used by setup analysis and tests; keep free of filesystem imports.
 */

/** Strip common shell prompt prefixes from README code lines. */
export function stripShellPrompt(line: string): string {
  return line.replace(/^\s*[\$>%#]\s+/, "").trim();
}

/** Join lines ending with `\` into single logical commands. */
export function joinContinuationLines(lines: string[]): string[] {
  const result: string[] = [];
  let current = "";
  for (const line of lines) {
    const stripped = line.trimEnd();
    if (stripped.endsWith("\\")) {
      current += stripped.slice(0, -1).trim() + " ";
    } else {
      current += stripped.trim();
      if (current) result.push(current);
      current = "";
    }
  }
  const tail = current.trim();
  if (tail) result.push(tail);
  return result;
}

/** True when a line is clearly not a shell run/dev command (noise from README extraction). */
export function isObviouslyNotACommand(line: string): boolean {
  const t = stripShellPrompt(line).trim();
  if (t.length < 4) return true;
  if (/^[{}\[\]();,.<>:=!|&^~`'"]+$/.test(t)) return true;
  if (/^(?:\/\/|\/\*|\*|#!|<!--|-->|--|;;|%|rem\s)/i.test(t)) return true;
  if (
    /^(?:extern\s+crate|use\s+|import\s+|#include|#\[|@|package\s+|module\s+)/i.test(
      t,
    )
  )
    return true;
  if (/^[A-Z][a-z].*\.\s*$/.test(t)) return true;
  if (
    /^(?:the|a|an|if|when|this|that|these|those|you|we|it|is|are|was|were|has|have|had|will|would|could|should|may|might|can|do|does|did)\s/i.test(
      t,
    ) &&
    !/\b(?:npm|pnpm|yarn|bun|node|python|docker|make|cargo|go)\b/i.test(t) &&
    !/\b(?:run|start|serve)\b/i.test(t)
  )
    return true;
  if (/^\d+\s*[-–—]\s*\d+$/.test(t)) return true;
  if (/^\d+\.$/.test(t)) return true;
  if (!/\s/.test(t)) {
    const knownSingle = /^(?:make|npm|pnpm|yarn|bun|node|python|python3|pip|flask|uvicorn|gunicorn|streamlit|gradio|cargo|go|ruby|rails|php|dotnet|java|mvn|gradle|docker|air|rackup|foreman)$/i;
    if (knownSingle.test(t)) return false;
    if (/\.(py|js|ts|mjs|cjs|sh|rb|php|exe)$/i.test(t)) return false;
    return true;
  }
  if (/^[A-Z][A-Z0-9_]+=\S+$/.test(t)) return true;
  if (/^[a-z_][a-z0-9_]*\s*[:=]\s*\S/.test(t) && t.length < 80) return true;
  if (/^#+\s/.test(t) && !/\b(?:npm|pnpm|yarn|bun|node|python|go|cargo)\b/i.test(t))
    return true;
  if (/^\*\*.*\*\*$/.test(t)) return true;
  if (/^!\[/.test(t)) return true;
  if (/^\[[^\]]+\]\([^)]+\)\s*$/.test(t)) return true;
  return false;
}

const README_RUN_COMMAND_PREFIXES = new Set([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "npx",
  "node",
  "python",
  "python3",
  "py",
  "uvicorn",
  "gunicorn",
  "hypercorn",
  "granian",
  "flask",
  "streamlit",
  "gradio",
  "django-admin",
  "go",
  "air",
  "cargo",
  "ruby",
  "rackup",
  "foreman",
  "bundle",
  "rails",
  "php",
  "composer",
  "symfony",
  "dotnet",
  "mvn",
  "mvnw",
  "./mvnw",
  "gradle",
  "gradlew",
  "./gradlew",
  "java",
  "mix",
  "iex",
  "docker-compose",
  "docker",
  "make",
  "bin/dev",
]);

function stripLeadingEnvAndCd(raw: string): string {
  let s = stripShellPrompt(raw).trim();
  const envPair = /^([A-Za-z_][A-Za-z0-9_]*)=(\S+)\s+/;
  for (;;) {
    const m = s.match(envPair);
    if (!m) break;
    s = s.slice(m[0].length).trim();
  }
  const cdAnd = /^cd\s+([^\s&]+?)\s*&&\s*(.+)$/i.exec(s);
  if (cdAnd) {
    s = cdAnd[2]!.trim();
  }
  return s;
}

function hasShellControlSyntax(line: string): boolean {
  return /[;|<>`]/.test(line) || /(?:^|\s)(?:&&|\|\||&)(?:\s|$)/.test(line) || /\$\(/.test(line);
}

function looksLikeShellCommand(line: string): boolean {
  const s = stripLeadingEnvAndCd(line);
  if (!s) return false;
  const token = s.split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!token) return false;
  if (README_RUN_COMMAND_PREFIXES.has(token)) return true;
  if (/^(?:\.\/|\.\\)/.test(token)) {
    return (
      /\.(?:sh|bash|cmd|bat|ps1|py|rb|php|js|mjs|cjs|ts|jar)$/i.test(token) ||
      /(?:^|[\\/])(?:bin[\\/][\w.-]+|mvnw|gradlew)$/i.test(token)
    );
  }
  if (/^(?:[\w.-]+[\\/])+[\w.-]+$/i.test(token)) {
    return (
      /\.(?:sh|bash|cmd|bat|ps1|py|rb|php|js|mjs|cjs|ts|jar)$/i.test(token) ||
      /(?:^|[\\/])bin[\\/][\w.-]+$/i.test(token)
    );
  }
  return false;
}

const NON_RUN_PATTERNS: RegExp[] = [
  /^(?:npm|pnpm|yarn|bun)\s+(?:install|ci|add|remove|update|audit|outdated|init|create|link)\b/i,
  /^pip\s+(?:install|freeze|list|show|uninstall)\b/i,
  /^pip3\s+install\b/i,
  /^poetry\s+(?:install|add|remove|update|lock|build|publish)\b/i,
  /^pipenv\s+(?:install|lock|sync)\b/i,
  /^python3?\s+-m\s+venv\b/i,
  /^python3?\s+-m\s+pip\b/i,
  /^python3?\s+-m\s+ensurepip\b/i,
  /^py\s+-m\s+venv\b/i,
  /playwright\s+install\b/i,
  /\.\\venv\\scripts\\activate/i,
  /^\.\\venv\\scripts\\activate/i,
  /^\.\/venv\/bin\/activate\b/i,
  /^source\s+venv\b/i,
  /^source\s+\.venv\b/i,
  /^composer\s+(?:install|update|require|remove|dump-autoload)\b/i,
  /^bundle\s+(?:install|update)\b/i,
  /^bundle\s+exec\s+(?!rails|rackup|ruby|puma|unicorn|sidekiq)\w+/i,
  /^cargo\s+(?:build|test|bench|check|clippy|fmt|doc|publish|install|fetch)\b/i,
  /^go\s+(?:get|mod|build|test|vet|fmt|generate|install)\b/i,
  /^dotnet\s+(?:restore|build|test|publish|pack|clean|new|add|remove|tool)\b/i,
  /^flutter\s+(?:pub\s+get|build|test|analyze|clean)\b/i,
  /^mvn(?:w)?(?:\.cmd)?\s+(?:clean|compile|test|package|install|verify|deploy)\b/i,
  /^gradle\s+(?:build|test|clean|assemble|check)\b/i,
  /^mix\s+(?:deps\.get|compile|test)\b/i,
  /^(?:nvm|fnm|volta|asdf|rbenv|pyenv|rustup)\s+/i,
  /^(?:node|python3?|ruby|php|java|go|rustc|dotnet)\s+--version\b/i,
  /^(?:git|mkdir|rmdir|rm|cp|mv|ln|touch|chmod|chown|chgrp)\b/i,
  /^(?:cd)(?:\s+[^&;|]+)?$/i,
  /^(?:cat|echo|printf|tee|head|tail|grep|sed|awk|find|ls|dir|pwd)\b/i,
  /^(?:curl|wget|tar|unzip|zip|gzip|gunzip|7z)\b/i,
  /^export\s+/i,
  /^set\s+[A-Z_]+=/i,
  /^unset\s+/i,
  /^eval\s+/i,
  /^sudo\s+/i,
  /^(?:npx|pnpm\s+exec|yarn)\s+(?:prisma|drizzle-kit|sequelize|typeorm|knex)\b/i,
  /^(?:npx|pnpm\s+dlx|yarn\s+dlx)\s+(?:create-|supabase|firebase|amplify)\b/i,
  /^(?:python|python3)\s+manage\.py\s+(?!runserver)\S+/i,
  /^(?:rails|rake)\s+(?:db:|assets:|test|spec|routes|console)\b/i,
  /^php\s+artisan\s+(?!serve)\S+/i,
  /^alembic\s+/i,
  /^flask\s+(?:db|shell|routes|test)\b/i,
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b/i,
  /^(?:pytest|python\s+-m\s+pytest|jest|vitest|mocha|ava|tap|karma)\b/i,
  /^(?:go\s+test|cargo\s+test|dotnet\s+test|mix\s+test|rspec|bundle\s+exec\s+rspec)\b/i,
  /^phpunit\b/i,
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:lint|format|prettier|eslint|check)\b/i,
  /^(?:black|ruff|flake8|pylint|mypy|isort)\b/i,
  /^docker\s+(?:build|pull|push|tag|login|logout|inspect|save|load)\b/i,
  /^docker[\s-]compose\s+(?:build|pull|push|down|stop|rm|logs|ps|exec|config)\b/i,
  /^(?:vercel|netlify|fly|heroku|railway|render|gcloud|aws|az)\b/i,
  /^(?:kubectl|terraform|ansible)\b/i,
  /^(?:npx|pnpm\s+dlx|yarn\s+dlx)\s+create-/i,
  /^npx\s+(?:prisma|drizzle|create-)/i,
  /^npx\s+supabase\b/i,
  /^supabase\s+(?:start|db\s+\w+|migration|gen|login|init|link)\b/i,
  /^docker\s+(?:build|pull|push)\b/i,
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|compile|generate|bundle|dist|release|publish|pack|prepublish|postbuild)\b/i,
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:setup|init|create|scaffold|bootstrap|prepare|postinstall|preinstall)\b/i,
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:validate|check|verify|typecheck|type-check|tsc|audit)\b/i,
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:update|upgrade|clean|reset|prune|dedupe|rebuild)\b/i,
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?update:/i,
  /^(?:npm|pnpm|yarn)\s+publish\b/i,
  /^(?:\.\/)?gradlew?(?:\.bat)?\s+(?:publish|uploadArchives|assemble|jar|shadowJar)\b/i,
  /^mvnw?(?:\.cmd)?\s+(?:deploy|release|site)\b/i,
  /^mvn\s+(?:deploy|release|site)\b/i,
  /^composer\s+(?:require|create-project)\b/i,
  /^go\s+get\b/i,
  /^cargo\s+(?:add|install)\b/i,
  /^(?:npx|pnpx|pnpm\s+dlx)\s+(?:create-|degit|giget|tiged)\b/i,
  /^(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:build-storybook|chromatic)\b/i,
];

export function isReadmeRunCommand(cmd: string): boolean {
  const t = stripShellPrompt(cmd).trim();
  if (!t || t.length < 4) return false;
  if (hasShellControlSyntax(stripLeadingEnvAndCd(t))) return false;
  if (isObviouslyNotACommand(t)) return false;
  if (/^\|.+\|\s*$/.test(t)) return false;
  if (/^[.#]?[-_a-z0-9]+\s*\{.*\}?\s*$/i.test(t)) return false;
  if (/^\d+[.)]\s+/.test(t) && !looksLikeShellCommand(t)) return false;
  if (/:\s*$/.test(t) && !looksLikeShellCommand(t)) return false;
  if (!looksLikeShellCommand(t)) return false;
  return !NON_RUN_PATTERNS.some((re) => re.test(t));
}

/** True when the full command line looks like a dev server / local app run (README default gate). */
export function hasDevServerSignal(cmd: string): boolean {
  const line = stripShellPrompt(cmd).trim();
  if (!line) return false;
  const DEV_SERVER_POSITIVE: RegExp[] = [
    /\b(?:dev|start|serve|develop|server)\b/i,
    /\b(?:uvicorn|gunicorn|flask|streamlit|gradio|manage\.py\s+runserver)\b/i,
    /\b(?:next|vite|astro|remix|nuxt|gatsby|expo)\s+(?:dev|start)\b/i,
    /\b(?:rails\s+s|rails\s+server|rackup|foreman\s+start|bin\/dev)\b/i,
    /\b(?:php\s+artisan\s+serve|symfony\s+serve)\b/i,
    /\b(?:dotnet\s+(?:run|watch))\b/i,
    /\b(?:cargo\s+run|go\s+run|air)\b/i,
    /\b(?:docker[\s-]compose\s+up)\b/i,
    /\bpython[3]?\s+[\w./]+\.py\b/i,
    /\bnode\s+[\w./]+\.(?:js|mjs|ts)\b/i,
    /\b(?:python|python3)\s+-m\s+(?:http\.server|uvicorn|flask)\b/i,
    /\b(?:mix\s+phx\.server|iex\s+-S\s+mix)\b/i,
    /\b(?:elm|hugo)\s+(?:reactor|server)\b/i,
    /\bmake\s+(?:run|dev|serve|start|up|server|develop)\b/i,
  ];
  return DEV_SERVER_POSITIVE.some((re) => re.test(line));
}

const README_RUN_LINE_PATTERNS: RegExp[] = [
  /(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|develop)\b/,
  /(?:npm|pnpm|yarn)\s+run\s+[\w:-]+/,
  /(?:npm|pnpm|yarn|bun)\s+run\s+dev\s+--workspace=/,
  /pnpm\s+--filter\s+\S+\s+(?:dev|start)/,
  /yarn\s+workspace\s+\S+\s+(?:dev|start)/,
  /\bturbo(?:\s+run)?\s+dev\b/,
  /\bnx\s+serve\b/,
  /\blerna\s+run\b/,
  /\bnext\s+dev\b/,
  /\bvite(?:\s+--port)?\b/,
  /\bastro\s+dev\b/,
  /\bnuxt\s+dev\b/,
  /\bgatsby\s+develop\b/,
  /\bexpo\s+start\b/,
  /\bremix\s+dev\b/,
  /\bnpx\s+expo\s+start\b/,
  /\bnpx\s+tsx?\s+/,
  /\bnpx\s+ts-node\s+/,
  /node\s+[\w./-]+\.(?:js|mjs|cjs|ts)\b/,
  /\bnode\s+(?:\.|[\w./-]+)\b/,
  /python3?\s+[\w./-]+\.py\b/,
  /python3?\s+-m\s+(?!venv\b|pip\b|ensurepip\b|idle\b|pytest\b)\S+/,
  /\buvicorn\s+[\w.:]+/,
  /\bgunicorn\s+[\w.:]+/,
  /\bhypercorn\s+[\w.:]+/,
  /\bflask\s+run\b/,
  /\bstreamlit\s+run\s+[\w./-]+/,
  /\bgradio\s+[\w./-]+/,
  /\bmanage\.py\s+runserver\b/,
  /\bdjango-admin\s+runserver\b/,
  /\bgo\s+run\b/,
  /\bair\b/,
  /\bcargo\s+run\b/,
  /\bcargo\s+watch\b/,
  /(?:bundle\s+exec\s+)?rails\s+(?:s|server)\b/,
  /bundle\s+exec\s+rails\b/,
  /\bruby\s+[\w./-]+\.rb\b/,
  /\brackup\b/,
  /\bforeman\s+start\b/,
  /\bbin\/dev\b/,
  /\bphp\s+artisan\s+serve\b/,
  /\bphp\s+-S\s+[\w.:]+/,
  /\bcomposer\s+serve\b/,
  /\bsymfony\s+(?:server:start|serve)\b/,
  /\bdotnet\s+(?:watch\s+)?run\b/,
  /(?:\.?\/)?mvnw(?:\.cmd)?\s+spring-boot:run\b/,
  /\bmvn\s+spring-boot:run\b/,
  /(?:\.?\/)?gradlew(?:\.bat)?\s+bootRun\b/,
  /(?:\.?\/)?gradlew(?:\.bat)?\s+run\b/,
  /\bjava\s+-jar\s+[\w./-]+\.jar\b/,
  /\bmix\s+phx\.server\b/,
  /\biex\s+-S\s+mix\b/,
  /\bmix\s+run\s+--no-halt\b/,
  /docker(?:[-\s]compose)\s+up\b/,
  /\bdocker\s+run\s+/i,
  /\bmake\s+(?:run|dev|serve|start|up|server|develop)\b/,
  /\.\/[\w.-]+\.sh\b/,
  /\bbash\s+[\w./-]+\.sh\b/,
];

export function readmeLineMatchesRunPattern(line: string): boolean {
  const t = stripShellPrompt(line).trim();
  if (!t) return false;
  return README_RUN_LINE_PATTERNS.some((re) => re.test(t));
}

export type ReadmeRunCandidateInput = {
  line: string;
  fromRunSection: boolean;
  /**
   * Heading proximity bonus (see `readmeSectionHeadingProximityScore`).
   * Merged with `Math.max` when the same command appears in multiple sections.
   */
  sectionProximityScore?: number;
};

const README_PORT_REGEXES: RegExp[] = [
  /https?:\/\/localhost:(\d{4,5})\b/,
  /https?:\/\/127\.0\.0\.1:(\d{4,5})\b/,
  /https?:\/\/0\.0\.0\.0:(\d{4,5})\b/,
  /\blocalhost:(\d{4,5})\b/,
  /--port[=\s]+(\d{4,5})\b/,
  /-p\s+(\d{4,5})\b/,
  /--server\.port[=\s]+(\d{4,5})\b/,
  /server\.port\s*=\s*(\d{4,5})\b/,
  /\b(?:port|PORT)\s+(\d{4,5})\b/,
  /(?:running|available|listening|started|open|visit|go\s+to|navigate\s+to|access).*?(\d{4,5})/i,
  /\b(?:on|at)\s+(?:port\s+)?(\d{4,5})\b/i,
  /-b\s+[\d.]+:(\d{4,5})\b/,
  /--bind\s+[\d.]+:(\d{4,5})\b/,
  /--host\s+[\d.]+\s+--port\s+(\d{4,5})\b/,
  /PORT=(\d{4,5})\b/,
  /SERVER_PORT=(\d{4,5})\b/,
];

function isReasonableReadmePort(p: number): boolean {
  return p >= 1024 && p <= 65535 && p !== 12345;
}

/** First port hint found in README text (patterns tried in order). */
export function extractReadmePortsFromText(text: string): number | undefined {
  for (const re of README_PORT_REGEXES) {
    const m = text.match(re);
    if (m?.[1]) {
      const p = parseInt(m[1], 10);
      if (isReasonableReadmePort(p)) return p;
    }
  }
  return undefined;
}

/**
 * Proximity weight for section heading text (higher = more likely real run commands).
 * Used as an additive score in `rankReadmeRunCommandLines`.
 */
export function readmeSectionHeadingProximityScore(headingMarkdown: string): number {
  const h = headingMarkdown.replace(/\*+/g, "").trim().toLowerCase();
  if (
    /\b(?:contributing|contribution|license|changelog|credits|authors|sponsor|faq)\b/.test(
      h,
    )
  )
    return -50;
  if (/\b(?:test|testing|ci|cd|deploy|deployment)\b/.test(h)) return -40;
  if (/\b(?:troubleshoot|debug|benchmark)\b/.test(h)) return -30;
  if (/\b(?:run|start|launch)\b/.test(h)) return 100;
  if (/\b(?:develop|dev\b|local)\b/.test(h)) return 80;
  if (/\b(?:usage|use|demo|example|try)\b/.test(h)) return 60;
  if (/\b(?:getting\s+started|quick\s*start|setup|install)\b/.test(h)) return 40;
  if (/\b(?:prerequisites|requirements|configuration|config)\b/.test(h)) return 20;
  return 10;
}

/** Markdown heading (h1–h4) that typically contains setup/run/usage commands. */
export const README_SETUP_RUN_HEADING_LINE_RE =
  /^(#{1,4})\s+(getting\s+started|quick\s*start|quickstart|setup|installation|install|prerequisites|requirements|development|developing|develop\b|dev\s+(?:setup|environment)|local\s+(?:dev|development|setup)|local\s+dev|run(?:ning)?(?:\s+(?:the\s+)?(?:app|application|server|project|locally))?|start(?:ing)?(?:\s+(?:the\s+)?(?:app|server|development|project))?|launch(?:ing)?|how\s+to\s+(?:run|start|use)|usage|basic\s+usage|using|try\s+it(?:\s+out)?|demo|example|examples?|build\s*(?:&|and)\s*run|install\s*(?:&|and)\s*(?:run|usage)|setup\s*(?:&|and)\s*run|getting\s+started\s*(?:&|and)\s*usage)/i;

/**
 * Score and order README-derived run commands; higher score wins.
 * `parseableChecker` should return true when the line can be turned into argv (shell parse).
 */
export function rankReadmeRunCommandLines(
  candidates: ReadmeRunCandidateInput[],
  options?: {
    readmePort?: number;
    parseableChecker?: (line: string) => boolean;
  },
): string[] {
  const parseableChecker = options?.parseableChecker;
  const port = options?.readmePort;
  const uniq = new Map<string, ReadmeRunCandidateInput>();
  for (const c of candidates) {
    const line = stripShellPrompt(c.line).trim();
    if (!line || !isReadmeRunCommand(line)) continue;
    const prev = uniq.get(line);
    if (!prev)
      uniq.set(line, {
        ...c,
        line,
        sectionProximityScore: c.sectionProximityScore ?? 0,
      });
    else
      uniq.set(line, {
        line,
        fromRunSection: prev.fromRunSection || c.fromRunSection,
        sectionProximityScore: Math.max(
          prev.sectionProximityScore ?? 0,
          c.sectionProximityScore ?? 0,
        ),
      });
  }

  const scoreLine = (line: string, meta: ReadmeRunCandidateInput): number => {
    let s = 0;
    s += meta.sectionProximityScore ?? 0;
    if (meta.fromRunSection) s += 220;
    if (readmeLineMatchesRunPattern(line)) s += 120;
    if (parseableChecker?.(line)) s += 80;
    if (port != null && new RegExp(`\\b${port}\\b`).test(line)) s += 40;
    if (/\b(?:dev|start|serve|runserver)\b/i.test(line)) s += 25;
    if (/^python3?\s+[\w./-]+\.py\b/i.test(line)) s += 15;
    if (/^\d+[.)]\s+/.test(line)) s -= 120;
    if (/:\s*$/.test(line)) s -= 160;
    if (/^\|.+\|\s*$/.test(line)) s -= 200;
    if (!hasDevServerSignal(line)) s -= 80;
    return s;
  };

  const scored = [...uniq.entries()].map(([line, meta]) => ({
    line,
    score: scoreLine(line, meta),
  }));
  scored.sort((a, b) => b.score - a.score || a.line.length - b.line.length);
  return scored
    .filter(
      (x) =>
        x.score > 0 &&
        (readmeLineMatchesRunPattern(x.line) || hasDevServerSignal(x.line)),
    )
    .map((x) => x.line);
}
