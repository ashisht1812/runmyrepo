import type { ProjectType } from "./models/project.js";
import type { RunningInstanceRuntimeMode } from "./models/runtime.js";

/** Web/API stacks: assign PORT + HTTP probe unless profile is clearly non-HTTP. */
const HTTP_BY_DEFAULT_TYPES = new Set<ProjectType>([
  "node_web_app",
  "node_api",
  "python_web_app",
  "python_web_ui",
  "dotnet_web_app",
  "java_web_app",
  "java_api",
  "go_web_app",
  "rust_web_app",
  "ruby_web_app",
  "php_web_app",
]);

type LaunchProfileLike = {
  expectedPorts?: number[];
  expectedUrls?: string[];
};

/**
 * How we spawn and monitor a launch — must stay in sync between main (`process-service`)
 * and renderer (badges / “Open in browser” hints).
 */
export function inferLaunchRuntimeMode(
  projectType: string,
  profile?: LaunchProfileLike | null,
): RunningInstanceRuntimeMode {
  if (projectType === "go_cli" || projectType === "rust_cli") return "task";
  if (
    (profile?.expectedPorts?.length ?? 0) > 0 ||
    (profile?.expectedUrls?.length ?? 0) > 0
  ) {
    return "http";
  }
  /** Profile explicitly opted out of HTTP probe (e.g. Python `main_*.py` CLI script). */
  const explicitNoHttpHints =
    profile != null &&
    Array.isArray(profile.expectedPorts) &&
    Array.isArray(profile.expectedUrls) &&
    profile.expectedPorts.length === 0 &&
    profile.expectedUrls.length === 0;
  // Only Python: Node/Dotnet/etc. profiles often default to empty port/url arrays —
  // that must NOT force "process" mode (Windows HWND check) for headless dev servers.
  if (explicitNoHttpHints && projectType === "python_web_app") {
    return "process";
  }
  if (
    projectType === "dotnet_desktop_app" ||
    projectType === "flutter_app" ||
    projectType === "docker_compose" ||
    projectType === "generic_desktop_app" ||
    projectType === "unknown"
  ) {
    return "process";
  }
  if (HTTP_BY_DEFAULT_TYPES.has(projectType as ProjectType)) {
    return "http";
  }
  return "process";
}

export function resolveRunningInstanceRuntimeMode(
  projectType: string,
  profile: LaunchProfileLike | null | undefined,
  running: { runtimeMode?: RunningInstanceRuntimeMode } | null | undefined,
): RunningInstanceRuntimeMode {
  if (running?.runtimeMode) return running.runtimeMode;
  return inferLaunchRuntimeMode(projectType, profile);
}

/** Hints from persisted project fields when launch profiles are not loaded (e.g. sidebar). */
export function profileHintFromDetectedProject(project: {
  detectedPort: number | null;
  detectedUrl: string | null;
}): LaunchProfileLike {
  const hint: LaunchProfileLike = {};
  if (project.detectedPort != null && project.detectedPort > 0) {
    hint.expectedPorts = [project.detectedPort];
  }
  const url = project.detectedUrl?.trim();
  if (url) hint.expectedUrls = [url];
  return hint;
}
