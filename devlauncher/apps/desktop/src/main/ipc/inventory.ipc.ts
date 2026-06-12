import { ipcMain } from 'electron';
import {
  listProjects,
  getProject,
  listLaunchProfiles,
  updateLaunchProfileCommand,
  updateProjectUserFields,
  recordProjectOpened,
  getProjectSourceUrlInfo,
} from '../services/inventory-service.js';
import { healEmptyLaunchProfiles } from '../services/heal-launch-profiles.js';
import type { ListProjectsOptions } from '../services/inventory-service.js';
import type { Project } from '@devlauncher/shared';
import { getProjectSummary } from '../services/readme-summary-service.js';

/** One heal attempt per project per app session when the DB has zero profiles. */
const launchProfileHealAttempted = new Set<string>();

export function registerInventoryIpc(): void {
  ipcMain.handle('inventory:list', async (_event, options?: ListProjectsOptions) => {
    return listProjects(options ?? {});
  });

  ipcMain.handle('inventory:get', async (_event, id: string) => {
    return getProject(id);
  });

  ipcMain.handle('inventory:launchProfiles', async (_event, projectId: string) => {
    let profiles = listLaunchProfiles(projectId);
    if (
      profiles.length === 0 &&
      !launchProfileHealAttempted.has(projectId)
    ) {
      launchProfileHealAttempted.add(projectId);
      await healEmptyLaunchProfiles(projectId);
      profiles = listLaunchProfiles(projectId);
    }
    return profiles;
  });

  ipcMain.handle(
    'inventory:updateLaunchProfileCommand',
    async (_event, projectId: string, launchProfileId: string, command: string | null) => {
      return updateLaunchProfileCommand(projectId, launchProfileId, command);
    }
  );

  ipcMain.handle(
    'inventory:updateUserFields',
    async (
      _event,
      id: string,
      updates: Partial<Pick<Project, 'favorite' | 'hidden' | 'archived' | 'notes' | 'tags' | 'name'>>
    ) => {
      updateProjectUserFields(id, updates);
      return getProject(id);
    }
  );

  ipcMain.handle('inventory:recordOpened', async (_event, id: string) => {
    recordProjectOpened(id);
  });

  ipcMain.handle('inventory:getProjectSummary', async (_event, projectId: string) => {
    const project = await getProject(projectId);
    if (!project?.path) return { title: null, description: null };
    return getProjectSummary(project.path);
  });

  ipcMain.handle('inventory:getSourceUrl', async (_event, projectId: string) => {
    return getProjectSourceUrlInfo(projectId);
  });
}
