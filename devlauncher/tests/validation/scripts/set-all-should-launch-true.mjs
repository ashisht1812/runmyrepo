import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const p = path.join(__dirname, "..", "repos-matrix.json");
const j = JSON.parse(fs.readFileSync(p, "utf8"));
for (const row of j) row.shouldLaunch = true;
fs.writeFileSync(p, JSON.stringify(j, null, 2) + "\n", "utf8");
const raw = fs.readFileSync(p, "utf8");
const bad = raw.includes('"shouldLaunch": false');
console.log("rows", j.length, "any false remaining:", bad);
