import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface TestRepo {
  url: string;
  slug: string;
  tier: string;
  expectedFramework?: string;
  expectedClassification: "app" | "library" | "monorepo" | "static" | "unknown";
  shouldLaunch: boolean;
  /**
   * The "it-just-works" launch-day cohort: repos that not only reach a live
   * dev server but also return an HTTP 2xx on first page load without any
   * extra configuration (no DB, no API keys, no manual env setup). These are
   * the showcase candidates for marketing copy — distinct from `shouldLaunch`
   * repos that hit HTTP 500 because they legitimately need secrets we cannot
   * bootstrap for them.
   */
  showcase?: boolean;
  expectedPort?: number;
  packageManager?: "npm" | "pnpm" | "yarn" | "bun";
  needsPrisma?: boolean;
  needsEnvSetup?: boolean;
  needsDocker?: boolean;
  /**
   * Detector ecosystem for stress reporting (matrix metadata; not used by worker logic).
   * @example "node" | "python" | "java" | "go" | "rust" | "dotnet" | "ruby" | "php" | "flutter" | "docker" | "library" | "edge"
   */
  ecosystem?: string;
  /** Rough clone/install weight class for stress reporting. */
  sizeHint?: "small" | "medium" | "large";
  /**
   * Optional override when matrix wants a specific validation verifier path
   * (usually inferred from detection + `inferLaunchRuntimeMode`).
   */
  runtimeModeHint?: "http" | "process" | "task";
  notes: string;
}

/** Full validation matrix (100 repos). Source: `repos-matrix.json`. */
export const REPOS: TestRepo[] = JSON.parse(
  readFileSync(join(__dirname, "repos-matrix.json"), "utf8"),
) as TestRepo[];
