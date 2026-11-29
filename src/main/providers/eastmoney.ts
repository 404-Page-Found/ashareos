/**
 * Eastmoney (东方财富) public quote endpoints.
 *
 * These are the undocumented JSON endpoints used by Eastmoney's own web pages.
 * Anonymous requests to push2.eastmoney.com are redirected by Eastmoney to
 * push2delay.eastmoney.com; we follow that redirect, so quotes may be delayed.
 */
import { splitSymbol } from '../../shared/symbols';
import type { Bar, Quote } from '../../shared/types';
import type { RateLimiter } from './limits';
import { ProviderError, finite } from './types';
import type { DataProvider, HttpClient } from './types';

const QUOTE_URL = 'https://push2.eastmoney.com/api/qt/ulist.np/get';
const KLINE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
const QUOTE_FIELDS = 'f2,f3,f4,f5,f6,f12,f13,f14,f15,f16,f17,f18,f124';

/** Eastmoney market id: 1 = Shanghai, 0 = Shenzhen and Beijing. */
export function toSecId(symbol: string): string {
  const { market, code } = splitSymbol(symbol);
  return `${market === 'SH' ? 1 : 0}.${code}`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError('parse', 'response is not JSON');
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function parseEastmoneyQuotes(text: string, symbols: string[]): Quote[] {
  const body = parseJson(text);
  const data = isRecord(body) ? body.data : null;
  const diff = isRecord(data) ? data.diff : null;
  if (!Array.isArray(diff)) throw new ProviderError('empty', 'no quote data');
  const bySecId = new Map(symbols.map((symbol) => [toSecId(symbol), symbol]));
  const quotes: Quote[] = [];
  for (const row of diff) {
    if (!isRecord(row)) continue;
    const symbol = bySecId.get(`${finite(row.f13)}.${String(row.f12)}`);
    const timestamp = finite(row.f124);
    if (!symbol || timestamp <= 0) continue;
    quotes.push({
      symbol,
      name: String(row.f14 ?? symbol),
      price: finite(row.f2),
      change: finite(row.f4),
      changePct: finite(row.f3),
      volume: finite(row.f5),
      amount: finite(row.f6),
      high: finite(row.f15),
      low: finite(row.f16),
      open: finite(row.f17),
      prevClose: finite(row.f18),
      time: new Date(timestamp * 1000).toISOString(),
      source: 'eastmoney',
      stale: false,
    });
  }
  return quotes;
}

/** Each kline row is "date,open,close,high,low,volume,amount". */
export function parseEastmoneyBars(text: string): Bar[] {
  const body = parseJson(text);
  const data = isRecord(body) ? body.data : null;
  const klines = isRecord(data) ? data.klines : null;
  if (!Array.isArray(klines)) throw new ProviderError('empty', 'no kline data');
  const bars: Bar[] = [];
  for (const row of klines) {
    if (typeof row !== 'string') continue;
    const [date, open, close, high, low, volume, amount] = row.split(',');
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !(finite(close) > 0)) continue;
    bars.push({ date, open: finite(open), high: finite(high), low: finite(low), close: finite(close), volume: finite(volume), amount: finite(amount) });
  }
  return bars;
}

export function createEastmoneyProvider(http: HttpClient, limiter: RateLimiter): DataProvider {
  return {
    id: 'eastmoney',
    async fetchQuotes(symbols) {
      const secids = symbols.map(toSecId).join(',');
      const url = `${QUOTE_URL}?fltt=2&invt=2&secids=${secids}&fields=${QUOTE_FIELDS}`;
      return parseEastmoneyQuotes(await limiter.schedule(() => http.getText(url)), symbols);
    },
    async fetchDailyBars(symbol, limit) {
      // fqt=1: forward-adjusted (前复权) prices; klt=101: daily.
      const url = `${KLINE_URL}?secid=${toSecId(symbol)}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57&klt=101&fqt=1&end=20500101&lmt=${limit}`;
      return parseEastmoneyBars(await limiter.schedule(() => http.getText(url)));
    },
  };
}
