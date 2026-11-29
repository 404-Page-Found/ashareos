/**
 * Typed IPC contract shared by main, preload and renderer.
 * Every channel is request/response (ipcRenderer.invoke); `IpcEvents` are
 * main → renderer pushes.
 */
import type {
  AppInfo,
  BarsResult,
  CsvImportResult,
  DeepPartial,
  QuotesResult,
  SearchResult,
  Security,
  Settings,
  UpdateStatus,
} from './types';

/** Largest watchlist the app keeps; `watchlist:add` refuses to grow it beyond this. */
export const MAX_WATCHLIST = 200;
/** Error text thrown by the main process when the watchlist is full; the renderer maps it to a localized message. */
export const WATCHLIST_FULL_ERROR = 'watchlist-full';

export interface IpcContract {
  'app:info': { args: []; result: AppInfo };
  'app:openExternal': { args: [target: ExternalLink]; result: void };
  'settings:get': { args: []; result: Settings };
  'settings:update': { args: [patch: DeepPartial<Settings>]; result: Settings };
  'watchlist:get': { args: []; result: Security[] };
  'watchlist:add': { args: [symbol: string, name: string]; result: Security[] };
  'watchlist:remove': { args: [symbol: string]; result: Security[] };
  'data:quotes': { args: [symbols: string[]]; result: QuotesResult };
  'data:bars': { args: [symbol: string]; result: BarsResult };
  'data:search': { args: [query: string]; result: SearchResult };
  'csv:import': { args: [symbol: string]; result: CsvImportResult };
  'csv:list': { args: []; result: string[] };
  'csv:remove': { args: [symbol: string]; result: string[] };
  'update:status': { args: []; result: UpdateStatus };
  'update:check': { args: []; result: UpdateStatus };
  'update:download': { args: []; result: void };
  'update:install': { args: []; result: void };
}

export interface IpcEvents {
  'update:status': UpdateStatus;
}

export type IpcChannel = keyof IpcContract;
export type IpcEvent = keyof IpcEvents;

type Exhaustive<All, Listed extends All> = Exclude<All, Listed> extends never ? true : never;

/** Runtime allowlists; the Exhaustive checks below fail to compile if a channel is missing. */
export const IPC_CHANNELS = [
  'app:info',
  'app:openExternal',
  'settings:get',
  'settings:update',
  'watchlist:get',
  'watchlist:add',
  'watchlist:remove',
  'data:quotes',
  'data:bars',
  'data:search',
  'csv:import',
  'csv:list',
  'csv:remove',
  'update:status',
  'update:check',
  'update:download',
  'update:install',
] as const satisfies readonly IpcChannel[];

export const IPC_EVENTS = ['update:status'] as const satisfies readonly IpcEvent[];

export const IPC_LISTS_EXHAUSTIVE: [
  Exhaustive<IpcChannel, (typeof IPC_CHANNELS)[number]>,
  Exhaustive<IpcEvent, (typeof IPC_EVENTS)[number]>,
] = [true, true];

/** The only external pages the renderer may ask the main process to open. */
export const EXTERNAL_LINKS = {
  repo: 'https://github.com/404-Page-Found/ashareos',
  releases: 'https://github.com/404-Page-Found/ashareos/releases',
  issues: 'https://github.com/404-Page-Found/ashareos/issues',
  site: 'https://404-page-found.github.io/ashareos/',
} as const;
export type ExternalLink = keyof typeof EXTERNAL_LINKS;

/** API exposed on `window.ashareos` by the preload script. */
export interface AshareosBridge {
  invoke<C extends IpcChannel>(channel: C, ...args: IpcContract[C]['args']): Promise<IpcContract[C]['result']>;
  on<E extends IpcEvent>(event: E, listener: (payload: IpcEvents[E]) => void): () => void;
}
