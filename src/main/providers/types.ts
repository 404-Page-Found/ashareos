import type { Bar, ProviderErrorKind, ProviderId, Quote, Security } from '../../shared/types';

export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface DataProvider {
  readonly id: ProviderId;
  /** May return fewer quotes than requested; the caller falls back for the rest. */
  fetchQuotes(symbols: string[]): Promise<Quote[]>;
  /** Daily bars, oldest first, at most `limit`. */
  fetchDailyBars(symbol: string, limit: number): Promise<Bar[]>;
  search?(query: string): Promise<Security[]>;
}

export interface HttpClient {
  getText(url: string, options?: { encoding?: 'utf-8' | 'gbk' }): Promise<string>;
}

export const finite = (value: unknown): number => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : 0;
};
