import { t } from '../shared/i18n';
import type { MessageParams } from '../shared/i18n';

const PLACEHOLDER = '--';

export function fmtPrice(value: number | undefined | null, digits = 2): string {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value.toFixed(digits) : PLACEHOLDER;
}

export function fmtFixed(value: number | undefined | null, digits = 2): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : PLACEHOLDER;
}

export function fmtSigned(value: number | undefined | null, digits = 2): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return PLACEHOLDER;
  const text = Math.abs(value).toFixed(digits);
  // U+2212 minus so negative numbers line up with "+" in tabular figures.
  if (Number(text) === 0) return text;
  return value > 0 ? `+${text}` : `−${text}`;
}

export function fmtPct(value: number | undefined | null, digits = 2): string {
  const text = fmtSigned(value, digits);
  return text === PLACEHOLDER ? text : `${text}%`;
}

/** Large magnitudes in 万 / 亿, as Chinese market software shows them. */
export function fmtCompact(value: number | undefined | null, digits = 2): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return PLACEHOLDER;
  const abs = Math.abs(value);
  const sign = value < 0 && Number(abs.toFixed(digits)) !== 0 ? '−' : '';
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}${t('unit.yi')}`;
  if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(2)}${t('unit.wan')}`;
  const text = abs.toFixed(digits);
  return Number(text) === 0 ? text : `${sign}${text}`;
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** ISO instant → "MM/DD HH:mm:ss" in China time. */
export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return PLACEHOLDER;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? PLACEHOLDER : timeFormat.format(date);
}

/** Parameters of rule explanations that are not prices and keep two decimals. */
const RATIO_PARAMS = new Set(['rsi', 'k', 'd', 'j', 'ratio', 'atrPct', 'obv', 'obvMa20']);

/** Numbers quoted inside rule explanations; price-like values use `digits` decimals. */
export function fmtParams(params: Record<string, number>, digits = 2): MessageParams {
  const out: MessageParams = {};
  for (const [key, value] of Object.entries(params)) {
    out[key] = RATIO_PARAMS.has(key) ? fmtCompact(value, 2) : fmtFixed(value, digits);
  }
  return out;
}

export function changeClass(value: number | undefined | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) return 'flat';
  return value > 0 ? 'up' : 'down';
}
