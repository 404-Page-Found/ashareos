import type { Security, SecurityKind } from './types';

export const SYMBOL_PATTERN = /^(SH|SZ|BJ)\d{6}$/;

export const MAJOR_INDICES: readonly Security[] = [
  { symbol: 'SH000001', name: '上证指数', kind: 'index' },
  { symbol: 'SZ399001', name: '深证成指', kind: 'index' },
  { symbol: 'SZ399006', name: '创业板指', kind: 'index' },
  { symbol: 'SH000300', name: '沪深300', kind: 'index' },
  { symbol: 'SH000688', name: '科创50', kind: 'index' },
];

export function isValidSymbol(value: unknown): value is string {
  return typeof value === 'string' && SYMBOL_PATTERN.test(value);
}

export function splitSymbol(symbol: string): { market: 'SH' | 'SZ' | 'BJ'; code: string } {
  if (!isValidSymbol(symbol)) throw new Error(`invalid symbol: ${symbol}`);
  return { market: symbol.slice(0, 2) as 'SH' | 'SZ' | 'BJ', code: symbol.slice(2) };
}

export function kindOf(symbol: string): SecurityKind {
  const { market, code } = splitSymbol(symbol);
  if (market === 'SH' && code.startsWith('000')) return 'index';
  if (market === 'SZ' && code.startsWith('399')) return 'index';
  if (market === 'BJ' && code.startsWith('899')) return 'index';
  return 'stock';
}

/**
 * Normalise user input ("600519", "sh600519", "600519.SH") to a canonical symbol.
 * A bare code is treated as a stock; indices must carry a market prefix because
 * e.g. 000001 is both 上证指数 (SH) and 平安银行 (SZ).
 */
export function normalizeSymbol(input: string): string | null {
  const text = input.trim().toUpperCase();
  let m = /^(SH|SZ|BJ)\.?(\d{6})$/.exec(text);
  if (m) return `${m[1]}${m[2]}`;
  m = /^(\d{6})\.(SH|SZ|BJ)$/.exec(text);
  if (m) return `${m[2]}${m[1]}`;
  m = /^(\d{6})$/.exec(text);
  if (!m) return null;
  const code = m[1]!;
  if (/^(60|68|90)/.test(code)) return `SH${code}`;
  if (/^(00|30|20)/.test(code)) return `SZ${code}`;
  if (/^(43|83|87|88|92)/.test(code)) return `BJ${code}`;
  return null;
}

/**
 * Daily price limit as a fraction, or null when none applies (indices).
 * Simplification: new-listing days without a limit are not modelled.
 */
export function priceLimit(symbol: string, name = ''): number | null {
  if (kindOf(symbol) === 'index') return null;
  const { market, code } = splitSymbol(symbol);
  if (market === 'BJ') return 0.3;
  if (market === 'SH' && code.startsWith('688')) return 0.2;
  if (market === 'SZ' && (code.startsWith('300') || code.startsWith('301'))) return 0.2;
  if (/ST/i.test(name)) return 0.05;
  return 0.1;
}
