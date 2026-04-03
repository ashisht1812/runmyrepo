import { ipcMain } from 'electron';
import { clearLog, logService } from '../services/log-service.js';

export function registerLogsIpc(): void {
  ipcMain.handle('logs:tail', async (_event, instanceId: string, lines?: number) => {
    return logService.getTail(instanceId, lines);
  });

  ipcMain.handle('logs:path', async (_event, instanceId: string) => {
    return logService.getLogFilePath(instanceId);
  });

  ipcMain.handle('logs:clear', async (_event, instanceId: string) => {
    clearLog(instanceId);
  });
}
