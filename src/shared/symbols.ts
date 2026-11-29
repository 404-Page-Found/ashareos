import type { Security, SecurityKind } from './types';

/**
 * Canonical symbols:
 *   SH600519 / SZ000001 / BJ920002   Shanghai, Shenzhen, Beijing (6-digit code)
 *   HK00700 / HKHSI                  Hong Kong stocks and indices
 *   USAAPL.OQ / US.DJI               US stocks (with exchange suffix) and indices
 *   EM118.AU9999                     anything else, by Eastmoney quote id (market.code)
 */
export type Market = 'SH' | 'SZ' | 'BJ' | 'HK' | 'US' | 'EM';

const MAX_SYMBOL_LENGTH = 24;
const PATTERNS: readonly [Market, RegExp][] = [
  ['SH', /^SH(\d{6})$/],
  ['SZ', /^SZ(\d{6})$/],
  ['BJ', /^BJ(\d{6})$/],
  ['HK', /^HK([A-Z0-9]{2,10})$/],
  ['US', /^US(\.?[A-Z0-9]+(?:\.[A-Z0-9]+)*)$/],
  ['EM', /^EM(\d{1,3}\.[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*)$/],
];

export const MAJOR_INDICES: readonly Security[] = [
  { symbol: 'SH000001', name: '上证指数', kind: 'index' },
  { symbol: 'SZ399001', name: '深证成指', kind: 'index' },
  { symbol: 'SZ399006', name: '创业板指', kind: 'index' },
  { symbol: 'SH000300', name: '沪深300', kind: 'index' },
  { symbol: 'SH000688', name: '科创50', kind: 'index' },
];

export function parseSymbol(symbol: unknown): { market: Market; code: string } | null {
  if (typeof symbol !== 'string' || symbol.length > MAX_SYMBOL_LENGTH) return null;
  for (const [market, pattern] of PATTERNS) {
    const m = pattern.exec(symbol);
    if (m) return { market, code: m[1]! };
  }
  return null;
}

export function isValidSymbol(value: unknown): value is string {
  return parseSymbol(value) !== null;
}

export function splitSymbol(symbol: string): { market: Market; code: string } {
  const parsed = parseSymbol(symbol);
  if (!parsed) throw new Error(`invalid symbol: ${symbol}`);
  return parsed;
}

/** Shanghai, Shenzhen and Beijing A-share listings; B shares (SH900xxx, SZ200xxx) trade in foreign currency and are excluded. */
export function isAShare(symbol: string): boolean {
  const parsed = parseSymbol(symbol);
  if (!parsed) return false;
  const { market, code } = parsed;
  if (market === 'SH') return !code.startsWith('900');
  if (market === 'SZ') return !code.startsWith('200');
  return market === 'BJ';
}

/** Best-effort classification from the code alone. */
export function kindOf(symbol: string): SecurityKind {
  const { market, code } = splitSymbol(symbol);
  switch (market) {
    case 'SH':
      if (code.startsWith('000')) return 'index';
      if (code.startsWith('5')) return 'fund';
      return /^(60|68|90)/.test(code) ? 'stock' : 'other';
    case 'SZ':
      if (code.startsWith('399')) return 'index';
      if (/^(15|16|18)/.test(code)) return 'fund';
      return /^(00|30|20)/.test(code) ? 'stock' : 'other';
    case 'BJ':
      return code.startsWith('899') ? 'index' : 'stock';
    case 'HK':
      return /^\d+$/.test(code) ? 'stock' : 'index';
    case 'US':
      return code.startsWith('.') ? 'index' : 'stock';
    case 'EM':
      // Eastmoney market 100 is its global index list.
      return code.startsWith('100.') ? 'index' : 'other';
  }
}

/**
 * Normalise user input to a canonical symbol, or null when it cannot be told
 * what is meant. A bare 6-digit code is treated as a stock or fund; indices
 * must carry a market prefix because e.g. 000001 is both 上证指数 (SH) and
 * 平安银行 (SZ). A bare 5-digit code is a Hong Kong stock. US tickers need
 * their exchange suffix, so they are found through search instead.
 */
export function normalizeSymbol(input: string): string | null {
  const raw = input.trim();
  // Eastmoney ids are case-sensitive, so they are handled before upper-casing.
  let m = /^(?:EM)?(\d{1,3}\.[A-Za-z][A-Za-z0-9._-]*)$/i.exec(raw);
  if (m && !/^\d+\.HK$/i.test(raw)) {
    const symbol = `EM${m[1]}`;
    return isValidSymbol(symbol) ? symbol : null;
  }
  const text = raw.toUpperCase();
  m = /^(SH|SZ|BJ)\.?(\d{6})$/.exec(text);
  if (m) return `${m[1]}${m[2]}`;
  m = /^(\d{6})\.(SH|SZ|BJ)$/.exec(text);
  if (m) return `${m[2]}${m[1]}`;
  m = /^(\d{1,5})\.HK$/.exec(text) ?? /^(\d{5})$/.exec(text);
  if (m) return `HK${m[1]!.padStart(5, '0')}`;
  if (/^(HK|US)/.test(text) && isValidSymbol(text)) return text;
  m = /^(\d{6})$/.exec(text);
  if (!m) return null;
  const code = m[1]!;
  if (/^(60|68|90|5)/.test(code)) return `SH${code}`;
  if (/^(00|30|20|15|16|18)/.test(code)) return `SZ${code}`;
  if (/^(43|83|87|88|92)/.test(code)) return `BJ${code}`;
  return null;
}

/**
 * Daily price limit as a fraction, or null when none is modelled: indices,
 * funds and bonds (their limits vary by product) and every non-A-share market.
 * Simplification: new-listing days without a limit are not modelled.
 */
export function priceLimit(symbol: string, name = ''): number | null {
  if (!isAShare(symbol) || kindOf(symbol) !== 'stock') return null;
  const { market, code } = splitSymbol(symbol);
  if (market === 'BJ') return 0.3;
  if (market === 'SH' && code.startsWith('688')) return 0.2;
  if (market === 'SZ' && (code.startsWith('300') || code.startsWith('301'))) return 0.2;
  if (/ST/i.test(name)) return 0.05;
  return 0.1;
}

/** Decimals to show prices with: A-share stocks and indices quote in 0.01, most other things finer. */
export function priceDigits(symbol: string): number {
  if (!isAShare(symbol)) return 3;
  const kind = kindOf(symbol);
  return kind === 'stock' || kind === 'index' ? 2 : 3;
}
