import type { Bar, Quote } from '../../shared/types';
import { ProviderError } from './types';
import type { DataProvider } from './types';

/**
 * Serves manually imported CSV history. It only knows symbols the user has
 * imported; for everything else it reports `unsupported` so the next provider
 * is tried without surfacing an error.
 */
export function createCsvProvider(loadBars: (symbol: string) => Bar[] | null): DataProvider {
  const required = (symbol: string): Bar[] => {
    const bars = loadBars(symbol);
    if (!bars || bars.length === 0) throw new ProviderError('unsupported', 'no CSV imported for this symbol');
    return bars;
  };
  return {
    id: 'csv',
    async fetchQuotes(symbols) {
      const quotes: Quote[] = [];
      for (const symbol of symbols) {
        const bars = loadBars(symbol);
        const last = bars?.at(-1);
        if (!bars || !last) continue;
        const prevClose = bars.at(-2)?.close ?? 0;
        quotes.push({
          symbol,
          name: symbol,
          price: last.close,
          prevClose,
          open: last.open,
          high: last.high,
          low: last.low,
          volume: last.volume,
          amount: last.amount ?? 0,
          change: prevClose > 0 ? last.close - prevClose : 0,
          changePct: prevClose > 0 ? (last.close / prevClose - 1) * 100 : 0,
          time: `${last.date}T15:00:00+08:00`,
          source: 'csv',
          stale: true,
        });
      }
      if (quotes.length === 0) throw new ProviderError('unsupported', 'no CSV imported for these symbols');
      return quotes;
    },
    async fetchDailyBars(symbol, limit) {
      return required(symbol).slice(-limit);
    },
  };
}
