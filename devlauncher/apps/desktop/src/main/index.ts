import { app } from 'electron';
import path from 'node:path';
import { createMainWindow, getMainWindow } from './window.js';
import { closeDb } from './infra/db.js';
import { registerInventoryIpc } from './ipc/inventory.ipc.js';
import { registerLaunchIpc } from './ipc/launch.ipc.js';
import { registerSettingsIpc } from './ipc/settings.ipc.js';
import { registerLogsIpc } from './ipc/logs.ipc.js';
import { registerScanIpc } from './ipc/scan.ipc.js';
import { registerHealthIpc } from './ipc/health.ipc.js';
import { registerSetupIpc } from './ipc/setup.ipc.js';
import { registerCloneIpc } from './ipc/clone.ipc.js';
import { registerAppIpc } from './ipc/app.ipc.js';
import { registerAgentIpc } from './ipc/agent.ipc.js';
import { getSettings } from './services/config-service.js';
import { startWatching, stopWatching } from './services/watch-service.js';
import { cleanOrphans, processService } from './services/process-service.js';
import { logger } from './infra/logger.js';
import { runAutoTestReal } from './auto-test.js';

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
}

let pendingProtocolUrl: string | null = null;

const handleProtocolUrl = (url: string) => {
  try {
    const parsed = new URL(url);
    const pathPart = `${parsed.host}${parsed.pathname}`;
    if (!pathPart.startsWith('run')) return;
    const repoUrl = parsed.searchParams.get('url')
      ?? `https://github.com${pathPart.replace(/^run/, '')}`;
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('clone:openFromProtocol', { url: repoUrl });
      win.show();
      win.focus();
      return;
    }
    pendingProtocolUrl = url;
  } catch (e) {
    logger.warn('Invalid protocol URL', url, e);
  }
};

const flushPendingProtocolUrl = (): void => {
  if (!pendingProtocolUrl) return;
  const url = pendingProtocolUrl;
  pendingProtocolUrl = null;
  handleProtocolUrl(url);
};

if (gotTheLock) {
  app.on('second-instance', (_event, commandLine) => {
    const url = commandLine.find((arg) => arg.startsWith('runmyrepo://'));
    if (url) handleProtocolUrl(url);
    const win = getMainWindow();
    if (win) {
      win.show();
      win.focus();
    }
  });
}

void app.whenReady().then(() => {
  if (process.argv.includes('--auto-test')) {
    void runAutoTestReal()
      .then(() => {
        app.quit();
      })
      .catch((err) => {
        logger.error('[runmyrepo] auto-test failed', err);
        app.exit(1);
      });
    return;
  }

  cleanOrphans();
  if (process.defaultApp) {
    const mainScript = process.argv[1];
    if (mainScript) {
      app.setAsDefaultProtocolClient('runmyrepo', process.execPath, [path.resolve(mainScript)]);
    }
  } else {
    app.setAsDefaultProtocolClient('runmyrepo');
  }
  const startupUrl = process.argv.find((arg) => arg.startsWith('runmyrepo://'));
  if (startupUrl) handleProtocolUrl(startupUrl);
  getSettings();
  registerInventoryIpc();
  registerLaunchIpc();
  registerSettingsIpc();
  registerLogsIpc();
  registerScanIpc();
  registerHealthIpc();
  registerSetupIpc();
  registerCloneIpc();
  registerAppIpc();
  registerAgentIpc();

  createMainWindow();
  getMainWindow()?.webContents.once('did-finish-load', () => {
    setTimeout(flushPendingProtocolUrl, 500);
  });
  // Defer watcher start so the window renders before chokidar enumerates the directory tree
  setTimeout(() => startWatching(), 5000);
  logger.info('[runmyrepo] Ready');

  app.on('window-all-closed', () => {
    closeDb();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (getMainWindow() === null) {
      createMainWindow();
    }
  });
});

app.on('before-quit', async (event) => {
  const running = processService.listRunning();
  if (running.length > 0) {
    event.preventDefault();
    for (const inst of running) {
      try {
        await processService.stop(inst.id);
      } catch {
        // ignore
      }
    }
    stopWatching();
    closeDb();
    app.exit(0);
    return;
  }
  stopWatching();
  closeDb();
});
