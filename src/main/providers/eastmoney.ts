/**
 * Eastmoney (东方财富) public quote endpoints.
 *
 * These are the undocumented JSON endpoints used by Eastmoney's own web pages.
 * Anonymous requests to push2.eastmoney.com are redirected by Eastmoney to
 * push2delay.eastmoney.com; we follow that redirect, so quotes may be delayed.
 * Every instrument is addressed by a quote id "market.code" (1.600519,
 * 116.00700, 118.AU9999 …), which is what an `EM…` symbol carries verbatim.
 */
import { isValidSymbol, kindOf, parseSymbol } from '../../shared/symbols';
import type { Bar, Quote, Security } from '../../shared/types';
import type { RateLimiter } from './limits';
import { ProviderError, finite } from './types';
import type { DataProvider, HttpClient } from './types';

const QUOTE_URL = 'https://push2.eastmoney.com/api/qt/ulist.np/get';
const KLINE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
const FLOW_URL = 'https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get';
const SEARCH_URL = 'https://searchapi.eastmoney.com/api/suggest/get';
const QUOTE_FIELDS = 'f2,f3,f4,f5,f6,f12,f13,f14,f15,f16,f17,f18,f124';

/** Eastmoney market ids of the US exchanges, by the suffix used in `US…` symbols. */
const US_MARKETS: Record<string, string> = { OQ: '105', N: '106', AM: '107' };
const US_SUFFIX: Record<string, string> = { '105': 'OQ', '106': 'N', '107': 'AM' };

/**
 * Quote id for a symbol, or null when it cannot be derived (US indices and
 * US tickers on other venues use names that differ between the two sources).
 */
export function toSecId(symbol: string): string | null {
  const parsed = parseSymbol(symbol);
  if (!parsed) return null;
  const { market, code } = parsed;
  switch (market) {
    case 'SH':
      return `1.${code}`;
    case 'SZ':
    case 'BJ':
      return `0.${code}`;
    case 'HK':
      return /^\d+$/.test(code) ? `116.${code}` : `100.${code}`;
    case 'US': {
      const dot = code.lastIndexOf('.');
      const exchange = dot > 0 ? US_MARKETS[code.slice(dot + 1)] : undefined;
      return exchange ? `${exchange}.${code.slice(0, dot).replaceAll('.', '_')}` : null;
    }
    case 'EM':
      return code;
  }
}

/** The canonical symbol for an Eastmoney quote id, preferring the market-specific forms. */
export function fromSecId(secId: string): string | null {
  const dot = secId.indexOf('.');
  if (dot < 1) return null;
  const market = secId.slice(0, dot);
  const code = secId.slice(dot + 1);
  let symbol = `EM${secId}`;
  if (/^\d{6}$/.test(code) && market === '1') symbol = `SH${code}`;
  else if (/^\d{6}$/.test(code) && market === '0') symbol = `${/^[489]/.test(code) ? 'BJ' : 'SZ'}${code}`;
  else if (market === '116' && /^\d{5}$/.test(code)) symbol = `HK${code}`;
  else if (US_SUFFIX[market] && /^[A-Z0-9_]+$/.test(code)) symbol = `US${code.replaceAll('_', '.')}.${US_SUFFIX[market]}`;
  return isValidSymbol(symbol) ? symbol : null;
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
  const bySecId = new Map<string, string>();
  for (const symbol of symbols) {
    const secId = toSecId(symbol);
    if (secId) bySecId.set(secId, symbol);
  }
  const quotes: Quote[] = [];
  for (const row of diff) {
    if (!isRecord(row)) continue;
    const symbol = bySecId.get(`${finite(row.f13)}.${String(row.f12)}`);
    const timestamp = finite(row.f124);
    if (!symbol || timestamp <= 0 || !(finite(row.f2) > 0)) continue;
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

/** Each kline row is "date,open,close,high,low,volume,amount,amplitude,changePct,change,turnover%". */
export function parseEastmoneyBars(text: string): Bar[] {
  const body = parseJson(text);
  const data = isRecord(body) ? body.data : null;
  const klines = isRecord(data) ? data.klines : null;
  if (!Array.isArray(klines)) throw new ProviderError('empty', 'no kline data');
  const bars: Bar[] = [];
  for (const row of klines) {
    if (typeof row !== 'string') continue;
    const [date, open, close, high, low, volume, amount, , , , turnover] = row.split(',');
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !(finite(open) > 0 && finite(high) > 0 && finite(low) > 0 && finite(close) > 0)) continue;
    const bar: Bar = { date, open: finite(open), high: finite(high), low: finite(low), close: finite(close), volume: finite(volume), amount: finite(amount) };
    if (turnover !== undefined && turnover !== '' && Number.isFinite(Number(turnover))) bar.turnover = finite(turnover);
    bars.push(bar);
  }
  return bars;
}

/**
 * Each fflow daykline row is
 * "date,main net inflow,small net,medium net,large net,super-large net,…".
 * Only the main-force net inflow (主力净流入) is kept, in yuan.
 */
export function parseEastmoneyFlow(text: string): Map<string, number> {
  const body = parseJson(text);
  const data = isRecord(body) ? body.data : null;
  const klines = isRecord(data) ? data.klines : null;
  if (!Array.isArray(klines)) throw new ProviderError('empty', 'no capital flow data');
  const flow = new Map<string, number>();
  for (const row of klines) {
    if (typeof row !== 'string') continue;
    const [date, main] = row.split(',');
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || main === undefined || main === '') continue;
    const value = Number(main);
    if (Number.isFinite(value)) flow.set(date, value);
  }
  return flow;
}

/** Capital-flow history is published for stocks and funds, not for indices. */
function flowSupported(symbol: string): boolean {
  const kind = kindOf(symbol);
  return kind === 'stock' || kind === 'fund';
}

/** Suggest results carry the quote id of each match in `QuoteID`. */
export function parseEastmoneySearch(text: string): Security[] {
  const body = parseJson(text);
  const table = isRecord(body) ? body.QuotationCodeTable : null;
  const rows = isRecord(table) ? table.Data : null;
  if (rows === null || rows === undefined) return [];
  if (!Array.isArray(rows)) throw new ProviderError('parse', 'unexpected search response');
  const items: Security[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.QuoteID !== 'string' || typeof row.Name !== 'string') continue;
    const symbol = fromSecId(row.QuoteID);
    if (symbol) items.push({ symbol, name: row.Name, kind: kindOf(symbol) });
  }
  return items;
}

const unsupported = () => new ProviderError('unsupported', 'symbol has no Eastmoney quote id');

export function createEastmoneyProvider(http: HttpClient, limiter: RateLimiter): DataProvider {
  return {
    id: 'eastmoney',
    async fetchQuotes(symbols) {
      const secIds = symbols.flatMap((symbol) => toSecId(symbol) ?? []);
      if (secIds.length === 0) throw unsupported();
      const url = `${QUOTE_URL}?fltt=2&invt=2&secids=${secIds.map(encodeURIComponent).join(',')}&fields=${QUOTE_FIELDS}`;
      return parseEastmoneyQuotes(await limiter.schedule(() => http.getText(url)), symbols);
    },
    async fetchDailyBars(symbol, limit) {
      const secId = toSecId(symbol);
      if (!secId) throw unsupported();
      // fqt=1: forward-adjusted (前复权) prices; klt=101: daily.
      // f58–f61 add amplitude, change, changePct and the daily turnover rate (换手率).
      const url = `${KLINE_URL}?secid=${encodeURIComponent(secId)}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=101&fqt=1&end=20500101&lmt=${limit}`;
      const barsPromise = limiter.schedule(() => http.getText(url));
      if (!flowSupported(symbol)) return parseEastmoneyBars(await barsPromise);
      // Capital flow is best-effort and fetched in parallel, so a slow or
      // failing flow endpoint does not delay the ordinary bars.
      const flowUrl = `${FLOW_URL}?secid=${encodeURIComponent(secId)}&fields1=f1,f2,f3,f7&fields2=f51,f52&klt=101&lmt=${limit}`;
      const flowPromise = limiter
        .schedule(() => http.getText(flowUrl))
        .then(parseEastmoneyFlow)
        .catch(() => null);
      const bars = parseEastmoneyBars(await barsPromise);
      const flow = await flowPromise;
      if (flow) {
        for (const bar of bars) {
          const inflow = flow.get(bar.date);
          if (inflow !== undefined) bar.mainNetInflow = inflow;
        }
      }
      return bars;
    },
    async search(query) {
      const url = `${SEARCH_URL}?input=${encodeURIComponent(query)}&type=14&count=10`;
      return parseEastmoneySearch(await limiter.schedule(() => http.getText(url)));
    },
  };
}
