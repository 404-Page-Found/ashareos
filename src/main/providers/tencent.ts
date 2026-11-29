/**
 * Tencent (腾讯证券) public quote endpoints: qt.gtimg.cn for quotes (GBK text),
 * web.ifzq.gtimg.cn for daily bars (JSON) and smartbox.gtimg.cn for search.
 * All are undocumented endpoints used by Tencent's own web pages. They cover
 * Shanghai/Shenzhen/Beijing listings, Hong Kong and US stocks and indices.
 */
import { wallTimeToInstant } from '../../shared/preclose';
import { isValidSymbol, kindOf, parseSymbol } from '../../shared/symbols';
import type { Market } from '../../shared/symbols';
import type { Bar, Quote, Security } from '../../shared/types';
import type { RateLimiter } from './limits';
import { ProviderError, finite } from './types';
import type { DataProvider, HttpClient } from './types';

const QUOTE_URL = 'https://qt.gtimg.cn/q=';
const KLINE_BASE = 'https://web.ifzq.gtimg.cn/appstock/app';
const SEARCH_URL = 'https://smartbox.gtimg.cn/s3/';

const KLINE_PATH: Partial<Record<Market, string>> = {
  SH: 'fqkline',
  SZ: 'fqkline',
  BJ: 'fqkline',
  HK: 'hkfqkline',
  US: 'usfqkline',
};
/** Time zone of the timestamp in a quote line. */
const QUOTE_TIME_ZONE: Partial<Record<Market, string>> = {
  SH: 'Asia/Shanghai',
  SZ: 'Asia/Shanghai',
  BJ: 'Asia/Shanghai',
  HK: 'Asia/Hong_Kong',
  US: 'America/New_York',
};

/** Code used by the kline endpoint, e.g. sh600519, hk00700, usAAPL.OQ; null when Tencent has no such market. */
export function toTencentCode(symbol: string): string | null {
  const parsed = parseSymbol(symbol);
  if (!parsed || !KLINE_PATH[parsed.market]) return null;
  return `${parsed.market.toLowerCase()}${parsed.code}`;
}

/** The quote endpoint wants US tickers without the exchange suffix: usAAPL.OQ → usAAPL. */
export function toTencentQuoteCode(symbol: string): string | null {
  const code = toTencentCode(symbol);
  if (!code) return null;
  if (!code.startsWith('us') || code.startsWith('us.')) return code;
  const dot = code.lastIndexOf('.');
  return dot > 2 ? code.slice(0, dot) : code;
}

/** "20261127150003", "2026/11/27 16:09:04" or "2026-11-27 13:00:01", in the market's local time. */
function parseTimestamp(raw: string, timeZone: string): string | null {
  const m = /^(\d{4})\D?(\d{2})\D?(\d{2})\D?(\d{2})\D?(\d{2})\D?(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  const instant = wallTimeToInstant({ year, month, day, hour, minute, second }, timeZone);
  return Number.isNaN(instant.getTime()) ? null : instant.toISOString();
}

/**
 * Lines look like `v_sh600519="1~贵州茅台~600519~price~prevClose~open~volume~…";`.
 * Field 30 is the timestamp, 31/32 change and change %, 33/34 high/low.
 * A-share lines carry "price/volume/amount(yuan)" in field 35 and the amount
 * in 万元 in field 37; Hong Kong and US lines carry the plain amount in 37.
 */
export function parseTencentQuotes(text: string, symbols: string[]): Quote[] {
  const wanted = new Map<string, string[]>();
  for (const symbol of symbols) {
    const code = toTencentQuoteCode(symbol);
    if (code) wanted.set(code, [...(wanted.get(code) ?? []), symbol]);
  }
  const quotes: Quote[] = [];
  for (const match of text.matchAll(/v_([A-Za-z0-9._]+)="([^"]*)"/g)) {
    const matched = wanted.get(match[1]!) ?? [];
    const fields = match[2]!.split('~');
    const price = finite(fields[3]);
    if (matched.length === 0 || fields.length < 38 || !(price > 0)) continue;
    for (const symbol of matched) {
      const time = parseTimestamp(fields[30] ?? '', QUOTE_TIME_ZONE[parseSymbol(symbol)!.market]!);
      if (!time) continue;
      let amount = finite(fields[37]);
      const market = parseSymbol(symbol)?.market;
      // A-share and B-share listings on SH/SZ/BJ alike report turnover in 万元 with an exact yuan figure in field 35.
      if (market === 'SH' || market === 'SZ' || market === 'BJ') {
        const exact = finite((fields[35] ?? '').split('/')[2]);
        amount = exact > 0 ? exact : amount * 10_000;
      }
      quotes.push({
        symbol,
        name: fields[1] || symbol,
        price,
        prevClose: finite(fields[4]),
        open: finite(fields[5]),
        volume: finite(fields[6]),
        change: finite(fields[31]),
        changePct: finite(fields[32]),
        high: finite(fields[33]),
        low: finite(fields[34]),
        amount,
        time,
        source: 'tencent',
        stale: false,
      });
    }
  }
  return quotes;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Rows are [date, open, close, high, low, volume, …] under `qfqday` (adjusted) or `day`. */
export function parseTencentBars(text: string, symbol: string): Bar[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ProviderError('parse', 'response is not JSON');
  }
  const data = isRecord(body) ? body.data : null;
  const code = toTencentCode(symbol);
  const entry = isRecord(data) && code ? data[code] : null;
  const rows = isRecord(entry) ? (entry.qfqday ?? entry.day) : null;
  if (!Array.isArray(rows)) throw new ProviderError('empty', 'no kline data');
  const bars: Bar[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const [date, open, close, high, low, volume] = row as unknown[];
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !(finite(open) > 0 && finite(high) > 0 && finite(low) > 0 && finite(close) > 0)) continue;
    bars.push({ date, open: finite(open), high: finite(high), low: finite(low), close: finite(close), volume: finite(volume) });
  }
  return bars;
}

/** `v_hint="sh~600519~\u8d35\u5dde\u8305\u53f0~gzmt~GP-A^hk~00700~…^us~aapl.oq~…"`; "N" means no match. */
export function parseTencentSearch(text: string): Security[] {
  const match = /v_hint="([^"]*)"/.exec(text);
  if (!match) throw new ProviderError('parse', 'unexpected search response');
  const items: Security[] = [];
  for (const entry of match[1]!.split('^')) {
    const [market, code, rawName] = entry.split('~');
    if (!market || !code || !rawName) continue;
    // Other prefixes (e.g. jj, open-end funds) have no quotes or daily bars here.
    if (!['sh', 'sz', 'bj', 'hk', 'us'].includes(market)) continue;
    const symbol = `${market}${code}`.toUpperCase();
    if (!isValidSymbol(symbol)) continue;
    const name = rawName.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    items.push({ symbol, name, kind: kindOf(symbol) });
  }
  return items;
}

const unsupported = () => new ProviderError('unsupported', 'market not available from Tencent');

export function createTencentProvider(http: HttpClient, limiter: RateLimiter): DataProvider {
  return {
    id: 'tencent',
    async fetchQuotes(symbols) {
      const codes = symbols.flatMap((symbol) => toTencentQuoteCode(symbol) ?? []);
      if (codes.length === 0) throw unsupported();
      const url = `${QUOTE_URL}${codes.join(',')}`;
      return parseTencentQuotes(await limiter.schedule(() => http.getText(url, { encoding: 'gbk' })), symbols);
    },
    async fetchDailyBars(symbol, limit) {
      const code = toTencentCode(symbol);
      const path = KLINE_PATH[parseSymbol(symbol)?.market ?? 'EM'];
      if (!code || !path) throw unsupported();
      const url = `${KLINE_BASE}/${path}/get?param=${code},day,,,${limit},qfq`;
      return parseTencentBars(await limiter.schedule(() => http.getText(url)), symbol);
    },
    async search(query) {
      const url = `${SEARCH_URL}?v=2&q=${encodeURIComponent(query)}&t=all`;
      return parseTencentSearch(await limiter.schedule(() => http.getText(url)));
    },
  };
}
