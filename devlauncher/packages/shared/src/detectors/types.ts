import type { ProjectType } from '../models/project.js';
import type { LaunchProfile } from '../models/launch-profile.js';

/** File signature: lightweight precomputed info for detectors */
export interface FileSignature {
  hasPackageJson: boolean;
  hasPnpmLock: boolean;
  hasYarnLock: boolean;
  hasPackageLock: boolean;
  /** bun.lock (text, Bun 1.2+) or bun.lockb (binary) */
  hasBunLock: boolean;
  hasPyprojectToml: boolean;
  hasRequirementsTxt: boolean;
  hasPipfile: boolean;
  hasManagePy: boolean;
  /** Flutter / Dart app manifest */
  hasPubspecYaml: boolean;
  hasSln: boolean;
  hasCsproj: boolean;
  hasGit: boolean;
  hasPomXml: boolean;
  hasBuildGradle: boolean;
  hasBuildGradleKts: boolean;
  hasGradlew: boolean;
  hasGoMod: boolean;
  hasCargoToml: boolean;
  hasGemfile: boolean;
  hasRakefile: boolean;
  hasComposerJson: boolean;
  hasArtisan: boolean;
  hasDockerCompose: boolean;
  hasRoutesRb: boolean;
  /** Paths to key files relative to folder */
  keyFiles: string[];
}

/** Suggested launch profile from a detector (before persistence) */
export interface SuggestedLaunchProfile {
  name: string;
  kind: LaunchProfile['kind'];
  command: string | null;
  args: string[];
  exePath: string | null;
  workingDirectory: string;
  env: Record<string, string>;
  expectedPorts: number[];
  expectedUrls: string[];
  isDefault: boolean;
}

/** Result from a single detector */
export interface DetectorResult {
  type: ProjectType;
  framework: string | null;
  language: string | null;
  confidence: number;
  suggestedLaunchProfiles: SuggestedLaunchProfile[];
  metadata: Record<string, unknown>;
}

/** Detector function signature */
export type Detector = (params: {
  folderPath: string;
  signature: FileSignature;
  readFile: (relativePath: string) => Promise<string | null>;
}) => Promise<DetectorResult | null>;
