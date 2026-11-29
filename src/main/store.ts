import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isCalendarDate } from '../shared/csv';
import { sanitizeSettings } from '../shared/settings';
import { MAJOR_INDICES, isValidSymbol, kindOf } from '../shared/symbols';
import type { Bar, Quote, Security, Settings } from '../shared/types';
import type { DataCacheStore, StoredBars } from './providers/dataService';

/** Same invariants as the CSV importer, so a hand-edited or damaged file cannot reach the analysis code. */
const isBar = (value: unknown): value is Bar => {
  if (typeof value !== 'object' || value === null) return false;
  const bar = value as Record<string, unknown>;
  if (typeof bar.date !== 'string' || !isCalendarDate(bar.date)) return false;
  const { open, high, low, close, volume } = bar as Record<'open' | 'high' | 'low' | 'close' | 'volume', number>;
  if (![open, high, low, close, volume].every(Number.isFinite)) return false;
  if (bar.amount !== undefined && !Number.isFinite(bar.amount)) return false;
  return open > 0 && close > 0 && low > 0 && volume >= 0 && high >= Math.max(open, close) && low <= Math.min(open, close);
};

/** Drops invalid bars and keeps the last bar per date, sorted ascending, matching the CSV importer. */
const usableBars = (raw: unknown[]): Bar[] => {
  const byDate = new Map<string, Bar>();
  for (const value of raw) if (isBar(value)) byDate.set(value.date, value);
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
};

/**
 * Local JSON storage under the app's userData directory:
 *   settings.json, watchlist.json, cache/quotes.json,
 *   cache/bars/<SYMBOL>.json, csv/<SYMBOL>.json
 * Writes are atomic (temp file + rename). Missing files fall back to defaults;
 * corrupt files are renamed to `<file>.corrupt` so they are never overwritten.
 * Other read errors are thrown so that a transient failure cannot replace data.
 */
export class JsonStore implements DataCacheStore {
  private readonly csvCache = new Map<string, { mtimeMs: number; bars: Bar[] | null }>();

  constructor(private readonly root: string) {}

  private read<T>(relative: string, fallback: T): T {
    const file = join(this.root, relative);
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return fallback;
      throw error;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      renameSync(file, `${file}.corrupt`);
      return fallback;
    }
  }

  private write(relative: string, data: unknown): void {
    const target = join(this.root, relative);
    mkdirSync(dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(data), 'utf8');
    renameSync(temp, target);
  }

  loadSettings(): Settings {
    return sanitizeSettings(this.read<unknown>('settings.json', null));
  }

  saveSettings(settings: Settings): void {
    this.write('settings.json', settings);
  }

  loadWatchlist(): Security[] {
    const raw = this.read<unknown>('watchlist.json', null);
    if (!Array.isArray(raw)) return MAJOR_INDICES.map((item) => ({ ...item }));
    const seen = new Set<string>();
    const list: Security[] = [];
    for (const item of raw as Partial<Security>[]) {
      if (!item || !isValidSymbol(item.symbol) || seen.has(item.symbol)) continue;
      seen.add(item.symbol);
      list.push({ symbol: item.symbol, name: typeof item.name === 'string' ? item.name : item.symbol, kind: kindOf(item.symbol) });
    }
    return list;
  }

  saveWatchlist(list: Security[]): void {
    this.write('watchlist.json', list);
  }

  loadQuotes(): Record<string, Quote> {
    const raw = this.read<unknown>('cache/quotes.json', null);
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, Quote>) : {};
  }

  saveQuotes(quotes: Record<string, Quote>): void {
    this.write('cache/quotes.json', quotes);
  }

  loadBars(symbol: string): StoredBars | null {
    if (!isValidSymbol(symbol)) return null;
    const raw = this.read<StoredBars | null>(`cache/bars/${symbol}.json`, null);
    return raw && Array.isArray(raw.bars) && raw.bars.length > 0 ? raw : null;
  }

  saveBars(symbol: string, stored: StoredBars): void {
    if (isValidSymbol(symbol)) this.write(`cache/bars/${symbol}.json`, stored);
  }

  loadCsvBars(symbol: string): Bar[] | null {
    if (!isValidSymbol(symbol)) return null;
    let mtimeMs: number;
    try {
      mtimeMs = statSync(join(this.root, 'csv', `${symbol}.json`)).mtimeMs;
    } catch {
      this.csvCache.delete(symbol);
      return null;
    }
    const cached = this.csvCache.get(symbol);
    if (cached && cached.mtimeMs === mtimeMs) return cached.bars;
    const raw = this.read<unknown>(`csv/${symbol}.json`, null);
    const usable = Array.isArray(raw) ? usableBars(raw) : [];
    const bars = usable.length > 0 ? usable : null;
    this.csvCache.set(symbol, { mtimeMs, bars });
    return bars;
  }

  saveCsvBars(symbol: string, bars: Bar[]): void {
    if (!isValidSymbol(symbol)) return;
    this.csvCache.delete(symbol);
    this.write(`csv/${symbol}.json`, bars);
  }

  removeCsvBars(symbol: string): void {
    if (!isValidSymbol(symbol)) return;
    this.csvCache.delete(symbol);
    rmSync(join(this.root, 'csv', `${symbol}.json`), { force: true });
  }

  listCsvSymbols(): string[] {
    try {
      return readdirSync(join(this.root, 'csv'))
        .map((file) => file.replace(/\.json$/, ''))
        .filter(isValidSymbol)
        .sort();
    } catch {
      return [];
    }
  }
}
