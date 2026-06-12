import fs from "node:fs";
import path from "node:path";
import { logger } from "../infra/logger.js";

const ENV_LISTEN_SNIPPET = "process.env.CALCOM_API_PROXY_PORT";
const HARDCODED_LISTEN_RE = /http\.createServer\(app\)\.listen\(\s*\d+\s*\)/;

/**
 * Cal.com's api-proxy uses a hard-coded listen(<port>), so runmyrepo's PORT and retries never helped.
 * Idempotently rewrite to CALCOM_API_PROXY_PORT (we inject a free port in process-service).
 */
export function patchCalcomApiProxyListenIfNeeded(repoRoot: string): {
  usesEnvPort: boolean;
} {
  const file = path.join(repoRoot, "apps", "api", "index.js");
  if (!fs.existsSync(file)) return { usesEnvPort: false };
  let src: string;
  try {
    src = fs.readFileSync(file, "utf8");
  } catch {
    return { usesEnvPort: false };
  }
  if (!src.includes("createProxyMiddleware")) return { usesEnvPort: false };
  if (src.includes(ENV_LISTEN_SNIPPET)) return { usesEnvPort: true };
  if (!HARDCODED_LISTEN_RE.test(src)) return { usesEnvPort: false };
  try {
    src = src.replace(
      HARDCODED_LISTEN_RE,
      "http.createServer(app).listen(Number(process.env.CALCOM_API_PROXY_PORT || 3002))",
    );
    fs.writeFileSync(file, src, "utf8");
    logger.info(
      "patched Cal.com apps/api/index.js to use CALCOM_API_PROXY_PORT (was hard-coded)",
      file,
    );
    return { usesEnvPort: true };
  } catch (e) {
    logger.warn("Cal.com api-proxy patch failed", file, e);
    return { usesEnvPort: false };
  }
}
