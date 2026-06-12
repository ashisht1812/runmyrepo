/**
 * Pluggable project detectors.
 */

import type { Detector } from "@devlauncher/shared";
import { nodeDetector } from "./node-detector.js";
import { flutterDetector } from "./flutter-detector.js";
import { pythonDetector } from "./python-detector.js";
import { dotnetDetector } from "./dotnet-detector.js";
import { javaDetector } from "./java-detector.js";
import { goDetector } from "./go-detector.js";
import { rustDetector } from "./rust-detector.js";
import { rubyDetector } from "./ruby-detector.js";
import { phpDetector } from "./php-detector.js";
import { dockerDetector } from "./docker-detector.js";

export type {
  Detector,
  FileSignature,
  DetectorResult,
  SuggestedLaunchProfile,
} from "@devlauncher/shared";

export {
  analyzeReadmeNodeLibraryCrosscheck,
  README_NODE_LIBRARY_CROSSCHECK_NOTE,
} from "./readme-node-crosscheck.js";
export type { ReadmeNodeLibraryCrosscheck } from "./readme-node-crosscheck.js";
export { pythonScriptFallbackProfiles } from "./python-detector.js";

/**
 * Registry of detectors. Order matters: first match wins.
 * See `devlauncher/docs/DETECTORS.md` for the full spec (root signals, examples, scan behavior).
 */
export const detectors: Detector[] = [
  nodeDetector,
  flutterDetector,
  pythonDetector,
  javaDetector,
  goDetector,
  rustDetector,
  dotnetDetector,
  rubyDetector,
  phpDetector,
  dockerDetector,
];
