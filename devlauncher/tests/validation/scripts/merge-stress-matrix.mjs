/**
 * Assembles stress-matrix fragments into repos-matrix.json (exactly 100 rows).
 * Run: node devlauncher/tests/validation/scripts/merge-stress-matrix.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, "stress-matrix-data");

const parts = [
  "01-node-web.json",
  "02-node-desktop.json",
  "03-python.json",
  "04-java.json",
  "05-go.json",
  "06-rust.json",
  "07-dotnet.json",
  "08-ruby.json",
  "09-php.json",
  "10-flutter.json",
  "11-docker.json",
  "12-library.json",
  "13-edge.json",
];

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
    "flutter-samples",
    "flutter-gallery",
    "tauri",
    "symfony-demo",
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
    "elk",
    "epic-stack",
    "vite-electron-builder",
  ]);
  if (large.has(slug)) return "large";
  if (medium.has(slug)) return "medium";
  return "small";
}

function ecosystemFor(row) {
  const t = row.tier ?? "";
  if (t.startsWith("D-node-web") || t.startsWith("D-readme")) return "node";
  if (t.startsWith("D-node-desktop")) return "node";
  if (t.startsWith("D-python")) return "python";
  if (t.startsWith("D-java")) return "java";
  if (t.startsWith("D-go")) return "go";
  if (t.startsWith("D-rust")) return "rust";
  if (t.startsWith("D-dotnet")) return "dotnet";
  if (t.startsWith("D-ruby")) return "ruby";
  if (t.startsWith("D-php")) return "php";
  if (t.startsWith("D-flutter")) return "flutter";
  if (t.startsWith("D-docker")) return "docker";
  if (t.startsWith("D-library")) return "library";
  if (t.startsWith("D-edge")) return "edge";
  return "unknown";
}

const rows = [];
for (const name of parts) {
  const p = path.join(dataDir, name);
  const chunk = JSON.parse(fs.readFileSync(p, "utf8"));
  if (!Array.isArray(chunk)) throw new Error(`${name} must be an array`);
  rows.push(...chunk);
}

if (rows.length !== 100) {
  throw new Error(`Expected 100 repos, got ${rows.length}`);
}

const seen = new Set();
for (const row of rows) {
  if (!row.slug || !row.url) throw new Error("Every row needs slug + url");
  if (seen.has(row.slug)) throw new Error(`Duplicate slug: ${row.slug}`);
  seen.add(row.slug);
  row.ecosystem = ecosystemFor(row);
  row.sizeHint = sizeHintFor(row);
}

const out = path.join(__dirname, "..", "repos-matrix.json");
fs.writeFileSync(out, `${JSON.stringify(rows, null, 2)}\n`, "utf8");
console.log(`Wrote ${rows.length} rows → ${out}`);
