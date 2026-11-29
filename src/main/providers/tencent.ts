/**
 * Tencent (腾讯证券) public quote endpoints: qt.gtimg.cn for quotes (GBK text),
 * web.ifzq.gtimg.cn for daily bars (JSON) and smartbox.gtimg.cn for search.
 * All are undocumented endpoints used by Tencent's own web pages.
 */
import { kindOf, splitSymbol } from '../../shared/symbols';
import type { Bar, Quote, Security } from '../../shared/types';
import type { RateLimiter } from './limits';
import { ProviderError, finite } from './types';
import type { DataProvider, HttpClient } from './types';

const QUOTE_URL = 'https://qt.gtimg.cn/q=';
const KLINE_URL = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get';
const SEARCH_URL = 'https://smartbox.gtimg.cn/s3/';

export const toTencentCode = (symbol: string): string => {
  const { market, code } = splitSymbol(symbol);
  return `${market.toLowerCase()}${code}`;
};

/** "20261127150003" (China time) → ISO string. */
function parseTimestamp(raw: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(raw);
  if (!m) return null;
  const date = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+08:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Lines look like `v_sh600519="1~贵州茅台~600519~price~prevClose~open~volume~…";`.
 * Field 30 is the timestamp, 31/32 change and change %, 33/34 high/low,
 * 35 "price/volume/amount(yuan)", 37 amount in 万元.
 */
export function parseTencentQuotes(text: string, symbols: string[]): Quote[] {
  const wanted = new Map(symbols.map((symbol) => [toTencentCode(symbol), symbol]));
  const quotes: Quote[] = [];
  for (const match of text.matchAll(/v_([a-z]{2}\d{6})="([^"]*)"/g)) {
    const symbol = wanted.get(match[1]!);
    const fields = match[2]!.split('~');
    if (!symbol || fields.length < 38) continue;
    const time = parseTimestamp(fields[30] ?? '');
    if (!time) continue;
    const exactAmount = finite((fields[35] ?? '').split('/')[2]);
    quotes.push({
      symbol,
      name: fields[1] || symbol,
      price: finite(fields[3]),
      prevClose: finite(fields[4]),
      open: finite(fields[5]),
      volume: finite(fields[6]),
      change: finite(fields[31]),
      changePct: finite(fields[32]),
      high: finite(fields[33]),
      low: finite(fields[34]),
      amount: exactAmount > 0 ? exactAmount : finite(fields[37]) * 10_000,
      time,
      source: 'tencent',
      stale: false,
    });
  }
  return quotes;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Rows are [date, open, close, high, low, volume, …]; stocks use `qfqday`, indices `day`. */
export function parseTencentBars(text: string, symbol: string): Bar[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ProviderError('parse', 'response is not JSON');
  }
  const data = isRecord(body) ? body.data : null;
  const entry = isRecord(data) ? data[toTencentCode(symbol)] : null;
  const rows = isRecord(entry) ? (entry.qfqday ?? entry.day) : null;
  if (!Array.isArray(rows)) throw new ProviderError('empty', 'no kline data');
  const bars: Bar[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const [date, open, close, high, low, volume] = row as unknown[];
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !(finite(close) > 0)) continue;
    bars.push({ date, open: finite(open), high: finite(high), low: finite(low), close: finite(close), volume: finite(volume) });
  }
  return bars;
}

/** `v_hint="sh~600519~\u8d35\u5dde\u8305\u53f0~gzmt~GP-A^…"`; "N" means no match. */
export function parseTencentSearch(text: string): Security[] {
  const match = /v_hint="([^"]*)"/.exec(text);
  if (!match) throw new ProviderError('parse', 'unexpected search response');
  const items: Security[] = [];
  for (const entry of match[1]!.split('^')) {
    const [market, code, rawName, , type] = entry.split('~');
    if (!market || !code || !rawName || !type) continue;
    if (!['sh', 'sz', 'bj'].includes(market) || !/^\d{6}$/.test(code)) continue;
    if (type !== 'ZS' && !type.startsWith('GP-A')) continue;
    const symbol = `${market.toUpperCase()}${code}`;
    const name = rawName.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    items.push({ symbol, name, kind: type === 'ZS' ? 'index' : kindOf(symbol) });
  }
  return items;
}

export function createTencentProvider(http: HttpClient, limiter: RateLimiter): DataProvider {
  return {
    id: 'tencent',
    async fetchQuotes(symbols) {
      const url = `${QUOTE_URL}${symbols.map(toTencentCode).join(',')}`;
      return parseTencentQuotes(await limiter.schedule(() => http.getText(url, { encoding: 'gbk' })), symbols);
    },
    async fetchDailyBars(symbol, limit) {
      const url = `${KLINE_URL}?param=${toTencentCode(symbol)},day,,,${limit},qfq`;
      return parseTencentBars(await limiter.schedule(() => http.getText(url)), symbol);
    },
    async search(query) {
      const url = `${SEARCH_URL}?v=2&q=${encodeURIComponent(query)}&t=all`;
      return parseTencentSearch(await limiter.schedule(() => http.getText(url)));
    },
  };
}
