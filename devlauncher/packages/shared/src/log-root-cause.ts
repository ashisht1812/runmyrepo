/**
 * Heuristic classification of dev-server log tails for clearer crash UX.
 */

export type RootCauseHint = {
  category: "database" | "env" | "port" | "module";
  service?: string;
  headline: string;
  suggestion: string;
};

function norm(s: string): string {
  return s.replace(/\r/g, "").toLowerCase();
}

function portInTail(t: string, port: number): boolean {
  const re = new RegExp(
    `[:/]${port}\\b|localhost:${port}\\b|127\\.0\\.0\\.1:${port}\\b`,
    "i",
  );
  return re.test(t);
}

/**
 * Best-effort root cause from recent stdout/stderr (last lines as one string).
 */
export function detectRootCause(logTail: string): RootCauseHint | null {
  const raw = logTail || "";
  const t = norm(raw);

  if (!t.trim()) return null;

  const pyTrace = t.includes("traceback (most recent call last)");
  const pythonish =
    pyTrace ||
    t.includes("uvicorn") ||
    t.includes("fastapi") ||
    t.includes("django") ||
    t.includes("flask") ||
    t.includes("pydantic") ||
    t.includes("sqlalchemy") ||
    /\.py["']?\)?/i.test(raw) ||
    t.includes("pip install");

  /** Python: missing package (fresh clone, wrong venv, deps not installed). */
  if (
    pythonish &&
    (/modulenotfounderror/i.test(raw) ||
      /no module named/i.test(t) ||
      (/cannot import/i.test(t) && /uvicorn|fastapi|pydantic/i.test(raw)))
  ) {
    const named = raw.match(/no module named ['"]?([^'"\s]+)['"]?/i);
    const pkg = named?.[1]?.trim();
    const isUvicorn = pkg?.toLowerCase() === "uvicorn";
    return {
      category: "module",
      service: "Python",
      headline: pkg
        ? `Missing Python package: ${pkg}`
        : "A required Python package could not be imported",
      suggestion: isUvicorn
        ? "Install dependencies into a virtual environment: create `.venv`, then `pip install -r requirements.txt` (or follow the README). The dev server needs `uvicorn` in that same environment — use the project’s Setup panel or a terminal in the project folder."
        : "Activate your project venv and install dependencies (`pip install -r requirements.txt` or the README’s install steps). The package that failed must be installed in the **same** Python you use to run the app.",
    };
  }

  /** Python: port already bound (previous run or another app). */
  if (
    pythonish &&
    (t.includes("address already in use") ||
      t.includes("only one usage of each socket address") ||
      /errno\s*10048/i.test(t))
  ) {
    return {
      category: "port",
      headline: "Port already in use",
      suggestion:
        "Another process is using this port — stop the other dev server, pick another port in the launch profile, or use the launcher’s port-conflict action if offered.",
    };
  }

  if (/\[hpm\]/i.test(raw) && /econnrefused/i.test(raw)) {
    const toSeg = raw.match(/to\s+https?:\/\/[^:]+:\d+/i);
    let upPort: number | null = null;
    if (toSeg) {
      const p = toSeg[0].match(/:(\d+)(?:\/|\s|$)/);
      if (p) upPort = Number(p[1]);
    }
    const portHint =
      upPort != null && !Number.isNaN(upPort)
        ? `Nothing is accepting connections on port ${upPort} (the proxy target).`
        : "Nothing is accepting connections on the upstream URL the proxy targets.";
    return {
      category: "module",
      service: "Upstream service",
      headline: "Proxy could not reach the backend service",
      suggestion: `${portHint} In monorepos like Cal.com, start the full stack from the repo root (see README, e.g. yarn dev or yarn dx with Docker), not only the api-proxy package.`,
    };
  }

  const hasEconn = t.includes("econnrefused");
  const prismaDb =
    /\bp1001\b/.test(t) ||
    t.includes("prisma") ||
    t.includes("postgresql") ||
    t.includes("postgres://") ||
    t.includes("pg_") ||
    /\bpg\b/.test(t);

  if (
    hasEconn &&
    (portInTail(raw, 5432) ||
      portInTail(raw, 5433) ||
      prismaDb ||
      t.includes("database_url") ||
      t.includes("sequelize") ||
      t.includes("typeorm"))
  ) {
    return {
      category: "database",
      service: "PostgreSQL",
      headline: "PostgreSQL may not be running or reachable",
      suggestion:
        "Start PostgreSQL locally, run Docker Compose if the README uses it, or point DATABASE_URL in .env to a running database.",
    };
  }

  if (
    hasEconn &&
    (portInTail(raw, 3306) ||
      portInTail(raw, 3307) ||
      t.includes("mysql") ||
      t.includes("mariadb"))
  ) {
    return {
      category: "database",
      service: "MySQL",
      headline: "MySQL/MariaDB may not be running or reachable",
      suggestion:
        "Start the database service or update your DB host/port in .env to match a running instance.",
    };
  }

  if (
    hasEconn &&
    (portInTail(raw, 27017) || t.includes("mongo") || t.includes("mongoose"))
  ) {
    return {
      category: "database",
      service: "MongoDB",
      headline: "MongoDB may not be running or reachable",
      suggestion:
        "Start MongoDB locally or set MONGODB_URI / connection string to a reachable server.",
    };
  }

  if (
    hasEconn &&
    (portInTail(raw, 6379) || t.includes("redis") || t.includes("ioredis"))
  ) {
    return {
      category: "database",
      service: "Redis",
      headline: "Redis may not be running or reachable",
      suggestion:
        "Start Redis locally or point REDIS_URL (or your project’s Redis config) to a running instance.",
    };
  }

  if (
    t.includes("could not connect to server") ||
    t.includes("database connection") ||
    t.includes("connection to server") ||
    /\bp1001\b/.test(t) ||
    (t.includes("prisma") && t.includes("error"))
  ) {
    return {
      category: "database",
      headline: "Database connection failed",
      suggestion:
        "Ensure PostgreSQL (or the DB your README describes) is running and DATABASE_URL in .env is correct.",
    };
  }

  if (hasEconn) {
    return {
      category: "module",
      headline: "A dependency service refused the connection",
      suggestion:
        "Another process the app expects (API, DB, queue) is not running. Follow the project README to start the full local stack.",
    };
  }

  return null;
}
