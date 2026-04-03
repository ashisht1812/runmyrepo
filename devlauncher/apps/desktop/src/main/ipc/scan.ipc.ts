import { ipcMain } from 'electron';
import { startScan, cancelScan } from '../services/scan-service.js';

export function registerScanIpc(): void {
  ipcMain.handle('scan:start', async () => {
    return startScan();
  });

  ipcMain.handle('scan:cancel', () => {
    cancelScan();
  });
}
