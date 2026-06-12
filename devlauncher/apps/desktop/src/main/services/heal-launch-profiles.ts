/**
 * When a project has zero saved launch profiles (e.g. older detection or edge cases),
 * re-run `detect()` once and persist profiles so users are not stuck on "no command saved".
 */
import fs from "node:fs";
import { hashProject } from "../infra/hash-project.js";
import { logger } from "../infra/logger.js";
import { detect } from "./detector-service.js";
import { mergeReadmeLaunchProfileInserts } from "./readme-launch-merge.js";
import { parseReadmeSetupSection } from "./setup-analysis-service.js";
import {
  getProject,
  listLaunchProfiles,
  saveLaunchProfiles,
  upsertProject,
  type LaunchProfileInsert,
} from "./inventory-service.js";

export async function healEmptyLaunchProfiles(
  projectId: string,
): Promise<boolean> {
  const proj = getProject(projectId);
  if (!proj?.path || !fs.existsSync(proj.path)) return false;
  if (listLaunchProfiles(projectId).length > 0) return false;

  const result = await detect(proj.path);
  if (!result?.suggestedLaunchProfiles?.length) return false;

  const detectedPort =
    result.suggestedLaunchProfiles[0]?.expectedPorts[0] ?? null;
  const detectedUrl =
    result.suggestedLaunchProfiles[0]?.expectedUrls[0] ?? null;

  upsertProject({
    name: proj.name,
    path: proj.path,
    rootPath: proj.rootPath,
    projectHash: hashProject(proj.path),
    type: result.type,
    framework: result.framework,
    language: result.language,
    configSource: "detected",
    detectedPort,
    detectedUrl,
    sizeBytes: proj.sizeBytes ?? null,
    githubUrl: proj.githubUrl ?? null,
  });

  const baseProfiles: LaunchProfileInsert[] =
    result.suggestedLaunchProfiles.map((p) => ({
      projectId,
      name: p.name,
      kind: p.kind,
      command: p.command,
      args: p.args,
      exePath: p.exePath,
      workingDirectory: p.workingDirectory ?? ".",
      env: p.env ?? {},
      expectedPorts: p.expectedPorts ?? [],
      expectedUrls: p.expectedUrls ?? [],
      isDefault: p.isDefault ?? false,
      source: "detected",
    }));

  const readme = await parseReadmeSetupSection(proj.path);
  const profiles = mergeReadmeLaunchProfileInserts(
    projectId,
    baseProfiles,
    readme,
  );
  saveLaunchProfiles(projectId, profiles);
  logger.info(
    "[LAUNCH-HEAL] filled empty launch profiles project=%s count=%s",
    projectId,
    profiles.length,
  );
  return true;
}
