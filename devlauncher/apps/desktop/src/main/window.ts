import { BrowserWindow, shell } from 'electron';
import { join } from 'node:path';
import { logger } from './infra/logger.js';
import { HOST_APP_RENDERER_DEV_PORT } from './host-app-ports.js';

const rendererDevUrl =
  process.env.ELECTRON_RENDERER_URL ??
  (process.env.NODE_ENV === 'development'
    ? `http://localhost:${HOST_APP_RENDERER_DEV_PORT}`
    : null);

let mainWindow: BrowserWindow | null = null;

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

export function createMainWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.focus();
    return mainWindow;
  }

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'runmyrepo',
    show: false,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../../preload/preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Never spawn child Electron windows; send http(s) links to the default browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Keep the renderer pinned to the bundled app (or the dev server in development).
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (rendererDevUrl && url.startsWith(rendererDevUrl)) return;
    if (url.startsWith('file://')) return;
    event.preventDefault();
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (rendererDevUrl) {
    void mainWindow.loadURL(rendererDevUrl);
  } else {
    void mainWindow.loadFile(join(__dirname, '../../renderer/index.html'));
  }

  let shown = false;
  const showWindow = (): void => {
    if (shown || !mainWindow || mainWindow.isDestroyed()) return;
    shown = true;
    mainWindow.show();
  };

  mainWindow.once('ready-to-show', showWindow);
  mainWindow.webContents.once(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedUrl) => {
      logger.error('Renderer failed to load', {
        errorCode,
        errorDescription,
        validatedUrl,
      });
      showWindow();
    },
  );
  setTimeout(showWindow, 8000);

  logger.info('Main window created');
  return mainWindow;
}
