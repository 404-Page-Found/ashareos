export type SecurityKind = 'stock' | 'index' | 'fund' | 'other';

export interface Security {
  /** Canonical symbol, e.g. SH600519, HK00700, USAAPL.OQ, EM118.AU9999 (see symbols.ts). */
  symbol: string;
  name: string;
  kind: SecurityKind;
}

/** One daily bar. `volume` is in lots (手) for network sources. */
export interface Bar {
  /** Trading date in China time, YYYY-MM-DD. */
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount?: number;
  /** Daily turnover rate (换手率) in percent, when the source provides it. */
  turnover?: number;
  /** Main-force net inflow (主力净流入) in yuan for the day, when the source provides it. */
  mainNetInflow?: number;
}

export type ProviderId = 'eastmoney' | 'tencent' | 'csv';

export interface Quote {
  symbol: string;
  name: string;
  price: number;
  prevClose: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  amount: number;
  change: number;
  changePct: number;
  /** ISO timestamp of the quote as reported by the source. */
  time: string;
  source: ProviderId;
  /** True when served from the local cache because no source responded. */
  stale: boolean;
}

export type ProviderErrorKind = 'offline' | 'timeout' | 'http' | 'parse' | 'empty' | 'unsupported';

export interface ProviderFailure {
  provider: ProviderId;
  kind: ProviderErrorKind;
  message: string;
}

export interface QuotesResult {
  quotes: Quote[];
  /** Symbols for which neither a live source nor the cache had data. */
  missing: string[];
  errors: ProviderFailure[];
  fetchedAt: string;
}

export interface BarsResult {
  symbol: string;
  bars: Bar[];
  source: ProviderId | null;
  /** When the bars were originally fetched from the source. */
  fetchedAt: string | null;
  stale: boolean;
  errors: ProviderFailure[];
}

export interface SearchResult {
  items: Security[];
  errors: ProviderFailure[];
}

export interface CsvImportResult {
  status: 'imported' | 'cancelled' | 'failed';
  symbol: string;
  imported: number;
  skipped: { line: number; reason: string }[];
  /** Full count of skipped rows; `skipped` may be capped by the producer. */
  skippedCount: number;
  message?: string;
}

export type ThemeSetting = 'system' | 'light' | 'dark';
export type UpdateChannel = 'latest' | 'beta';
/** What the realtime prediction range describes for the next session. */
export type PreCloseTarget = 'nextClose' | 'nextRange';
/** Prediction engine: the deterministic rule engine (default) or the experimental market-relative challenger. */
export type PredictorId = 'rules' | 'marketRelative';

export interface Settings {
  providerPriority: ProviderId[];
  /** Providers the user has switched off; skipped regardless of priority. */
  disabledProviders: ProviderId[];
  /** Prediction horizon in trading days. */
  horizon: number;
  /** Which predictor produces the dashboard forecast. */
  predictor: PredictorId;
  /** Realtime mode (stored under this key for compatibility with saved settings). */
  preClose: {
    enabled: boolean;
    target: PreCloseTarget;
  };
  theme: ThemeSetting;
  update: {
    channel: UpdateChannel;
    autoCheck: boolean;
  };
  /** Quote polling interval for the watchlist, in seconds. */
  refreshSeconds: number;
}

/** Recursive optional view of T; arrays are kept whole. */
export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'disabled'; reason: 'dev' | 'offline' | 'portable' }
  | { state: 'checking' }
  | { state: 'available'; version: string }
  | { state: 'not-available'; version: string }
  | { state: 'downloading'; percent: number }
  | { state: 'downloaded'; version: string }
  | { state: 'error'; message: string };

export interface AppInfo {
  version: string;
  platform: string;
  packaged: boolean;
  offlineMode: boolean;
}
