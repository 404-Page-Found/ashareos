/**
 * Combines the providers: priority order with fallback, short-lived in-memory
 * caching, de-duplication of concurrent requests, and a persistent cache that
 * keeps the app usable offline.
 */
import { isAShare, isValidSymbol, kindOf, normalizeSymbol } from '../../shared/symbols';
import type {
  Bar,
  BarsResult,
  ProviderFailure,
  ProviderId,
  Quote,
  QuotesResult,
  SearchResult,
  Security,
} from '../../shared/types';
import { TtlCache } from './limits';
import { ProviderError } from './types';
import type { DataProvider } from './types';

export const QUOTE_TTL_MS = 3_000;
export const BARS_TTL_MS = 60_000;
export const BARS_LIMIT = 500;
export const MAX_QUOTE_SYMBOLS = 100;

export interface StoredBars {
  bars: Bar[];
  source: ProviderId;
  fetchedAt: string;
}

/** Persistent cache; implemented on JSON files in the main process. */
export interface DataCacheStore {
  loadQuotes(): Record<string, Quote>;
  saveQuotes(quotes: Record<string, Quote>): void;
  loadBars(symbol: string): StoredBars | null;
  saveBars(symbol: string, stored: StoredBars): void;
}

export interface DataServiceOptions {
  providers: Partial<Record<ProviderId, DataProvider>>;
  store: DataCacheStore;
  priority: () => ProviderId[];
  now?: () => number;
}

interface QuoteBatch {
  quotes: Map<string, Quote>;
  errors: ProviderFailure[];
}

function toFailure(provider: ProviderId, error: unknown): ProviderFailure {
  if (error instanceof ProviderError) return { provider, kind: error.kind, message: error.message };
  return { provider, kind: 'parse', message: error instanceof Error ? error.message : String(error) };
}

export class DataService {
  private readonly providers: Partial<Record<ProviderId, DataProvider>>;
  private readonly store: DataCacheStore;
  private readonly priority: () => ProviderId[];
  private readonly now: () => number;
  private readonly quoteCache: TtlCache<Quote>;
  private readonly barsCache: TtlCache<BarsResult>;
  private readonly quotesInFlight = new Map<string, Promise<QuoteBatch>>();
  private readonly barsInFlight = new Map<string, Promise<BarsResult>>();
  /** Bumped by every invalidation so requests started before it do not write to the caches. */
  private generation = 0;
  private persistedQuotes: Record<string, Quote> | null = null;

  constructor(options: DataServiceOptions) {
    this.providers = options.providers;
    this.store = options.store;
    this.priority = options.priority;
    this.now = options.now ?? Date.now;
    this.quoteCache = new TtlCache(QUOTE_TTL_MS, this.now);
    this.barsCache = new TtlCache(BARS_TTL_MS, this.now);
  }

  private ordered(): DataProvider[] {
    return this.priority()
      .map((id) => this.providers[id])
      .filter((p): p is DataProvider => p !== undefined);
  }

  /** Drop in-memory results, e.g. after the provider order or imported data changed. */
  invalidate(symbol?: string): void {
    this.generation++;
    this.quotesInFlight.clear();
    this.barsInFlight.clear();
    if (symbol) {
      this.quoteCache.delete(symbol);
      this.barsCache.delete(symbol);
    } else {
      this.quoteCache.clear();
      this.barsCache.clear();
    }
  }

  async getQuotes(input: string[]): Promise<QuotesResult> {
    const symbols = [...new Set(input.filter(isValidSymbol))];
    const found = new Map<string, Quote>();
    const batches = new Set<Promise<QuoteBatch>>();
    const toFetch: string[] = [];
    for (const symbol of symbols) {
      const cached = this.quoteCache.get(symbol);
      if (cached) {
        found.set(symbol, cached);
        continue;
      }
      const inFlight = this.quotesInFlight.get(symbol);
      if (inFlight) batches.add(inFlight);
      else toFetch.push(symbol);
    }

    for (let i = 0; i < toFetch.length; i += MAX_QUOTE_SYMBOLS) {
      const batch = toFetch.slice(i, i + MAX_QUOTE_SYMBOLS);
      const request: Promise<QuoteBatch> = this.fetchQuoteBatch(batch, this.generation).finally(() => {
        for (const symbol of batch) {
          if (this.quotesInFlight.get(symbol) === request) this.quotesInFlight.delete(symbol);
        }
      });
      for (const symbol of batch) this.quotesInFlight.set(symbol, request);
      batches.add(request);
    }

    const errors: ProviderFailure[] = [];
    const wanted = new Set(symbols);
    for (const outcome of await Promise.all(batches)) {
      errors.push(...outcome.errors);
      for (const [symbol, quote] of outcome.quotes) {
        if (wanted.has(symbol)) found.set(symbol, quote);
      }
    }

    const persisted = this.readPersistedQuotes();
    const missing: string[] = [];
    for (const symbol of symbols) {
      if (found.has(symbol)) continue;
      const fallback = persisted?.[symbol];
      // Imported CSV history is only served from its own store, never as a live-quote fallback.
      if (fallback && fallback.source !== 'csv') found.set(symbol, { ...fallback, stale: true });
      else missing.push(symbol);
    }

    return {
      quotes: symbols.flatMap((symbol) => found.get(symbol) ?? []),
      missing,
      errors,
      fetchedAt: new Date(this.now()).toISOString(),
    };
  }

  private async fetchQuoteBatch(symbols: string[], generation: number): Promise<QuoteBatch> {
    const quotes = new Map<string, Quote>();
    const errors: ProviderFailure[] = [];
    let remaining = symbols;
    for (const provider of this.ordered()) {
      if (remaining.length === 0) break;
      try {
        const fetched = await provider.fetchQuotes(remaining);
        const wanted = new Set(remaining);
        let matched = 0;
        for (const quote of fetched) {
          if (!wanted.has(quote.symbol) || quotes.has(quote.symbol)) continue;
          quotes.set(quote.symbol, quote);
          matched++;
        }
        if (matched === 0) errors.push({ provider: provider.id, kind: 'empty', message: 'no quotes returned' });
        remaining = remaining.filter((symbol) => !quotes.has(symbol));
      } catch (error) {
        const failure = toFailure(provider.id, error);
        if (failure.kind !== 'unsupported') errors.push(failure);
      }
    }
    if (generation === this.generation && quotes.size > 0) {
      for (const quote of quotes.values()) this.quoteCache.set(quote.symbol, quote);
      this.persistQuotes([...quotes.values()]);
    }
    return { quotes, errors };
  }

  private readPersistedQuotes(): Record<string, Quote> | null {
    if (this.persistedQuotes === null) {
      try {
        this.persistedQuotes = this.store.loadQuotes();
      } catch (error) {
        console.warn('Could not read the persisted quote cache:', error);
        return null;
      }
    }
    return this.persistedQuotes;
  }

  private persistQuotes(fresh: Quote[]): void {
    // An unreadable cache is left untouched rather than overwritten with partial data.
    const persisted = this.readPersistedQuotes();
    if (!persisted) return;
    let changed = false;
    for (const quote of fresh) {
      if (quote.source === 'csv') continue;
      // Imported history must not replace a newer persisted quote.
      const existing = persisted[quote.symbol];
      if (existing && Date.parse(existing.time) > Date.parse(quote.time)) continue;
      if (existing && JSON.stringify(existing) === JSON.stringify(quote)) continue;
      persisted[quote.symbol] = quote;
      changed = true;
    }
    if (!changed) return;
    try {
      this.store.saveQuotes(persisted);
    } catch (error) {
      // Best-effort: the live quotes are still returned when the cache file cannot be written.
      console.warn('Could not write the persisted quote cache:', error);
    }
  }

  getBars(symbol: string): Promise<BarsResult> {
    if (!isValidSymbol(symbol)) {
      return Promise.resolve({ symbol: String(symbol), bars: [], source: null, fetchedAt: null, stale: false, errors: [] });
    }
    const cached = this.barsCache.get(symbol);
    if (cached) return Promise.resolve(cached);
    const pending = this.barsInFlight.get(symbol);
    if (pending) return pending;
    const request: Promise<BarsResult> = this.loadBars(symbol, this.generation).finally(() => {
      if (this.barsInFlight.get(symbol) === request) this.barsInFlight.delete(symbol);
    });
    this.barsInFlight.set(symbol, request);
    return request;
  }

  private async loadBars(symbol: string, generation: number): Promise<BarsResult> {
    const errors: ProviderFailure[] = [];
    for (const provider of this.ordered()) {
      try {
        const bars = await provider.fetchDailyBars(symbol, BARS_LIMIT);
        if (bars.length === 0) {
          errors.push({ provider: provider.id, kind: 'empty', message: 'no bars returned' });
          continue;
        }
        const fetchedAt = new Date(this.now()).toISOString();
        const result: BarsResult = { symbol, bars, source: provider.id, fetchedAt, stale: false, errors };
        if (generation === this.generation) {
          // Imported CSV data already lives in its own store.
          if (provider.id !== 'csv') {
            try {
              this.store.saveBars(symbol, { bars, source: provider.id, fetchedAt });
            } catch {
              // Best-effort: the fetched bars are still returned when the cache file cannot be written.
            }
          }
          this.barsCache.set(symbol, result);
        }
        return result;
      } catch (error) {
        const failure = toFailure(provider.id, error);
        if (failure.kind !== 'unsupported') errors.push(failure);
      }
    }
    const stored = this.store.loadBars(symbol);
    if (stored) return { symbol, bars: stored.bars, source: stored.source, fetchedAt: stored.fetchedAt, stale: true, errors };
    return { symbol, bars: [], source: null, fetchedAt: null, stale: false, errors };
  }

  /**
   * Search by name/pinyin/code through providers that support it. A query that
   * is itself a valid code is always offered, so securities can be added even
   * when search is unavailable.
   */
  async search(query: string): Promise<SearchResult> {
    const text = query.trim().slice(0, 30);
    if (text === '') return { items: [], errors: [] };
    const items: Security[] = [];
    const errors: ProviderFailure[] = [];
    // Providers cover different markets, so every enabled one is asked and the results merged.
    for (const provider of this.ordered()) {
      if (!provider.search) continue;
      try {
        for (const item of await provider.search(text)) {
          if (!items.some((existing) => existing.symbol === item.symbol)) items.push(item);
        }
      } catch (error) {
        errors.push(toFailure(provider.id, error));
      }
    }
    const direct = normalizeSymbol(text);
    if (direct && !items.some((item) => item.symbol === direct)) {
      const { quotes } = await this.getQuotes([direct]);
      // Outside the A-share code ranges a typed code is only offered when some source knows it.
      if (quotes[0] || isAShare(direct)) items.unshift({ symbol: direct, name: quotes[0]?.name ?? direct, kind: kindOf(direct) });
    }
    return { items: items.slice(0, 20), errors };
  }
}
