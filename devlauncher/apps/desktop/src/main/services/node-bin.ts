import { execSync } from "node:child_process";
import path from "node:path";

export function getRealNodeBinDir(projectPath?: string): string {
  const cwd = projectPath ? path.resolve(projectPath) : undefined;
  const baseEnv: NodeJS.ProcessEnv = cwd
    ? { ...process.env, PWD: cwd }
    : { ...process.env };
  try {
    const nodeOutput = execSync('node -e "console.log(process.execPath)"', {
      cwd,
      encoding: "utf-8",
      timeout: 5000,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "ignore"],
      env: baseEnv,
    }).trim();
    if (nodeOutput) return path.dirname(nodeOutput);
  } catch {
    // continue fallback
  }
  try {
    const which = execSync(
      process.platform === "win32" ? "where.exe node" : "which node",
      {
        cwd,
        encoding: "utf-8",
        timeout: 5000,
        shell: process.platform === "win32",
        stdio: ["ignore", "pipe", "ignore"],
        env: baseEnv,
      },
    )
      .trim()
      .split(/\r?\n/)[0];
    if (which) return path.dirname(which);
  } catch {
    // no-op
  }
  return "";
}
