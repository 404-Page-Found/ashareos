/**
 * Pre-close mode helpers: China-time clock, the pre-close window, and merging
 * the latest quote into the daily series as a provisional bar.
 */
import { parseSymbol } from './symbols';
import type { Market } from './symbols';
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

const formatters = new Map<string, Intl.DateTimeFormat>();

function zonedParts(instant: Date, timeZone: string): Record<string, number> {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, formatter);
  }
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(instant)) parts[part.type] = Number(part.value);
  return parts;
}

const pad = (value: number | undefined, length = 2): string => String(value).padStart(length, '0');

/** Local date, minutes since midnight and weekday of an instant in `timeZone`. */
export function toZonedTime(instant: Date, timeZone: string): ChinaTime {
  const parts = zonedParts(instant, timeZone);
  const date = `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}`;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return { date, minutes: parts.hour! * 60 + parts.minute!, weekday };
}

export function toChinaTime(instant: Date): ChinaTime {
  return toZonedTime(instant, 'Asia/Shanghai');
}

export interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** The instant at which clocks in `timeZone` show `wall`. */
export function wallTimeToInstant(wall: WallTime, timeZone: string): Date {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  if (Number.isNaN(asUtc)) return new Date(NaN);
  const p = zonedParts(new Date(asUtc), timeZone);
  const offset = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - asUtc;
  return new Date(asUtc - offset);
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

/** Local time zone and closing time (minutes since midnight) of the markets whose hours are known. */
const SESSION_CLOSE: Partial<Record<Market, { timeZone: string; close: number }>> = {
  SH: { timeZone: 'Asia/Shanghai', close: 15 * 60 },
  SZ: { timeZone: 'Asia/Shanghai', close: 15 * 60 },
  BJ: { timeZone: 'Asia/Shanghai', close: 15 * 60 },
  HK: { timeZone: 'Asia/Hong_Kong', close: 16 * 60 },
  US: { timeZone: 'America/New_York', close: 16 * 60 },
};
const NO_CUTOFF = '9999-12-31';

/**
 * Daily bars dated on or after the returned date may still be changing.
 * Markets with known hours: today's bar until the close. Other markets
 * (trading hours unknown, some with night sessions booked to the next day):
 * anything dated today or later in China time.
 */
export function liveCutoffDate(symbol: string, now: Date): string {
  const market = parseSymbol(symbol)?.market;
  const session = market ? SESSION_CLOSE[market] : undefined;
  if (!session) return toChinaTime(now).date;
  const local = toZonedTime(now, session.timeZone);
  return local.minutes < session.close ? local.date : NO_CUTOFF;
}

/** Longest gap between the last daily bar and a live quote that still counts as "the next session" (covers long holidays). */
export const MAX_LIVE_GAP_DAYS = 15;

const daysBetween = (from: string, to: string): number =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

/**
 * Drop trailing bars that belong to a session still in progress (dated on or
 * after `cutoffDate`, see liveCutoffDate). Sources include today's partial bar
 * during trading hours; the standard (non pre-close) prediction and the
 * backtest only use completed sessions.
 */
export function completedBars(bars: readonly Bar[], cutoffDate: string): Bar[] {
  let end = bars.length;
  while (end > 0 && bars[end - 1]!.date >= cutoffDate) end--;
  return bars.slice(0, end);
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
