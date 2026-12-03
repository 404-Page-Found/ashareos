import { BrowserWindow, app, nativeTheme } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXTERNAL_LINKS } from '../shared/ipc';
import type { IpcEvent, IpcEvents } from '../shared/ipc';
import { DEFAULT_SETTINGS } from '../shared/settings';
import type { Settings } from '../shared/types';
import { registerIpc } from './ipc';
import { installMenu } from './menu';
import { createCsvProvider } from './providers/csvProvider';
import { DataService } from './providers/dataService';
import { createEastmoneyProvider } from './providers/eastmoney';
import { createHttpClient } from './providers/http';
import { RateLimiter } from './providers/limits';
import { createTencentProvider } from './providers/tencent';
import { JsonStore } from './store';
import { Updater } from './updater';

/** Minimum spacing between requests to one provider. */
const PROVIDER_MIN_INTERVAL_MS = 400;
/** Delay before the automatic update check so it never competes with startup. */
const UPDATE_CHECK_DELAY_MS = 10_000;

// Test and portable setups can redirect storage and force offline behaviour.
if (process.env.ASHAREOS_USER_DATA) app.setPath('userData', process.env.ASHAREOS_USER_DATA);
const offlineMode = process.env.ASHAREOS_OFFLINE === '1';

const devServerUrl = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL || undefined;
const rendererFile = join(__dirname, '../renderer/index.html');
const rendererUrl = devServerUrl ?? pathToFileURL(rendererFile).href;
const appIcon = join(__dirname, '../../build/icon.png');

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function isTrustedUrl(url: string): boolean {
  if (devServerUrl) {
    const origin = originOf(url);
    return origin !== '' && origin === originOf(devServerUrl);
  }
  // file: URLs have no origin to compare, so match the exact page (ignoring hash/query).
  return url.split(/[?#]/)[0] === rendererUrl;
}

let mainWindow: BrowserWindow | null = null;

function send<E extends IpcEvent>(event: E, payload: IpcEvents[E]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(event, payload);
  }
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: 'AShareOS',
    icon: appIcon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#14171c' : '#f5f6f8',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow = window;
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });

  // The renderer is a single local page: no navigation, no new windows, no permission prompts.
  window.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  if (devServerUrl) void window.loadURL(devServerUrl);
  else void window.loadFile(rendererFile);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(() => {
    const store = new JsonStore(app.getPath('userData'));
    let settings: Settings;
    try {
      settings = store.loadSettings();
    } catch (error) {
      console.error('Failed to load settings; using defaults.', error);
      settings = DEFAULT_SETTINGS;
    }
    nativeTheme.themeSource = settings.theme;
    // BrowserWindow's icon option is ignored on macOS, so the Dock icon is set explicitly.
    if (process.platform === 'darwin') app.dock?.setIcon(appIcon);

    const http = createHttpClient({
      offline: offlineMode,
      userAgent: `AShareOS/${app.getVersion()} (+${EXTERNAL_LINKS.repo})`,
    });
    const data = new DataService({
      providers: {
        eastmoney: createEastmoneyProvider(http, new RateLimiter(PROVIDER_MIN_INTERVAL_MS)),
        tencent: createTencentProvider(http, new RateLimiter(PROVIDER_MIN_INTERVAL_MS)),
        csv: createCsvProvider((symbol) => store.loadCsvBars(symbol)),
      },
      store,
      priority: () => settings.providerPriority.filter((id) => !settings.disabledProviders.includes(id)),
    });

    const updater = new Updater({
      disabledReason: offlineMode ? 'offline' : !app.isPackaged ? 'dev' : process.env.PORTABLE_EXECUTABLE_DIR ? 'portable' : null,
      notify: (status) => send('update:status', status),
    });
    updater.setChannel(settings.update.channel);

    registerIpc({
      store,
      data,
      updater,
      offlineMode,
      getSettings: () => settings,
      setSettings: (next) => {
        settings = next;
      },
      isTrustedUrl,
    });

    installMenu({ devTools: !app.isPackaged });
    createWindow();

    if (settings.update.autoCheck) setTimeout(() => void updater.check(), UPDATE_CHECK_DELAY_MS);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
