/**
 * Pure path mapping for the agent-setup apply flow (no fs / no electron imports
 * so it unit-tests headless). Maps a detected installable to where it installs
 * in the matching agent host's user directory.
 */

import path from "node:path";

/** File-copyable installable kinds (host assets that live as files/folders). */
export const INSTALLABLE_KINDS = new Set(["skill", "agent", "command"]);

export interface InstallTarget {
  /** Source path relative to the repo root. */
  srcRel: string;
  /** Absolute destination path in the user's agent host directory. */
  dest: string;
  /** True for skills (copy whole directory); false for single-file assets. */
  isDir: boolean;
}

/**
 * Skills install to `<userSkillPath>/<folder>`; agents/commands to the sibling
 * `agents/` / `commands/` dirs. Returns null for kinds we don't file-install or
 * when the source folder name can't be determined.
 */
export function resolveInstallTarget(
  kind: string,
  filePath: string,
  directoryPath: string,
  userSkillPath: string,
): InstallTarget | null {
  const hostDir = path.dirname(userSkillPath);
  if (kind === "skill") {
    if (!directoryPath || directoryPath === ".") return null;
    return {
      srcRel: directoryPath,
      dest: path.join(userSkillPath, path.basename(directoryPath)),
      isDir: true,
    };
  }
  if (kind === "agent" || kind === "command") {
    const sub = kind === "agent" ? "agents" : "commands";
    return {
      srcRel: filePath,
      dest: path.join(hostDir, sub, path.basename(filePath)),
      isDir: false,
    };
  }
  return null;
}
