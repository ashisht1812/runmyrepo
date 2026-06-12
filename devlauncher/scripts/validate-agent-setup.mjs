#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const { parseGitHubUrl } = await import(
  "../packages/shared/src/utils/github-url.ts"
);
const {
  analyzeAgentSetup,
  analyzeAgentSetupFiles,
  isAgentSetupFilePath,
} = await import(
  "../apps/desktop/src/main/services/agent-setup-service.ts"
);

const DEFAULT_HEADERS = {
  "User-Agent": "runmyrepo-agent-validation",
  Accept: "application/vnd.github.v3+json",
  ...(process.env.GITHUB_TOKEN
    ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
    : {}),
};

function argValue(name, fallback = null) {
  const idx = process.argv.indexOf(name);
  if (idx < 0) return fallback;
  return process.argv[idx + 1] ?? fallback;
}

function hasArg(name) {
  return process.argv.includes(name);
}

function pct(n, d) {
  return d ? Number(((n / d) * 100).toFixed(1)) : 0;
}

async function gh(url) {
  const res = await fetch(url, { headers: DEFAULT_HEADERS });
  if (!res.ok) {
    const remaining = res.headers.get("X-RateLimit-Remaining");
    const reset = res.headers.get("X-RateLimit-Reset");
    const suffix =
      remaining === "0" && reset
        ? `; rate limit resets at ${new Date(Number(reset) * 1000).toISOString()}`
        : "";
    throw new Error(`${res.status} ${res.statusText}${suffix}`);
  }
  return res.json();
}

function encodePathSegments(filePath) {
  return filePath.split("/").map(encodeURIComponent).join("/");
}

async function fetchFileContent(owner, repo, filePath, ref) {
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${encodePathSegments(filePath)}?ref=${encodeURIComponent(ref)}`;
  const res = await fetch(url, { headers: DEFAULT_HEADERS });
  if (!res.ok) return null;
  const obj = await res.json();
  if (obj.size != null && obj.size > 180_000) return null;
  if (obj.encoding === "base64" && obj.content) {
    return Buffer.from(obj.content, "base64").toString("utf8");
  }
  return null;
}

function summarizeResult(result) {
  const setup = result.agentSetup;
  const riskFlags = setup.riskFlags;
  return {
    source: result.source,
    files: setup.scannedFiles.length,
    installables: setup.installables.length,
    risks: riskFlags.length,
    high: riskFlags.filter((f) => f.severity === "high").length,
    caution: riskFlags.filter((f) => f.severity === "caution").length,
    info: riskFlags.filter((f) => f.severity === "info").length,
    kinds: Object.fromEntries(
      [...new Set(setup.installables.map((i) => i.kind))].map((kind) => [
        kind,
        setup.installables.filter((i) => i.kind === kind).length,
      ]),
    ),
    hosts: setup.hosts,
    activeCapabilities: setup.installables.filter((i) => i.activeCapability)
      .length,
    hasAgentSetup: setup.hasAgentSetup,
  };
}

async function scanRemoteRepo(input) {
  const ref = parseGitHubUrl(input.url ?? input);
  if (!ref) throw new Error(`Could not parse GitHub URL: ${input.url ?? input}`);
  const meta = await gh(`https://api.github.com/repos/${ref.owner}/${ref.repo}`);
  const branch = ref.branch ?? meta.default_branch ?? "main";
  const base = ref.subdirectory
    ? ref.subdirectory.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
    : "";
  const tree = await gh(
    `https://api.github.com/repos/${ref.owner}/${ref.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
  );
  const paths = (tree.tree ?? [])
    .filter((item) => item.type === "blob")
    .map((item) => item.path)
    .filter((repoPath) => {
      if (base && !repoPath.startsWith(`${base}/`)) return false;
      const rel = base ? repoPath.slice(base.length + 1) : repoPath;
      return isAgentSetupFilePath(rel);
    })
    .slice(0, 120);

  const files = [];
  for (const repoPath of paths) {
    const relPath = base ? repoPath.slice(base.length + 1) : repoPath;
    const content = await fetchFileContent(ref.owner, ref.repo, repoPath, branch);
    if (content) files.push({ relPath, content });
  }

  return {
    source: `${ref.owner}/${ref.repo}`,
    agentSetup: analyzeAgentSetupFiles(files),
  };
}

async function scanLocalDir(dirPath) {
  return {
    source: dirPath,
    agentSetup: await analyzeAgentSetup(dirPath),
  };
}

async function loadManifestRepos(filePath) {
  const raw = JSON.parse(await fs.readFile(filePath, "utf8"));
  return Array.isArray(raw) ? raw : raw.repos ?? [];
}

async function loadLocalRepos(rootPath) {
  const entries = await fs.readdir(rootPath, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(rootPath, entry.name));
}

async function loadSearchRepos(query, limit) {
  const repos = [];
  const seen = new Set();
  let duplicatesSkipped = 0;
  let page = 1;
  while (repos.length < limit) {
    const perPage = 100;
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=updated&order=desc&per_page=${perPage}&page=${page}`;
    const json = await gh(url);
    const items = json.items ?? [];
    for (const item of items) {
      const key = String(item.full_name ?? item.html_url ?? "").toLowerCase();
      if (!key) continue;
      if (seen.has(key)) {
        duplicatesSkipped += 1;
        continue;
      }
      seen.add(key);
      repos.push({
        url: item.html_url,
        stars: item.stargazers_count,
        updatedAt: item.updated_at,
      });
      if (repos.length >= limit) break;
    }
    if (!items.length || page * perPage >= Math.min(json.total_count ?? 0, 1000)) break;
    page += 1;
  }
  return { repos, duplicatesSkipped };
}

async function run() {
  const mode = argValue("--mode", "manifest");
  const limit = Number(argValue("--limit", "100"));
  const concurrency = Number(argValue("--concurrency", "4"));
  const output = argValue("--output");

  let targets;
  let scanner;
  let searchMeta = null;
  if (mode === "local") {
    const root = argValue("--root", "tests/e2e-real/repos");
    targets = (await loadLocalRepos(root)).slice(0, limit);
    scanner = scanLocalDir;
  } else if (mode === "search" || mode === "topic") {
    const query =
      mode === "topic"
        ? `topic:${argValue("--topic", "claude-skills")}`
        : argValue("--query", "stars:>500 pushed:>2026-01-01");
    const search = await loadSearchRepos(query, limit);
    targets = search.repos;
    searchMeta = {
      query,
      duplicatesSkipped: search.duplicatesSkipped,
    };
    scanner = scanRemoteRepo;
  } else {
    const manifest = argValue(
      "--manifest",
      "tests/validation/repos-launch-only-100.json",
    );
    targets = (await loadManifestRepos(manifest)).slice(0, limit);
    scanner = scanRemoteRepo;
  }

  const results = [];
  for (let i = 0; i < targets.length; i += concurrency) {
    const batch = targets.slice(i, i + concurrency);
    const settled = await Promise.allSettled(batch.map((target) => scanner(target)));
    for (let j = 0; j < settled.length; j += 1) {
      const item = settled[j];
      if (item.status === "fulfilled") {
        results.push({ ok: true, ...summarizeResult(item.value) });
      } else {
        results.push({
          ok: false,
          source: batch[j]?.url ?? String(batch[j]),
          error: item.reason?.message ?? String(item.reason),
        });
      }
    }
    console.error(`scanned ${Math.min(i + concurrency, targets.length)}/${targets.length}`);
  }

  const ok = results.filter((r) => r.ok);
  const withAgent = ok.filter((r) => r.hasAgentSetup);
  const withRisk = withAgent.filter((r) => r.risks > 0);
  const withHigh = withAgent.filter((r) => r.high > 0);
  const report = {
    mode,
    generatedAt: new Date().toISOString(),
    authenticated: Boolean(process.env.GITHUB_TOKEN),
    searchMeta,
    total: results.length,
    ok: ok.length,
    errors: results.length - ok.length,
    agentSetupCount: withAgent.length,
    agentSetupPct: pct(withAgent.length, ok.length),
    riskAmongAgentCount: withRisk.length,
    riskAmongAgentPct: pct(withRisk.length, withAgent.length),
    highRiskAmongAgentCount: withHigh.length,
    highRiskAmongAgentPct: pct(withHigh.length, withAgent.length),
    agentRepos: withAgent,
    errorsDetail: results.filter((r) => !r.ok).slice(0, 20),
  };

  const text = JSON.stringify(report, null, 2);
  if (output) {
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, `${text}\n`);
  }
  console.log(text);
  if (hasArg("--fail-on-errors") && report.errors > 0) process.exit(1);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
