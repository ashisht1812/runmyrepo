/**
 * One-shot helper: add ecosystem + sizeHint to repos-matrix.json rows.
 * Run from repo root: node devlauncher/tests/validation/scripts/annotate-matrix-ecosystem.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const matrixPath = path.join(__dirname, "..", "repos-matrix.json");

function ecosystemFor(row) {
  const t = row.tier ?? "";
  const slug = row.slug ?? "";
  if (slug === "fake-repo" || slug === "awesome") return "edge";
  if (t.startsWith("T1-simple") || t.startsWith("T2-frameworks")) return "node";
  if (t.startsWith("T3-python")) return "python";
  if (t.startsWith("T4-java")) return "java";
  if (t.startsWith("T5-go")) return "go";
  if (t.startsWith("T6-rust")) return "rust";
  if (t.startsWith("T7-dotnet")) return "dotnet";
  if (t.startsWith("T8-ruby-php")) {
    if (/laravel|bagisto|php/i.test(row.notes ?? "")) return "php";
    if (/rails|ruby|discourse|mastodon|forem/i.test(row.notes ?? ""))
      return "ruby";
    return "ruby-php";
  }
  if (t.startsWith("T9-docker")) return "docker";
  if (t.startsWith("T10-libraries")) return "library";
  if (t.startsWith("T11-edge")) return "edge";
  if (t.startsWith("T12-readme")) return "node";
  if (t.startsWith("T13-bun")) return "node";
  if (t.startsWith("T13-native")) return "native";
  return "unknown";
}

function sizeHintFor(row) {
  const slug = row.slug ?? "";
  const large = new Set([
    "nextjs",
    "react",
    "astro",
    "remix",
    "svelte-kit",
    "aspnetcore",
    "supabase",
    "cal-com",
    "mattermost",
    "mastodon",
    "discourse",
    "bun",
    "n8n",
    "appwrite",
  ]);
  const medium = new Set([
    "commerce",
    "next-enterprise",
    "next-js-boilerplate",
    "taxonomy",
    "platforms",
    "maybe",
    "django",
    "mui-material-ui",
  ]);
  if (large.has(slug)) return "large";
  if (medium.has(slug)) return "medium";
  return "small";
}

const raw = fs.readFileSync(matrixPath, "utf8");
const rows = JSON.parse(raw);
for (const row of rows) {
  row.ecosystem = ecosystemFor(row);
  row.sizeHint = sizeHintFor(row);
}
fs.writeFileSync(matrixPath, `${JSON.stringify(rows, null, 2)}\n`, "utf8");
console.log(`Annotated ${rows.length} rows → ${matrixPath}`);
