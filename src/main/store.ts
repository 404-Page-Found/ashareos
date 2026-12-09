import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { isValidBar, normalizeBars } from '../shared/csv';
import { sanitizeSettings } from '../shared/settings';
import { MAJOR_INDICES, isValidSymbol, kindOf } from '../shared/symbols';
import type { Bar, Quote, Security, Settings } from '../shared/types';
import type { DataCacheStore, StoredBars } from './providers/dataService';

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

  private readonly base: string;

  constructor(root: string) {
    this.base = resolve(root);
  }

  /** Resolve a store-relative path and refuse anything that escapes the store root. */
  private resolveInside(...segments: string[]): string {
    const target = resolve(this.base, ...segments);
    if (!target.startsWith(this.base + sep)) throw new Error('path escapes the store root');
    return target;
  }

  /** A symbol used in a file name must be a plain token, never a path. */
  private symbolFile(dir: string, symbol: string): string {
    if (!/^[A-Za-z0-9._-]+$/.test(symbol)) throw new Error('invalid symbol for file name');
    return this.resolveInside(dir, `${symbol}.json`);
  }

  private read<T>(relative: string, fallback: T): T {
    return this.readFile(this.resolveInside(relative), fallback);
  }

  private readFile<T>(file: string, fallback: T): T {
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
    this.writeFile(this.resolveInside(relative), data);
  }

  private writeFile(target: string, data: unknown): void {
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
    const raw = this.readFile<StoredBars | null>(this.symbolFile('cache/bars', symbol), null);
    return raw && Array.isArray(raw.bars) && raw.bars.length > 0 ? raw : null;
  }

  saveBars(symbol: string, stored: StoredBars): void {
    if (isValidSymbol(symbol)) this.writeFile(this.symbolFile('cache/bars', symbol), stored);
  }

  loadCsvBars(symbol: string): Bar[] | null {
    if (!isValidSymbol(symbol)) return null;
    let mtimeMs: number;
    try {
      mtimeMs = statSync(this.symbolFile('csv', symbol)).mtimeMs;
    } catch {
      this.csvCache.delete(symbol);
      return null;
    }
    const cached = this.csvCache.get(symbol);
    if (cached && cached.mtimeMs === mtimeMs) return cached.bars;
    const raw = this.readFile<unknown>(this.symbolFile('csv', symbol), null);
    const usable = Array.isArray(raw) ? normalizeBars(raw.filter(isValidBar)) : [];
    const bars = usable.length > 0 ? usable : null;
    this.csvCache.set(symbol, { mtimeMs, bars });
    return bars;
  }

  saveCsvBars(symbol: string, bars: Bar[]): void {
    if (!isValidSymbol(symbol)) return;
    this.csvCache.delete(symbol);
    this.writeFile(this.symbolFile('csv', symbol), bars);
  }

  removeCsvBars(symbol: string): void {
    if (!isValidSymbol(symbol)) return;
    this.csvCache.delete(symbol);
    rmSync(this.symbolFile('csv', symbol), { force: true });
  }

  listCsvSymbols(): string[] {
    try {
      return readdirSync(this.resolveInside('csv'))
        .map((file) => file.replace(/\.json$/, ''))
        .filter(isValidSymbol)
        .sort();
    } catch {
      return [];
    }
  }
}
