/**
 * Machine-readable autorun failure classification for telemetry, UI, and harness reporting.
 */

export type AutorunStage =
  | "clone"
  | "detect"
  | "setup"
  | "launch"
  | "runtime";

export type FailureTaxonomyCode =
  | "CLONE_FAILURE"
  | "ROOT_DETECTION_FAILURE"
  | "PROJECT_CLASSIFICATION_FAILURE"
  | "BLOCKER_FALSE_POSITIVE"
  | "BLOCKER_FALSE_NEGATIVE"
  | "DEP_INSTALL_FAILURE"
  | "ENV_SETUP_FAILURE"
  | "LAUNCH_PROFILE_BAD_DEFAULT"
  | "PROCESS_START_FAILURE"
  | "PORT_DETECTION_FAILURE"
  | "PARTIAL_RUN_POSSIBLE_BUT_BLOCKED"
  | "RUNTIME_READY_NOT_DETECTED"
  | "UNKNOWN";

export type RunDiagnostics = {
  stage: AutorunStage;
  taxonomyCode: FailureTaxonomyCode;
  /** Short technical hint for logs */
  rootCauseHint?: string;
  /** Commands / profiles tried */
  attempts?: string[];
  /** User-facing next step */
  nextAction?: string;
  /** True when the app might still start if a non-critical blocker were ignored */
  isPartialRunAllowed?: boolean;
};

export function diagnosticsFromMessage(params: {
  stage: AutorunStage;
  taxonomyCode: FailureTaxonomyCode;
  message: string;
  attempts?: string[];
  nextAction?: string;
  isPartialRunAllowed?: boolean;
}): RunDiagnostics {
  return {
    stage: params.stage,
    taxonomyCode: params.taxonomyCode,
    rootCauseHint: params.message.slice(0, 500),
    attempts: params.attempts,
    nextAction: params.nextAction,
    isPartialRunAllowed: params.isPartialRunAllowed,
  };
}
