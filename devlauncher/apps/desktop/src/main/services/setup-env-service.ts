/**
 * .env handling: copy from example, parse, update variables, generate secrets.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ENV_EXAMPLE_NAMES = [
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.development",
];

export interface EnsureEnvResult {
  created: boolean;
  generatedSecrets: number;
  manualKeys: number;
}

export function getEnvExamplePath(projectPath: string): string | null {
  for (const name of ENV_EXAMPLE_NAMES) {
    const p = path.join(projectPath, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function looksLikePlaceholder(value: string): boolean {
  const v = value.trim();
  if (!v) return true;
  return (
    /^(your_|your-|change_me|placeholder|example|todo|replace)/i.test(v) ||
    /^<.*>$/.test(v)
  );
}

function shouldAutoGenerate(key: string): boolean {
  return /SECRET|_KEY$|_SALT$|_TOKEN$|^JWT_/i.test(key);
}

function shouldSetLocalhost(key: string): boolean {
  return /^(NEXTAUTH_URL|NEXT_PUBLIC_APP_URL|APP_URL|BASE_URL|SITE_URL|PUBLIC_URL)$/i.test(
    key,
  );
}

function isLikelyExternalServiceKey(key: string): boolean {
  return /(STRIPE|SUPABASE|OPENAI|FIREBASE|TWILIO|SENDGRID|SENTRY|VERCEL|AWS|GCP|AZURE|AUTH0|CLERK)/i.test(
    key,
  );
}

export function generateSecretValue(key: string): string {
  // Laravel only accepts its key in this format.
  if (key === "APP_KEY") {
    return `base64:${crypto.randomBytes(32).toString("base64")}`;
  }
  return crypto.randomBytes(32).toString("hex");
}

async function prismaUsesSqlite(projectPath: string): Promise<boolean> {
  const schemaPath = path.join(projectPath, "prisma", "schema.prisma");
  try {
    const schema = await fs.promises.readFile(schemaPath, "utf-8");
    return /provider\s*=\s*"sqlite"/i.test(schema);
  } catch {
    return false;
  }
}

function normalizeEnvLine(line: string): string {
  const eqIdx = line.indexOf("=");
  if (eqIdx <= 0) return line;
  const key = line.slice(0, eqIdx).trim();
  let val = line.slice(eqIdx + 1).trim();
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    val = val.slice(1, -1);
  }
  return `${key}=${val}`;
}

export async function ensureEnvFile(
  projectPath: string,
  detectedPort: number,
): Promise<EnsureEnvResult> {
  const envPath = path.join(projectPath, ".env");
  try {
    await fs.promises.access(envPath);
    try {
      let content = await fs.promises.readFile(envPath, "utf-8");
      let fixed = false;
      const dbMatch = content.match(/^DATABASE_URL=["'](.+?)["']\s*$/m);
      if (dbMatch) {
        content = content.replace(dbMatch[0], `DATABASE_URL=${dbMatch[1]}`);
        fixed = true;
      }
      const normalizedExisting = content
        .split(/\r?\n/)
        .map(normalizeEnvLine)
        .join("\n");
      if (normalizedExisting !== content) {
        content = normalizedExisting;
        fixed = true;
      }
      if (fixed) {
        await fs.promises.writeFile(envPath, content, "utf-8");
      }
    } catch {
      // ignore normalization failure
    }
    return { created: false, generatedSecrets: 0, manualKeys: 0 };
  } catch {
    // continue
  }

  let examplePath: string | null = null;
  for (const name of ENV_EXAMPLE_NAMES) {
    const p = path.join(projectPath, name);
    try {
      await fs.promises.access(p);
      examplePath = p;
      break;
    } catch {
      // continue
    }
  }
  if (!examplePath) {
    const useSqliteNoExample = await prismaUsesSqlite(projectPath);
    if (useSqliteNoExample) {
      const sqliteLines = ["DATABASE_URL=file:./dev.db"];
      const normalizedSqlite = sqliteLines.map(normalizeEnvLine);
      await fs.promises.writeFile(
        envPath,
        normalizedSqlite.join("\n"),
        "utf-8",
      );
      return { created: true, generatedSecrets: 0, manualKeys: 0 };
    }
    return { created: false, generatedSecrets: 0, manualKeys: 0 };
  }

  let content = "";
  try {
    content = await fs.promises.readFile(examplePath, "utf-8");
  } catch {
    return { created: false, generatedSecrets: 0, manualKeys: 0 };
  }

  const useSqlite = await prismaUsesSqlite(projectPath);
  const lines = content.split(/\r?\n/);
  const result: string[] = [];
  let generatedSecrets = 0;
  let manualKeys = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
      result.push(line);
      continue;
    }
    const eqIdx = line.indexOf("=");
    const key = line.slice(0, eqIdx).trim();
    const value = line
      .slice(eqIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    const emptyOrPlaceholder = !value || looksLikePlaceholder(value);

    if (emptyOrPlaceholder) {
      if (shouldAutoGenerate(key)) {
        generatedSecrets += 1;
        result.push(`${key}=${generateSecretValue(key)}`);
      } else if (shouldSetLocalhost(key)) {
        result.push(`${key}=http://localhost:${detectedPort}`);
      } else if (key === "DATABASE_URL" && useSqlite) {
        result.push(`${key}=file:./dev.db`);
      } else {
        if (isLikelyExternalServiceKey(key)) manualKeys += 1;
        result.push(line);
      }
    } else {
      result.push(line);
    }
  }

  if (useSqlite) {
    const hasDatabaseUrl = result.some((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("="))
        return false;
      const eqIdx = line.indexOf("=");
      const key = line.slice(0, eqIdx).trim();
      return key === "DATABASE_URL";
    });
    if (!hasDatabaseUrl) {
      result.push("DATABASE_URL=file:./dev.db");
    }
  }

  const normalized = result.map(normalizeEnvLine);
  await fs.promises.writeFile(envPath, normalized.join("\n"), "utf-8");
  return { created: true, generatedSecrets, manualKeys };
}

/** Copy .env.example to .env if .env does not exist. Returns path to .env. */
export function ensureEnvFromExample(projectPath: string): string | null {
  const examplePath = getEnvExamplePath(projectPath);
  if (!examplePath) return null;
  const envPath = path.join(projectPath, ".env");
  if (fs.existsSync(envPath)) return envPath;
  try {
    const content = fs.readFileSync(examplePath, "utf-8");
    fs.writeFileSync(envPath, content, "utf-8");
    return envPath;
  } catch {
    return null;
  }
}

/** Read .env into key-value map (no quotes, no comments). */
function readEnvFile(envPath: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const content = fs.readFileSync(envPath, "utf-8");
    for (const line of content.split(/\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq > 0) {
        const key = trimmed.slice(0, eq).trim();
        let value = trimmed.slice(eq + 1).trim();
        value = value.replace(/^["']|["']$/g, "");
        out[key] = value;
      }
    }
  } catch {
    // ignore
  }
  return out;
}

/** Write key-value map back to .env, preserving order of existing keys then appending new ones. */
function writeEnvFile(envPath: string, vars: Record<string, string>): void {
  const lines: string[] = [];
  const seen = new Set<string>();
  try {
    const content = fs.readFileSync(envPath, "utf-8");
    for (const line of content.split(/\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith("#")) {
        lines.push(line);
        continue;
      }
      const eq = trimmed.indexOf("=");
      if (eq > 0) {
        const key = trimmed.slice(0, eq).trim();
        seen.add(key);
        if (key in vars) {
          const v = vars[key];
          const escaped =
            v.includes(" ") || v.includes("#")
              ? `"${v.replace(/"/g, '\\"')}"`
              : v;
          lines.push(`${key}=${escaped}`);
        } else {
          lines.push(line);
        }
      } else {
        lines.push(line);
      }
    }
  } catch {
    // new file
  }
  for (const key of Object.keys(vars)) {
    if (seen.has(key)) continue;
    seen.add(key);
    const v = vars[key];
    const escaped =
      v.includes(" ") || v.includes("#") ? `"${v.replace(/"/g, '\\"')}"` : v;
    lines.push(`${key}=${escaped}`);
  }
  fs.writeFileSync(envPath, lines.join("\n"), "utf-8");
}

/** Set or update one variable in project .env. Creates .env from .env.example if missing. */
export function updateEnvVar(
  projectPath: string,
  key: string,
  value: string,
): boolean {
  const envPath =
    ensureEnvFromExample(projectPath) ?? path.join(projectPath, ".env");
  const vars = readEnvFile(envPath);
  vars[key] = value;
  try {
    writeEnvFile(envPath, vars);
    return true;
  } catch {
    return false;
  }
}

/** Generate a 32-character hex secret. */
export function generateSecret(): string {
  return crypto.randomBytes(16).toString("hex");
}

function prismaUsesSqliteSync(projectPath: string): boolean {
  try {
    const schema = fs.readFileSync(
      path.join(projectPath, "prisma", "schema.prisma"),
      "utf-8",
    );
    return /provider\s*=\s*"sqlite"/i.test(schema);
  } catch {
    return false;
  }
}

/**
 * Fill missing or placeholder values in `.env` using heuristics so `next dev` / similar can start in automated smoke tests.
 * Does not supply real third-party credentials; some apps may still fail validation or need a live DB.
 */
export function applySmokeTestEnvOverrides(
  projectPath: string,
  port: number,
): void {
  const examplePath = getEnvExamplePath(projectPath);
  if (!examplePath) return;
  ensureEnvFromExample(projectPath);
  const envPath = path.join(projectPath, ".env");
  if (!fs.existsSync(envPath)) return;

  const vars = readEnvFile(envPath);
  let example: string;
  try {
    example = fs.readFileSync(examplePath, "utf-8");
  } catch {
    return;
  }

  const keysFromExample = new Set<string>();
  for (const line of example.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const eq = trimmed.indexOf("=");
    const key = trimmed.slice(0, eq).trim();
    if (key) keysFromExample.add(key);
  }

  const sqlite = prismaUsesSqliteSync(projectPath);
  let changed = false;

  for (const key of keysFromExample) {
    const cur = vars[key];
    const empty = cur === undefined || cur.trim() === "";
    const bad = empty || looksLikePlaceholder(cur);
    if (!bad) continue;

    let v: string;
    if (shouldAutoGenerate(key)) {
      v = generateSecretValue(key);
    } else if (
      shouldSetLocalhost(key) ||
      /_URL$|_URI$|WEBHOOK_URL/i.test(key)
    ) {
      v = `http://127.0.0.1:${port}`;
    } else if (key === "DATABASE_URL") {
      v = sqlite
        ? "file:./dev.db"
        : "postgresql://postgres:postgres@127.0.0.1:5432/postgres";
    } else if (/STRIPE_SECRET/i.test(key)) {
      v = "sk_test_00000000000000000000000000000000000000000000";
    } else if (/STRIPE.*PUBLISH|PUBLISHABLE|STRIPE_PK/i.test(key)) {
      v = "pk_test_00000000000000000000000000000000000000000000";
    } else if (/SUPABASE_ANON|SERVICE_ROLE|SUPABASE_KEY/i.test(key)) {
      v = crypto.randomBytes(48).toString("base64");
    } else if (/SUPABASE_URL|VERCEL_URL/i.test(key)) {
      v = `http://127.0.0.1:${port}`;
    } else if (/EMAIL|SMTP|FROM_|RESEND|SENDGRID|MAILGUN/i.test(key)) {
      v = "runmyrepo_smoke@invalid.local";
    } else if (key === "NODE_ENV") {
      v = "development";
    } else if (/^NEXT_PUBLIC_/i.test(key) && /URL|URI|HOST/i.test(key)) {
      v = `http://127.0.0.1:${port}`;
    } else if (isLikelyExternalServiceKey(key)) {
      v = `runmyrepo_smoke_${key}`;
    } else {
      v = `runmyrepo_smoke`;
    }

    vars[key] = v;
    changed = true;
  }

  if (changed) {
    writeEnvFile(envPath, vars);
  }
}
