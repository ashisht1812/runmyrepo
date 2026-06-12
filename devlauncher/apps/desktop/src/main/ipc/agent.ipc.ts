import { ipcMain } from "electron";
import { GitHubApiError } from "../services/github-api-service.js";
import {
  detectAgentHosts,
  previewAgentRepo,
} from "../services/agent-environment-service.js";

export function registerAgentIpc(): void {
  ipcMain.handle("agent:detectHosts", () => detectAgentHosts());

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
