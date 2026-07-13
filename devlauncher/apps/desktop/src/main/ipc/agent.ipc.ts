import { ipcMain } from "electron";
import { GitHubApiError } from "../services/github-api-service.js";
import {
  detectAgentHosts,
  previewAgentRepo,
} from "../services/agent-environment-service.js";
import {
  getAgentTrust,
  setAgentTrust,
} from "../services/agent-trust-service.js";
import {
  applyAgentSetup,
  verifyAgentSetup,
} from "../services/agent-readiness-service.js";

export function registerAgentIpc(): void {
  ipcMain.handle("agent:detectHosts", () => detectAgentHosts());

  ipcMain.handle("agent:getTrust", (_event, projectId: string) =>
    getAgentTrust(projectId),
  );

  ipcMain.handle(
    "agent:setTrust",
    (_event, projectId: string, trusted: boolean) =>
      setAgentTrust(projectId, trusted),
  );

  ipcMain.handle("agent:verify", (_event, projectId: string) =>
    verifyAgentSetup(projectId),
  );

  ipcMain.handle(
    "agent:apply",
    (_event, projectId: string, mode: "preview" | "safe" | "trusted") =>
      applyAgentSetup(projectId, mode),
  );

  ipcMain.handle("agent:previewRepo", async (_event, url: string) => {
    try {
      return await previewAgentRepo(url);
    } catch (e) {
      const err = e as GitHubApiError;
      if (err.code === "RATE_LIMITED") {
        const minutes =
          err.retryAfter != null ? Math.ceil(err.retryAfter / 60) : 60;
        throw new Error(
          `GitHub rate limit reached. Try again in ${minutes} minute${minutes !== 1 ? "s" : ""}.`,
        );
      }
      throw new Error((e as Error).message || "Agent repo preview failed");
    }
  });
}
