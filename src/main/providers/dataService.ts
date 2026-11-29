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
  private readonly barsInFlight = new Map<string, Promise<BarsResult>>();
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
    if (symbol) {
      this.quoteCache.delete(symbol);
      this.barsCache.delete(symbol);
    } else {
      this.quoteCache.clear();
      this.barsCache.clear();
    }
  }

  async getQuotes(input: string[]): Promise<QuotesResult> {
    const symbols = [...new Set(input.filter(isValidSymbol))].slice(0, MAX_QUOTE_SYMBOLS);
    const found = new Map<string, Quote>();
    const errors: ProviderFailure[] = [];
    let remaining: string[] = [];
    for (const symbol of symbols) {
      const cached = this.quoteCache.get(symbol);
      if (cached) found.set(symbol, cached);
      else remaining.push(symbol);
    }

    const fresh: Quote[] = [];
    for (const provider of this.ordered()) {
      if (remaining.length === 0) break;
      try {
        const quotes = await provider.fetchQuotes(remaining);
        const wanted = new Set(remaining);
        let matched = 0;
        for (const quote of quotes) {
          if (!wanted.has(quote.symbol) || found.has(quote.symbol)) continue;
          found.set(quote.symbol, quote);
          this.quoteCache.set(quote.symbol, quote);
          fresh.push(quote);
          matched++;
        }
        if (matched === 0) errors.push({ provider: provider.id, kind: 'empty', message: 'no quotes returned' });
        remaining = remaining.filter((symbol) => !found.has(symbol));
      } catch (error) {
        const failure = toFailure(provider.id, error);
        if (failure.kind !== 'unsupported') errors.push(failure);
      }
    }

    this.persistedQuotes ??= this.store.loadQuotes();
    if (fresh.length > 0) {
      for (const quote of fresh) this.persistedQuotes[quote.symbol] = quote;
      this.store.saveQuotes(this.persistedQuotes);
    }

    const missing: string[] = [];
    for (const symbol of remaining) {
      const persisted = this.persistedQuotes[symbol];
      if (persisted) found.set(symbol, { ...persisted, stale: true });
      else missing.push(symbol);
    }

    return {
      quotes: symbols.flatMap((symbol) => found.get(symbol) ?? []),
      missing,
      errors,
      fetchedAt: new Date(this.now()).toISOString(),
    };
  }

  getBars(symbol: string): Promise<BarsResult> {
    if (!isValidSymbol(symbol)) {
      return Promise.resolve({ symbol: String(symbol), bars: [], source: null, fetchedAt: null, stale: false, errors: [] });
    }
    const cached = this.barsCache.get(symbol);
    if (cached) return Promise.resolve(cached);
    const pending = this.barsInFlight.get(symbol);
    if (pending) return pending;
    const request = this.loadBars(symbol).finally(() => this.barsInFlight.delete(symbol));
    this.barsInFlight.set(symbol, request);
    return request;
  }

  private async loadBars(symbol: string): Promise<BarsResult> {
    const errors: ProviderFailure[] = [];
    for (const provider of this.ordered()) {
      try {
        const bars = await provider.fetchDailyBars(symbol, BARS_LIMIT);
        if (bars.length === 0) {
          errors.push({ provider: provider.id, kind: 'empty', message: 'no bars returned' });
          continue;
        }
        const fetchedAt = new Date(this.now()).toISOString();
        // Imported CSV data already lives in its own store.
        if (provider.id !== 'csv') this.store.saveBars(symbol, { bars, source: provider.id, fetchedAt });
        const result: BarsResult = { symbol, bars, source: provider.id, fetchedAt, stale: false, errors };
        this.barsCache.set(symbol, result);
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
