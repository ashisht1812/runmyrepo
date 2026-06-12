import { describe, expect, it } from "vitest";
import {
  inferLaunchRuntimeMode,
  profileHintFromDetectedProject,
  resolveRunningInstanceRuntimeMode,
} from "./infer-launch-runtime-mode.js";

describe("inferLaunchRuntimeMode", () => {
  it("uses http for typical web stacks without profile hints", () => {
    expect(inferLaunchRuntimeMode("node_web_app", null)).toBe("http");
    expect(inferLaunchRuntimeMode("python_web_app", {})).toBe("http");
  });

  it("uses process when profile explicitly has no HTTP ports or URLs (Python CLI entry)", () => {
    expect(
      inferLaunchRuntimeMode("python_web_app", {
        expectedPorts: [],
        expectedUrls: [],
      }),
    ).toBe("process");
  });

  it("keeps http for Node when profile ports/urls are empty (default LaunchProfile shape)", () => {
    expect(
      inferLaunchRuntimeMode("node_web_app", {
        expectedPorts: [],
        expectedUrls: [],
      }),
    ).toBe("http");
  });

  it("uses task for CLIs", () => {
    expect(inferLaunchRuntimeMode("go_cli", null)).toBe("task");
    expect(inferLaunchRuntimeMode("rust_cli", null)).toBe("task");
  });

  it("uses process for desktop / unknown", () => {
    expect(inferLaunchRuntimeMode("generic_desktop_app", null)).toBe("process");
    expect(inferLaunchRuntimeMode("unknown", null)).toBe("process");
    expect(inferLaunchRuntimeMode("docs_playbook", null)).toBe("process");
  });

  it("uses http when profile advertises ports or urls", () => {
    expect(
      inferLaunchRuntimeMode("unknown", { expectedPorts: [3000] }),
    ).toBe("http");
    expect(
      inferLaunchRuntimeMode("generic_desktop_app", {
        expectedUrls: ["http://127.0.0.1:9999"],
      }),
    ).toBe("http");
  });
});

describe("resolveRunningInstanceRuntimeMode", () => {
  it("prefers persisted runtimeMode from a running instance", () => {
    expect(
      resolveRunningInstanceRuntimeMode(
        "node_web_app",
        null,
        { runtimeMode: "process" },
      ),
    ).toBe("process");
  });
});

describe("profileHintFromDetectedProject", () => {
  it("maps detected port/url into profile-shaped hints", () => {
    expect(
      profileHintFromDetectedProject({
        detectedPort: 4000,
        detectedUrl: null,
      }),
    ).toEqual({ expectedPorts: [4000] });
    expect(
      profileHintFromDetectedProject({
        detectedPort: null,
        detectedUrl: " http://localhost:5173 ",
      }),
    ).toEqual({ expectedUrls: ["http://localhost:5173"] });
  });
});
