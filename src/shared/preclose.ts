/**
 * Pre-close mode helpers: China-time clock, the pre-close window, and merging
 * the latest quote into the daily series as a provisional bar.
 */
import type { Bar, Quote } from './types';

export const DEFAULT_PRE_CLOSE_START = '14:30';
export const DEFAULT_PRE_CLOSE_END = '15:00';
/** Continuous-auction minutes in a full session: 09:30–11:30 and 13:00–15:00. */
export const SESSION_MINUTES = 240;

export interface ChinaTime {
  /** YYYY-MM-DD */
  date: string;
  /** Minutes since midnight, China time. */
  minutes: number;
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
}

const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function toChinaTime(instant: Date): ChinaTime {
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(instant)) parts[part.type] = part.value;
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return { date, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday };
}

/** Parse "HH:mm" into minutes since midnight; null when malformed. */
export function parseHHmm(value: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * True on a weekday when China time is within [start, end].
 * Exchange holidays are not known here; callers should also check that the
 * quote is dated today (see mergeLiveBar).
 */
export function isInPreCloseWindow(now: ChinaTime, start: string, end: string): boolean {
  const from = parseHHmm(start);
  const to = parseHHmm(end);
  if (from === null || to === null || from > to) return false;
  if (now.weekday === 0 || now.weekday === 6) return false;
  return now.minutes >= from && now.minutes <= to;
}

/** Trading minutes elapsed in the session at `minutes` since midnight (0…240). */
export function tradingMinutesElapsed(minutes: number): number {
  const morning = Math.min(Math.max(minutes - 570, 0), 120);
  const afternoon = Math.min(Math.max(minutes - 780, 0), 120);
  return morning + afternoon;
}

/** Session close, minutes since midnight China time. */
export const SESSION_CLOSE_MINUTES = 15 * 60;
/** Longest gap between the last daily bar and a live quote that still counts as "the next session" (covers long holidays). */
export const MAX_LIVE_GAP_DAYS = 15;

const daysBetween = (from: string, to: string): number =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

/**
 * Drop the last bar when it belongs to a session that is still in progress.
 * Sources include today's partial bar during trading hours; the standard
 * (non pre-close) prediction and the backtest only use completed sessions.
 */
export function completedBars(bars: readonly Bar[], now: ChinaTime): Bar[] {
  const last = bars[bars.length - 1];
  if (last && last.date === now.date && now.minutes < SESSION_CLOSE_MINUTES) return bars.slice(0, -1);
  return bars.slice();
}

export interface LiveMerge {
  bars: Bar[];
  /** True when the last bar is a provisional bar built from the quote. */
  provisional: boolean;
  /** Factor applied to the partial-session volume (1 when not scaled). */
  volumeScale: number;
}

/**
 * Merge the latest quote into daily bars as the current session's bar.
 *
 * The quote replaces the last bar when both are for the same date and is
 * appended when it is newer. Mid-session volume is scaled to a full-session
 * estimate (× 240 / elapsed minutes) so volume-based indicators stay
 * comparable with completed days. A quote older than the last bar, far newer
 * than it (the history is out of date, so a live bar would sit after a gap),
 * or with a non-positive price, leaves the series unchanged.
 */
export function mergeLiveBar(bars: readonly Bar[], quote: Quote | undefined): LiveMerge {
  const unchanged: LiveMerge = { bars: bars.slice(), provisional: false, volumeScale: 1 };
  if (!quote || !(quote.price > 0)) return unchanged;
  const instant = new Date(quote.time);
  if (Number.isNaN(instant.getTime())) return unchanged;
  const at = toChinaTime(instant);
  const last = bars[bars.length - 1];
  if (last && at.date < last.date) return unchanged;
  if (last && daysBetween(last.date, at.date) > MAX_LIVE_GAP_DAYS) return unchanged;

  const elapsed = tradingMinutesElapsed(at.minutes);
  if (elapsed <= 0) return unchanged;
  const volumeScale = elapsed < SESSION_MINUTES ? SESSION_MINUTES / elapsed : 1;
  if (volumeScale === 1 && last && last.date === at.date) return unchanged;

  const open = quote.open > 0 ? quote.open : quote.price;
  const live: Bar = {
    date: at.date,
    open,
    high: Math.max(quote.high > 0 ? quote.high : quote.price, quote.price, open),
    low: Math.min(quote.low > 0 ? quote.low : quote.price, quote.price, open),
    close: quote.price,
    volume: quote.volume * volumeScale,
    amount: quote.amount * volumeScale,
  };
  const merged = last && last.date === at.date ? bars.slice(0, -1) : bars.slice();
  merged.push(live);
  return { bars: merged, provisional: true, volumeScale };
}
