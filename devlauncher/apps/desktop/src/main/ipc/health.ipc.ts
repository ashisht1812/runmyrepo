import { ipcMain } from 'electron';
import { getProjectHealth, getHealthForProjects } from '../services/health-service.js';
import {
  runHealthCheck,
  runHealthFix,
  getCachedHealthIssuesForDashboard,
} from '../services/health-check-service.js';

export function registerHealthIpc(): void {
  ipcMain.handle('health:getProjectHealth', (_event, projectId: string) => {
    return getProjectHealth(projectId);
  });

  ipcMain.handle('health:getHealthForProjects', (_event, projectIds: string[]) => {
    return getHealthForProjects(projectIds);
  });

  ipcMain.handle('health:check', async (_event, projectId: string) => {
    return runHealthCheck(projectId);
  });

  ipcMain.handle(
    'health:fix',
    async (_event, projectId: string, fixAction: string) => {
      return runHealthFix(projectId, fixAction);
    }
  );

  ipcMain.handle('health:getCachedForDashboard', () => {
    return getCachedHealthIssuesForDashboard();
  });
}
