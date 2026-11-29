import { BrowserWindow, app, dialog, ipcMain, nativeTheme, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { readFile, stat } from 'node:fs/promises';
import { parseCsvBars } from '../shared/csv';
import { t } from '../shared/i18n';
import { EXTERNAL_LINKS } from '../shared/ipc';
import type { IpcChannel, IpcContract } from '../shared/ipc';
import { sanitizeSettings } from '../shared/settings';
import { isValidSymbol, kindOf } from '../shared/symbols';
import type { CsvImportResult, Settings } from '../shared/types';
import type { DataService } from './providers/dataService';
import type { JsonStore } from './store';
import type { Updater } from './updater';

const MAX_CSV_BYTES = 10 * 1024 * 1024;
const MAX_WATCHLIST = 200;

export interface IpcDeps {
  store: JsonStore;
  data: DataService;
  updater: Updater;
  offlineMode: boolean;
  getSettings: () => Settings;
  setSettings: (settings: Settings) => void;
  isTrustedUrl: (url: string) => boolean;
}

type Handler<C extends IpcChannel> = (
  event: IpcMainInvokeEvent,
  ...args: IpcContract[C]['args']
) => IpcContract[C]['result'] | Promise<IpcContract[C]['result']>;

function decodeText(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    // Exports from Chinese desktop software are commonly GBK-encoded.
    return new TextDecoder('gbk').decode(buffer);
  }
}

export function registerIpc(deps: IpcDeps): void {
  const { store, data, updater } = deps;

  // Every handler rejects callers other than the app's own page and re-validates its arguments,
  // because TypeScript types do not exist at runtime on the IPC boundary.
  function handle<C extends IpcChannel>(channel: C, handler: Handler<C>): void {
    ipcMain.handle(channel, (event, ...args) => {
      const url = event.senderFrame?.url ?? '';
      if (!deps.isTrustedUrl(url)) throw new Error(`blocked IPC from ${url}`);
      return handler(event, ...(args as IpcContract[C]['args']));
    });
  }

  const requireSymbol = (value: unknown): string => {
    if (!isValidSymbol(value)) throw new Error('invalid symbol');
    return value;
  };

  handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    packaged: app.isPackaged,
    offlineMode: deps.offlineMode,
  }));

  handle('app:openExternal', async (_event, target) => {
    if (typeof target !== 'string' || !Object.hasOwn(EXTERNAL_LINKS, target)) throw new Error('unknown link');
    await shell.openExternal(EXTERNAL_LINKS[target]);
  });

  handle('settings:get', () => deps.getSettings());

  handle('settings:update', (_event, patch) => {
    const before = deps.getSettings();
    const next = sanitizeSettings(patch, before);
    deps.setSettings(next);
    store.saveSettings(next);
    nativeTheme.themeSource = next.theme;
    if (next.update.channel !== before.update.channel) updater.setChannel(next.update.channel);
    const sources = (s: Settings) => `${s.providerPriority.join()}|${s.disabledProviders.join()}`;
    if (sources(next) !== sources(before)) data.invalidate();
    return next;
  });

  handle('watchlist:get', () => store.loadWatchlist());

  handle('watchlist:add', (_event, rawSymbol, rawName) => {
    const symbol = requireSymbol(rawSymbol);
    const name = typeof rawName === 'string' && rawName.trim() !== '' ? rawName.trim().slice(0, 40) : symbol;
    const list = store.loadWatchlist();
    if (!list.some((item) => item.symbol === symbol)) {
      if (list.length >= MAX_WATCHLIST) throw new Error(`Watchlist is full (${MAX_WATCHLIST} symbols)`);
      list.push({ symbol, name, kind: kindOf(symbol) });
      store.saveWatchlist(list);
    }
    return list;
  });

  handle('watchlist:remove', (_event, rawSymbol) => {
    const symbol = requireSymbol(rawSymbol);
    const list = store.loadWatchlist().filter((item) => item.symbol !== symbol);
    store.saveWatchlist(list);
    return list;
  });

  handle('data:quotes', (_event, symbols) => {
    const list = Array.isArray(symbols) ? symbols : [];
    if (list.length > MAX_WATCHLIST) throw new Error(`Too many symbols (max ${MAX_WATCHLIST})`);
    return data.getQuotes(list);
  });
  handle('data:bars', (_event, symbol) => data.getBars(requireSymbol(symbol)));
  handle('data:search', (_event, query) => data.search(typeof query === 'string' ? query : ''));

  handle('csv:import', async (event, rawSymbol): Promise<CsvImportResult> => {
    const symbol = requireSymbol(rawSymbol);
    const base = { symbol, imported: 0, skipped: [], skippedCount: 0 };
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = {
      title: t('main.csvDialog.title', { symbol }),
      properties: ['openFile' as const],
      filters: [{ name: t('main.csvDialog.filterName'), extensions: ['csv', 'txt'] }],
    };
    const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    const file = picked.filePaths[0];
    if (picked.canceled || !file) return { ...base, status: 'cancelled' };

    let text: string;
    try {
      if ((await stat(file)).size > MAX_CSV_BYTES) return { ...base, status: 'failed', message: t('main.csvDialog.tooLarge') };
      text = decodeText(await readFile(file));
    } catch {
      return { ...base, status: 'failed', message: t('main.csvDialog.unreadable') };
    }
    const { bars, skipped } = parseCsvBars(text);
    const shown = skipped.slice(0, 20);
    if (bars.length === 0) return { ...base, status: 'failed', message: skipped[0]?.reason, skipped: shown, skippedCount: skipped.length };
    store.saveCsvBars(symbol, bars);
    data.invalidate(symbol);
    return { status: 'imported', symbol, imported: bars.length, skipped: shown, skippedCount: skipped.length };
  });

  handle('csv:list', () => store.listCsvSymbols());

  handle('csv:remove', (_event, rawSymbol) => {
    const symbol = requireSymbol(rawSymbol);
    store.removeCsvBars(symbol);
    data.invalidate(symbol);
    return store.listCsvSymbols();
  });

  handle('update:status', () => updater.getStatus());
  handle('update:check', () => updater.check());
  handle('update:download', () => updater.download());
  handle('update:install', () => updater.install());
}
