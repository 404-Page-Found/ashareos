import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sanitizeSettings } from '../shared/settings';
import { MAJOR_INDICES, isValidSymbol, kindOf } from '../shared/symbols';
import type { Bar, Quote, Security, Settings } from '../shared/types';
import type { DataCacheStore, StoredBars } from './providers/dataService';

/**
 * Local JSON storage under the app's userData directory:
 *   settings.json, watchlist.json, cache/quotes.json,
 *   cache/bars/<SYMBOL>.json, csv/<SYMBOL>.json
 * Writes are atomic (temp file + rename); unreadable files fall back to defaults.
 */
export class JsonStore implements DataCacheStore {
  constructor(private readonly root: string) {}

  private read<T>(relative: string, fallback: T): T {
    try {
      return JSON.parse(readFileSync(join(this.root, relative), 'utf8')) as T;
    } catch {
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
    const raw = this.read<Bar[] | null>(`csv/${symbol}.json`, null);
    return Array.isArray(raw) ? raw : null;
  }

  saveCsvBars(symbol: string, bars: Bar[]): void {
    if (isValidSymbol(symbol)) this.write(`csv/${symbol}.json`, bars);
  }

  removeCsvBars(symbol: string): void {
    if (isValidSymbol(symbol)) rmSync(join(this.root, 'csv', `${symbol}.json`), { force: true });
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
