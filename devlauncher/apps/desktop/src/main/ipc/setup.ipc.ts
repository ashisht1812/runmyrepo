import { ipcMain } from "electron";
import {
  analyzeSetup,
  planHasFailingRequiredSteps,
  invalidateVersionCache,
} from "../services/setup-analysis-service.js";
import {
  ensureEnvFromExample,
  updateEnvVar,
  generateSecret,
} from "../services/setup-env-service.js";
import {
  getSetupState,
  setSetupStatus,
  dismissSetupComplete,
  persistSetupPlanResult,
  getProjectIdsNeedingSetup,
  getInstallInProgressProjectIds,
  resetProjectSetupState,
  setInstallInProgress,
} from "../services/setup-state-service.js";
import {
  runAutomatedStep,
  runPrerequisiteInstall,
  cancelSetupStep,
  cancelAllSetupStepsForProject,
} from "../services/setup-run-service.js";
import { getProject } from "../services/inventory-service.js";
import { invalidateByKey } from "../services/cache-service.js";
import { getMainWindow } from "../window.js";

export function registerSetupIpc(): void {
  ipcMain.handle("setup:getPlan", async (_event, projectId: string) => {
    const plan = await analyzeSetup(projectId);
    if (plan)
      persistSetupPlanResult(projectId, planHasFailingRequiredSteps(plan));
    return plan;
  });

  ipcMain.handle("setup:getNeedsSetupIds", async () => {
    return getProjectIdsNeedingSetup();
  });

  ipcMain.handle("setup:getInstallInProgressIds", async () => {
    return getInstallInProgressProjectIds();
  });

  ipcMain.handle("setup:getState", async (_event, projectId: string) => {
    return getSetupState(projectId);
  });

  ipcMain.handle(
    "setup:runAutomatedStep",
    async (_event, projectId: string, stepId: string) => {
      const result = await runAutomatedStep(projectId, stepId);
      if (result?.success) {
        invalidateByKey(`setup:${projectId}`);
        invalidateByKey(`health:${projectId}`);
        const plan = await analyzeSetup(projectId);
        if (plan)
          persistSetupPlanResult(projectId, planHasFailingRequiredSteps(plan));
      }
      return result;
    },
  );

  ipcMain.handle(
    "setup:cancelStep",
    (_event, projectId: string, stepId: string) => {
      cancelSetupStep(projectId, stepId);
    },
  );

  ipcMain.handle(
    "setup:runPrerequisiteInstall",
    async (_event, projectId: string, stepId: string) => {
      const result = await runPrerequisiteInstall(projectId, stepId);
      if (result?.success) {
        invalidateByKey(`setup:${projectId}`);
        invalidateByKey(`health:${projectId}`);
        let plan = await analyzeSetup(projectId);
        let guard = 0;
        let lastDepId: string | null = null;
        while (plan && guard++ < 20) {
          const dep = plan.steps.find(
            (s) =>
              s.kind === "dependency" &&
              s.status !== "pass" &&
              s.status !== "waiting",
          );
          if (!dep) break;
          if (dep.id === lastDepId) break;
          lastDepId = dep.id;
          const depResult = await runAutomatedStep(projectId, dep.id);
          invalidateByKey(`setup:${projectId}`);
          invalidateByKey(`health:${projectId}`);
          if (!depResult.success) break;
          plan = await analyzeSetup(projectId);
        }
        const finalPlan = await analyzeSetup(projectId);
        if (finalPlan)
          persistSetupPlanResult(
            projectId,
            planHasFailingRequiredSteps(finalPlan),
          );
      }
      return result;
    },
  );

  ipcMain.handle(
    "setup:recheckPrerequisites",
    async (_event, projectId: string) => {
      invalidateVersionCache();
      const plan = await analyzeSetup(projectId);
      if (plan)
        persistSetupPlanResult(projectId, planHasFailingRequiredSteps(plan));
      return plan;
    },
  );

  /** Drop cached setup plan and re-run full analysis (fresh prereq probes, dep statuses). */
  ipcMain.handle("setup:reanalyzeProject", async (_event, projectId: string) => {
    invalidateByKey(`setup:${projectId}`);
    invalidateVersionCache();
    const plan = await analyzeSetup(projectId);
    if (plan)
      persistSetupPlanResult(projectId, planHasFailingRequiredSteps(plan));
    return plan;
  });

  /**
   * Clear persisted setup state, cancel in-flight install steps, and re-analyze.
   * Lets the user retry full setup on the same catalog entry without re-importing the repo URL.
   */
  ipcMain.handle("setup:resetProjectSetup", async (_event, projectId: string) => {
    cancelAllSetupStepsForProject(projectId);
    setInstallInProgress(projectId, false);
    resetProjectSetupState(projectId);
    invalidateByKey(`setup:${projectId}`);
    invalidateByKey(`health:${projectId}`);
    invalidateVersionCache();
    const plan = await analyzeSetup(projectId);
    if (plan)
      persistSetupPlanResult(projectId, planHasFailingRequiredSteps(plan));
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send("setup:needsSetupUpdated");
    }
    return plan;
  });

  ipcMain.handle(
    "setup:updateEnvVar",
    async (_event, projectId: string, key: string, value: string) => {
      const project = getProject(projectId);
      if (!project?.path) return false;
      ensureEnvFromExample(project.path);
      return updateEnvVar(project.path, key, value);
    },
  );

  ipcMain.handle("setup:generateSecret", () => {
    return generateSecret();
  });

  ipcMain.handle("setup:dismissComplete", async (_event, projectId: string) => {
    dismissSetupComplete(projectId);
  });

  ipcMain.handle(
    "setup:setStatus",
    async (
      _event,
      projectId: string,
      status: "needs_setup" | "in_progress" | "complete",
    ) => {
      setSetupStatus(projectId, status);
    },
  );
}
