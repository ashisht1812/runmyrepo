import type { RootCauseHint } from "./log-root-cause.js";

/**
 * User-facing explanations when automation cannot finish: clarify repo vs environment vs RunMyRepo.
 * Used from Electron main and from the renderer so in-app errors match auto-test / IPC messaging.
 */

export const RUNMYREPO_NOT_AT_FAULT =
  "Usually this is about the repo or your machine — not RunMyRepo.";

/** True if this string was already passed through our enrich helpers. */
export function alreadyHasGuidanceFooter(text: string): boolean {
  return text.includes(RUNMYREPO_NOT_AT_FAULT);
}

/**
 * Split an (possibly enriched, possibly raw) error into a short plain headline
 * and the rest for a collapsed "details" view. Keeps failure UI simple: one
 * calm sentence first, technical text on demand.
 */
export function simplifyErrorForDisplay(
  message: string,
  maxHeadline = 160,
): { headline: string; details: string } {
  const plain = (message ?? "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
  const brk = plain.indexOf("\n\n");
  let headline = (brk >= 0 ? plain.slice(0, brk) : plain)
    .replace(/\s+/g, " ")
    .trim();
  let details = brk >= 0 ? plain.slice(brk).trim() : "";
  if (headline.length > maxHeadline) {
    details = details ? `${headline}\n\n${details}` : headline;
    headline = `${headline.slice(0, maxHeadline)}…`;
  }
  return { headline, details };
}

/** Use before showLaunchError / toasts: idempotent wrapper for any error string. */
export function ensureUserFacingError(message: string): string {
  if (message == null || message === "") return message;
  if (alreadyHasGuidanceFooter(message)) return message;
  return enrichGenericUnknownError(message);
}

export function enrichGenericUnknownError(msg: string): string {
  return `${msg}

What to try:
• Open **Logs** (for launch issues) or **Setup** for prerequisites, environment, and installs.
• Run the same command in a terminal from the project folder to see if the behavior matches outside RunMyRepo.

${RUNMYREPO_NOT_AT_FAULT}`;
}

export function enrichProjectLaunchConfigError(detail: string): string {
  return `${detail}

What to do:
• Refresh the project list or restart RunMyRepo if you just imported the project.
• If files were moved or deleted, remove the project from the sidebar and add or clone it again.

${RUNMYREPO_NOT_AT_FAULT}`;
}

export function enrichInvalidGitHubUrl(): string {
  return `Not a valid GitHub URL.

Only GitHub repository URLs are supported right now.

Use a link like \`https://github.com/owner/repo\`.

${RUNMYREPO_NOT_AT_FAULT}`;
}

export function enrichGitPullFailure(message: string): string {
  return `${message}

What to do:
• Open the project folder in a terminal and run \`git pull\` for the full error.
• Conflicts, authentication, or missing remotes are normal Git/repository issues.

${RUNMYREPO_NOT_AT_FAULT}`;
}

export function enrichSetupInstallFailure(message: string): string {
  if (alreadyHasGuidanceFooter(message)) return message;
  const lowered = message.toLowerCase();
  const isDotnetToolchainHint =
    lowered.includes("netsdk1045") ||
    lowered.includes("install a newer .net sdk") ||
    lowered.includes(".net sdk not found") ||
    lowered.includes("dotnet.microsoft.com/download") ||
    /netsdk\d+/.test(lowered);
  const dotnetWhatToDo = isDotnetToolchainHint
    ? `What to do:
• Install the **SDK** version the project needs, then confirm with \`dotnet --list-sdks\` in a new terminal.
• Retry the setup step here, or run \`dotnet restore\` from the project folder.`
    : `What to do:
• Read the error text — often a download/registry timeout, engine mismatch, or permission issue.
• In **Setup**, retry the install step, or run the same install command in a terminal from the project root.
• On Windows, avoid running as Administrator unless the error explicitly mentions permission denied on system folders.`;
  return `${message}

${dotnetWhatToDo}

${RUNMYREPO_NOT_AT_FAULT}`;
}

/**
 * When `dotnet restore` fails because the machine is missing the right SDK / workload,
 * map MSBuild output to a short headline + detail (used by setup automation and UI).
 */
export function explainDotnetRestoreFailure(logOutput: string): {
  headline: string;
  detail: string;
} | null {
  const t = (logOutput || "").replace(/\r/g, "");
  if (!t.trim()) return null;

  if (/NETSDK1045|does not support targeting\s+\.?net/i.test(t)) {
    let ver: string | undefined;
    const m = t.match(/targeting\s+\.?NET\s+([\d.]+)/i);
    if (m) ver = m[1];
    if (!ver) {
      const m2 = t.match(/\bnet(\d+\.\d+)(?:[-.][\w\d.]+)?\b/i);
      if (m2) ver = m2[1];
    }
    const major = ver ? ver.split(".")[0] : "";
    const verPhrase = ver
      ? `This project targets **.NET ${ver}** (for example \`net${ver}-windows\`). `
      : "This project targets a **.NET version newer than your installed SDKs support**. ";
    const sdkHint = major
      ? `Install the **.NET ${major} SDK** (same major version as the project) from https://dotnet.microsoft.com/download .`
      : `Install the **.NET SDK** that matches this project's \`TargetFramework\` from https://dotnet.microsoft.com/download .`;
    return {
      headline: "Install a newer .NET SDK",
      detail: `${verPhrase}Restore failed because the SDK on this machine cannot build that target.\n\n${sdkHint} Open a **new** terminal and run \`dotnet --list-sdks\` to confirm it appears, then click **Retry** here or run \`dotnet restore\` in the project folder.`,
    };
  }

  if (
    /MSB4236/i.test(t) ||
    /The SDK\s+[`'"]Microsoft\.NET\.Sdk[`'"]\s+was specified but could not be found/i.test(
      t,
    ) ||
    /could not resolve sdk/i.test(t)
  ) {
    return {
      headline: ".NET SDK not found",
      detail:
        "The **.NET SDK** is missing or not on PATH (the desktop **runtime** alone is not enough to restore packages).\n\nInstall the SDK from https://dotnet.microsoft.com/download , restart runmyrepo, and verify with \`dotnet --version\` in a terminal.",
    };
  }

  if (/NETSDK1138/i.test(t)) {
    return {
      headline: "Target framework is out of support",
      detail:
        "This project uses a .NET target that your SDK treats as end-of-life. Update the repo's \`TargetFramework\` or install a current .NET SDK from https://dotnet.microsoft.com/download .",
    };
  }

  return null;
}

export function enrichPreviewOrMetaFailure(message: string): string {
  if (alreadyHasGuidanceFooter(message)) return message;
  return `${message}

What to do:
• Check GitHub status, rate limits, and your network. Add a GitHub token in **Settings** if previews often fail.
• Confirm the repository exists and is public (or accessible with your credentials).

${RUNMYREPO_NOT_AT_FAULT}`;
}

export function enrichCloneFailureMessage(friendlyPrimary: string): string {
  if (alreadyHasGuidanceFooter(friendlyPrimary)) return friendlyPrimary;
  return `${friendlyPrimary}

What you can do:
• Confirm **Git** is installed locally by running \`git --version\`.
• Confirm the GitHub URL is correct and the repo is **public** (or use a token for private repos).
• Check your internet connection and VPN / proxy if GitHub is unreachable.
• If the folder already exists on disk, open the existing project from the sidebar instead of cloning again.

${RUNMYREPO_NOT_AT_FAULT}`;
}

function blockReasonLooksEnvRelated(blockReason: string): boolean {
  const r = blockReason.toLowerCase();
  if (r.includes(".env")) return true;
  if (/\benvironment\b/.test(r)) return true;
  if (/\benv\s+file\b/.test(r) || /\benv\s+vars?\b/.test(r)) return true;
  if (/\bmissing\b.*\b(api|key|secret)\b/.test(r)) return true;
  return false;
}

export function enrichSetupBlockedLaunchError(blockReason: string): string {
  if (alreadyHasGuidanceFooter(blockReason)) return blockReason;
  const r = blockReason.toLowerCase();
  let specific = "";
  if (blockReasonLooksEnvRelated(blockReason)) {
    specific =
      "\n• **Environment:** Open **Setup** → Environment. Copy `.env.example` to `.env` if needed, fill missing keys, then Run again. Some keys need real API keys from the service (Stripe, etc.).";
  } else if (r.includes("dependenc")) {
    specific =
      "\n• **Dependencies:** Open **Setup** and run the install step for this stack (npm/pnpm/yarn), then try Run again.";
  } else if (r.includes("prerequisite")) {
    specific =
      "\n• **Prerequisites:** Open **Setup** and install or fix the listed tool (Node version, pnpm/yarn, etc.).";
  } else {
    specific =
      "\n• Open **Setup** and work through any items that are not green, then try **Run** again.";
  }

  return `${blockReason}

RunMyRepo will not start the dev server until setup checks pass.${specific}

${RUNMYREPO_NOT_AT_FAULT}`;
}

export function enrichLaunchProbeTimeoutMessage(probeSeconds: number): string {
  return `No server responded within ${probeSeconds}s (automatic health check).

What often causes this (project or machine):
• **Still compiling** — large monorepos (Turborepo/Nx) can take several minutes on first run. Check **Logs** for "ready" or a localhost URL, then try **Run** again or open that URL manually.
• **Wrong port** — the app may be on a port we did not probe. Read the log output for \`localhost:PORT\` or \`http://127.0.0.1:PORT\`.
• **Missing services** — database, Redis, or Docker services the README expects. Start them locally or use Docker Compose as the project documents.
• **Invalid .env** — the process may have crashed; check **Logs** for "env", "Error", or "EADDRINUSE".

RunMyRepo stopped the child process after the timeout so a stuck or silent failure does not run in the background.

${RUNMYREPO_NOT_AT_FAULT}`;
}

export function enrichProcessExitedMessage(code: number | null): string {
  const c = code ?? "unknown";
  return `The dev process exited with code ${c}.

What to do:
• Open **Logs** for this run and scroll for the first clear error (missing module, invalid env, database connection, etc.).
• Compare with the repo **README** / **.env.example** for required steps.
• If the app needs a database, create it or run Docker Compose as documented.

${RUNMYREPO_NOT_AT_FAULT}`;
}

/** Session / instance lastError when logs match a known pattern (DB, proxy upstream, etc.). */
export function enrichCrashWithRootCause(hint: RootCauseHint): string {
  return `${hint.headline}

${hint.suggestion}

${RUNMYREPO_NOT_AT_FAULT}`;
}

/** One line for compact crash toasts (full detail is in Logs). */
export function shortCrashExitHint(): string {
  return "Usually a missing dependency, invalid .env, or database — open Logs for the real error.";
}

export function enrichSpawnLaunchFailureMessage(shortReason: string): string {
  if (alreadyHasGuidanceFooter(shortReason)) return shortReason;
  return `${shortReason}

What to do:
• Confirm **Node.js** is installed and \`node -v\` works in the same environment you use to start RunMyRepo.
• On Windows, ensure **pnpm / yarn / npm** shims exist (Corepack: \`corepack enable\`).

${RUNMYREPO_NOT_AT_FAULT}`;
}

export function enrichProjectPathMissingError(cwd: string): string {
  return `Project folder does not exist or is not accessible:
${cwd}

The folder may have been moved or deleted. Remove the project from the list and re-clone or re-add it from disk.

${RUNMYREPO_NOT_AT_FAULT}`;
}

export function buildAutoTestFailurePlaybook(input: {
  url: string;
  phase: string;
  error: string;
}): string {
  const { url, phase, error } = input;
  const e = error.toLowerCase();
  const lines: string[] = [
    `### ${url}`,
    "",
    `**Failed phase:** \`${phase}\``,
    "",
    "**What RunMyRepo reported:**",
    "",
    "```text",
    error.slice(0, 2000),
    "```",
    "",
  ];

  lines.push("**Likely cause & what to do manually:**", "");

  if (
    e.includes("repository not found") ||
    e.includes("not accessible") ||
    e.includes("private")
  ) {
    lines.push(
      "- The **repository** may be private, renamed, or deleted. Verify in a browser; use a token for private clones.",
      "- RunMyRepo only automates access Git allows from your machine.",
    );
  } else if (e.includes("per-repo timeout")) {
    lines.push(
      "- The **combined** clone + install + launch step exceeded the auto-test time budget.",
      "- Try the same URL in the app UI with more patience, or a faster network / SSD.",
      "- Huge monorepos may need a longer wait on first `pnpm install` / `turbo` compile.",
    );
  } else if (
    e.includes("no server responded") ||
    e.includes("instance ended as failed")
  ) {
    lines.push(
      "- **Launch / health check:** The dev server did not respond on an expected port in time.",
      "- Open the project in RunMyRepo, run **Logs**, find the printed `localhost` port, open it in a browser.",
      "- Ensure **.env** and any local DB/Docker steps from the README are done.",
    );
  } else if (
    e.includes("env") ||
    e.includes(".env") ||
    e.includes("environment variable")
  ) {
    lines.push(
      "- **Environment:** Copy `.env.example` → `.env` and fill values. Some templates require real API keys or URLs that pass their Zod/schema checks.",
      "- RunMyRepo can pre-fill smoke values in **auto-test** only; the full app UI follows the same rules as running locally by hand.",
    );
  } else if (e.includes("not in path") || e.includes("pnpm installed but")) {
    lines.push(
      "- **Toolchain:** Enable **Corepack** (`corepack enable`) or install **pnpm** globally so the same shell RunMyRepo uses can find it.",
      "- Restart the terminal after changing PATH on Windows.",
    );
  } else if (
    e.includes("missing required") ||
    e.includes("after smoke-test fill")
  ) {
    lines.push(
      "- **Strict env validation:** This repo rejects placeholder values. Add real or schema-valid dummy values per the project's docs.",
    );
  } else {
    lines.push(
      "- Compare the error above with the repo **README** and **Issues** on GitHub.",
      "- Run the documented `dev` command in a normal terminal from the same folder to see the same behavior outside RunMyRepo.",
    );
  }

  lines.push(
    "",
    "**About RunMyRepo:**",
    `Failures in this report are almost always **project configuration, secrets, or environment** — not proof that the desktop app is broken. If the same repo runs with \`pnpm dev\` in a terminal but not here, report that with logs so we can improve detection.`,
    "",
    "---",
    "",
  );

  return lines.join("\n");
}
