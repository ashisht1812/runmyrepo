/**
 * One-shot: align `shouldLaunch` with what the harness can honestly verify.
 * Run: node scripts/apply-shouldlaunch-flags.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const matrixPath = path.join(__dirname, "..", "repos-matrix.json");

/** slug -> { shouldLaunch, notes } */
const patches = {
  "vite-react-ts-template": {
    shouldLaunch: false,
    notes:
      "Vite monorepo subdirectory; workspace:* deps need full repo install. Detection/classification only.",
  },
  "grunge-stack": {
    shouldLaunch: false,
    notes:
      "Remix + Architect sandbox; not runnable in automated HTTP smoke without arc CLI.",
  },
  "shadcn-svelte": {
    shouldLaunch: false,
    notes: "Large pnpm monorepo; classification / setup validation only.",
  },
  "nitro": {
    shouldLaunch: false,
    notes: "Nitro framework source monorepo; not a single dev-app root.",
  },
  "web-check": {
    shouldLaunch: false,
    notes:
      "Yarn dev script uses Unix-only shell syntax on Windows; see LIMITATIONS.md.",
  },
  "starlight": {
    shouldLaunch: false,
    notes: "Astro Starlight monorepo; install/build scope beyond smoke dev.",
  },
  "daisyui": {
    shouldLaunch: false,
    notes: "Tailwind component library monorepo; classification only.",
  },
  "fastapi-template": {
    shouldLaunch: false,
    notes: "Full-stack template expecting Docker + Postgres; not a single-command smoke app.",
  },
  "gradio-hello": {
    shouldLaunch: false,
    notes: "Gradio demo subfolder in upstream monorepo; not clone-root runnable.",
  },
  "cookiecutter-django": {
    shouldLaunch: false,
    notes: "Cookiecutter template, not a runnable Django project out of the box.",
  },
  "reflex": {
    shouldLaunch: false,
    notes: "Reflex framework source monorepo; classification mismatch expected vs app.",
  },
  "system-design-primer": {
    shouldLaunch: false,
    notes: "Documentation repo; no runnable web app.",
  },
  "quarkus-quickstarts": {
    shouldLaunch: false,
    notes: "Many separate examples; not one dev root.",
  },
  "micronaut-core": {
    shouldLaunch: false,
    notes: "Framework source monorepo.",
  },
  "java-design-patterns": {
    shouldLaunch: false,
    notes: "Sample collection; not a single runnable product app.",
  },
  "gin-examples": {
    shouldLaunch: false,
    notes: "Example snippets monorepo; not one app at clone root.",
  },
  "fiber-recipes": {
    shouldLaunch: false,
    notes: "Fiber examples monorepo; requires picking a subfolder + Go toolchain.",
  },
  "echo": {
    shouldLaunch: false,
    notes: "Echo framework source; library/framework repo.",
  },
  "chi": {
    shouldLaunch: false,
    notes: "Chi router library; no standalone app at root.",
  },
  "mattermost": {
    shouldLaunch: false,
    notes: "Large Go/RN monorepo; needs Docker + many services for full dev.",
  },
  "nickel-rs": {
    shouldLaunch: false,
    notes: "Rust library crate; no binary target at root.",
  },
  "axum": {
    shouldLaunch: false,
    notes: "Axum framework source monorepo.",
  },
  "rust-mustache": {
    shouldLaunch: false,
    notes: "Rust library crate.",
  },
  "aspnetcore": {
    shouldLaunch: false,
    notes: "ASP.NET Core source; enormous repo, not a smoke app.",
  },
  "clean-architecture": {
    shouldLaunch: false,
    notes: "Template expects SQL Server/Docker; not guaranteed on a dev laptop.",
  },
  "ardalis-clean-arch": {
    shouldLaunch: false,
    notes: ".NET template; dotnet workload/restore quirks common in CI smoke.",
  },
  "laravel": {
    shouldLaunch: false,
    notes: "Requires PHP + Composer + extensions; not installed by the worker.",
  },
  "forem": {
    shouldLaunch: false,
    notes: "Ruby + Postgres + Redis; Docker-oriented dev environment.",
  },
  "discourse": {
    shouldLaunch: false,
    notes: "Ruby monolith + many services; Docker-oriented.",
  },
  "mastodon": {
    shouldLaunch: false,
    notes: "Ruby + Postgres + Redis + Node; Docker-oriented.",
  },
  "bagisto": {
    shouldLaunch: false,
    notes: "Laravel e-commerce; PHP + MySQL stack not assumed in smoke.",
  },
  "n8n": {
    shouldLaunch: false,
    notes: "Large monorepo; dev server expectations vary; Docker often required.",
  },
  "appwrite": {
    shouldLaunch: false,
    notes: "BaaS monorepo; Docker/services expected for real dev.",
  },
  "supabase": {
    shouldLaunch: false,
    notes: "Monorepo + local stack expects Docker and heavy bootstrap.",
  },
  "maybe": {
    shouldLaunch: false,
    notes: "Docker Compose driven app; not a single npm dev smoke.",
  },
  "cal-com": {
    shouldLaunch: false,
    notes: "Large monorepo; Postgres/env heavy; not reliable in unattended smoke.",
  },
  express: {
    shouldLaunch: false,
    notes: "Express framework source; library monorepo.",
  },
  fastify: {
    shouldLaunch: false,
    notes: "Fastify framework source; library monorepo.",
  },
  hono: {
    shouldLaunch: false,
    notes: "Hono framework source; tests/turbo targets, not a simple dev app.",
  },
  flask: {
    shouldLaunch: false,
    notes: "Flask framework source; library repo.",
  },
  django: {
    shouldLaunch: false,
    notes: "Django framework source; library monorepo.",
  },
  react: {
    shouldLaunch: false,
    notes: "React source monorepo; not a single Vite/Next smoke app.",
  },
  nextjs: {
    shouldLaunch: false,
    notes: "Next.js source monorepo; turbo/monorepo dev, not smoke-sized.",
  },
  "svelte-kit": {
    shouldLaunch: false,
    notes: "SvelteKit source monorepo.",
  },
  astro: {
    shouldLaunch: false,
    notes: "Astro source monorepo.",
  },
  remix: {
    shouldLaunch: false,
    notes: "Remix source monorepo.",
  },
  "fake-repo": {
    shouldLaunch: false,
    notes: "Negative test: invalid URL; must fail clone cleanly.",
  },
  "sb-admin-2": {
    shouldLaunch: false,
    notes: "Static/Bootstrap theme; no Node dev server in upstream layout.",
  },
  "github-readme-stats": {
    shouldLaunch: false,
    notes: "Serverless/API demo; not a classic local HTTP app smoke.",
  },
  awesome: {
    shouldLaunch: false,
    notes: "Curated list repo; no runnable app.",
  },
  "public-apis": {
    shouldLaunch: false,
    notes: "Documentation dataset; validation scripts only.",
  },
  "book-of-secret-knowledge": {
    shouldLaunch: false,
    notes: "Resource list; not a code project.",
  },
  "project-based-learning": {
    shouldLaunch: false,
    notes: "Tutorial index; no single app.",
  },
  dub: {
    shouldLaunch: false,
    notes: "Large production monorepo; not a minimal smoke app.",
  },
  qwik: {
    shouldLaunch: false,
    notes: "Qwik framework source monorepo.",
  },
  "create-t3-app": {
    shouldLaunch: false,
    notes: "CLI/meta repo; not a runnable web app at clone root.",
  },
  bun: {
    shouldLaunch: false,
    notes: "Bun runtime source; enormous monorepo.",
  },
  opencut: {
    shouldLaunch: false,
    notes: "Bun/Turbo monorepo; apps need env (DB, auth). Analysis-only.",
  },
  shotcut: {
    shouldLaunch: false,
    notes: "Native C++/Qt app; not a web dev server smoke.",
  },
  "langchain-ai": {
    shouldLaunch: false,
    notes: "Python monorepo; not a single-command web smoke at root.",
  },
  vimax: {
    shouldLaunch: false,
    notes: "Research pipeline; API keys and uv workflows; process/http smoke unreliable.",
  },
  nextra: {
    shouldLaunch: false,
    notes: "Monorepo: requires workspace builds/filters per upstream README for docs app.",
  },
  "shadcn-table": {
    shouldLaunch: false,
    notes: "Complex Drizzle/DB setup; flaky in unattended smoke — classify + README only.",
  },
};

const data = JSON.parse(fs.readFileSync(matrixPath, "utf8"));
let n = 0;
for (const row of data) {
  const patch = patches[row.slug];
  if (patch) {
    Object.assign(row, patch);
    n++;
  }
}
fs.writeFileSync(matrixPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
console.log(`Updated ${n} matrix rows. Total ${data.length}.`);
const t = data.filter((r) => r.shouldLaunch).length;
const f = data.filter((r) => !r.shouldLaunch).length;
console.log({ shouldLaunchTrue: t, shouldLaunchFalse: f });
