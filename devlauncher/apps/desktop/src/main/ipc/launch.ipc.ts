import { ipcMain, shell } from 'electron';
import { spawn, execFile } from 'node:child_process';
import { processService } from '../services/process-service.js';
import { resumeProject } from '../services/resume-service.js';
import { getLastSession, getLastSessions, getProjectIdsWithErrorSession } from '../services/session-service.js';
import { startHyperframesSampleWorkflow } from '../services/hyperframes-workflow-service.js';

const MIN_ASSIGNABLE_PORT = 3000;
const MAX_ASSIGNABLE_PORT = 64999;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidLaunchPort(port: unknown): port is number {
  return (
    typeof port === 'number' &&
    Number.isInteger(port) &&
    port >= MIN_ASSIGNABLE_PORT &&
    port <= MAX_ASSIGNABLE_PORT
  );
}

function isValidPid(pid: unknown): pid is number {
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 0;
}

export function registerLaunchIpc(): void {
  ipcMain.handle('launch:start', async (_event, projectId: string, launchProfileId: string) => {
    if (!isNonEmptyString(projectId) || !isNonEmptyString(launchProfileId)) {
      return { error: 'Invalid launch request.' };
    }
    return processService.start(projectId, launchProfileId, {});
  });

  ipcMain.handle('launch:startHyperframesSample', async (_event, projectId: string) => {
    if (!isNonEmptyString(projectId)) {
      return { error: 'Invalid project id.' };
    }
    return startHyperframesSampleWorkflow(projectId);
  });

  ipcMain.handle(
    'launch:resolvePortConflict',
    async (
      _event,
      projectId: string,
      launchProfileId: string,
      resolution: 'kill' | 'nextPort',
      portConflict: { port: number; pid: number | null }
    ) => {
      if (
        !isNonEmptyString(projectId) ||
        !isNonEmptyString(launchProfileId) ||
        (resolution !== 'kill' && resolution !== 'nextPort') ||
        !portConflict ||
        !isValidLaunchPort(portConflict.port) ||
        (portConflict.pid != null && !isValidPid(portConflict.pid))
      ) {
        return { error: 'Invalid port conflict resolution request.' };
      }
      return processService.startWithResolution(projectId, launchProfileId, resolution, portConflict);
    }
  );

  ipcMain.handle('launch:stop', async (_event, instanceId: string) => {
    if (!isNonEmptyString(instanceId)) return;
    await processService.stop(instanceId);
  });

  ipcMain.handle('launch:listRunning', () => {
    return processService.listRunning();
  });

  ipcMain.handle('launch:listAll', () => {
    return processService.listAll();
  });

  ipcMain.handle('launch:openUrl', (_event, url: string) => {
    if (!url.startsWith('https://') && !url.startsWith('http://')) return;
    void shell.openExternal(url);
  });

  ipcMain.handle('launch:openFolder', (_event, folderPath: string) => {
    void shell.openPath(folderPath);
  });

  ipcMain.handle('launch:openInTerminal', async (_event, folderPath: string) => {
    if (process.platform === 'win32') {
      const wt = spawn('wt', ['-d', folderPath], { detached: true, stdio: 'ignore' });
      wt.on('error', () => {
        // No shell interpolation: pass path as separate argument to avoid injection
        spawn('cmd', ['/K', 'cd', '/d', folderPath], { detached: true, stdio: 'ignore' });
      });
    } else if (process.platform === 'darwin') {
      execFile('open', ['-a', 'Terminal', folderPath], (err) => {
        if (err) void shell.openPath(folderPath);
      });
    } else {
      void shell.openPath(folderPath);
    }
  });

  ipcMain.handle('launch:openInVSCode', async (_event, folderPath: string): Promise<{ openedInEditor: boolean }> => {
    const isWin = process.platform === 'win32';
    const editors: [string, string[]][] = [
      [isWin ? 'code.cmd' : 'code', [folderPath]],
      [isWin ? 'cursor.cmd' : 'cursor', [folderPath]],
    ];

    const trySpawn = (cmd: string, args: string[]): Promise<boolean> =>
      new Promise((resolve) => {
        const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
        child.on('error', () => resolve(false));
        child.once('spawn', () => resolve(true));
      });

    for (const [cmd, args] of editors) {
      if (await trySpawn(cmd, args)) return { openedInEditor: true };
    }
    if (process.platform === 'darwin') {
      for (const appName of ['Visual Studio Code', 'Cursor']) {
        const opened = await new Promise<boolean>((resolve) => {
          execFile('open', ['-a', appName, folderPath], (err) => resolve(!err));
        });
        if (opened) return { openedInEditor: true };
      }
    }
    void shell.openPath(folderPath);
    return { openedInEditor: false };
  });

  ipcMain.handle('launch:resumeProject', (_event, projectId: string) => {
    return resumeProject(projectId);
  });

  ipcMain.handle('launch:getLastSession', (_event, projectId: string) => {
    return getLastSession(projectId);
  });

  ipcMain.handle('launch:getLastSessions', (_event, projectIds: string[]) => {
    return getLastSessions(projectIds);
  });

  ipcMain.handle('launch:getProjectIdsWithErrorSession', () => {
    return getProjectIdsWithErrorSession();
  });
}
