/**
 * Realtime mode helpers: China-time clock, trading hours, and merging
 * the latest quote into the daily series as a provisional bar.
 */
import { isCnMarketHoliday, isCnTradingDay } from './calendar';
import { parseSymbol } from './symbols';
import type { Market } from './symbols';
import type { Bar, Quote } from './types';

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

/** The instant at which clocks in `timeZone` show `wall`; NaN for impossible wall times (e.g. Feb 30). */
export function wallTimeToInstant(wall: WallTime, timeZone: string): Date {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  if (Number.isNaN(asUtc)) return new Date(NaN);
  const check = new Date(asUtc);
  if (
    check.getUTCFullYear() !== wall.year ||
    check.getUTCMonth() !== wall.month - 1 ||
    check.getUTCDate() !== wall.day ||
    check.getUTCHours() !== wall.hour ||
    check.getUTCMinutes() !== wall.minute ||
    check.getUTCSeconds() !== wall.second
  ) {
    return new Date(NaN);
  }
  const offsetAt = (ms: number): number => {
    const p = zonedParts(new Date(ms), timeZone);
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - ms;
  };
  const first = asUtc - offsetAt(asUtc);
  return new Date(asUtc - offsetAt(first));
}

const MORNING_OPEN = 9 * 60 + 30;
const MORNING_CLOSE = 11 * 60 + 30;
const AFTERNOON_OPEN = 13 * 60;
const AFTERNOON_CLOSE = 15 * 60;

/**
 * True on an A-share trading day during the continuous auction (09:30–11:30,
 * 13:00–15:00). Trading days come from the exchange calendar (weekday and not
 * a published holiday); callers should also check that the quote is dated
 * today (see mergeLiveBar).
 */
export function isInTradingHours(now: ChinaTime): boolean {
  if (now.weekday === 0 || now.weekday === 6) return false;
  if (isCnMarketHoliday(now.date)) return false;
  const { minutes } = now;
  return (
    (minutes >= MORNING_OPEN && minutes < MORNING_CLOSE) ||
    (minutes >= AFTERNOON_OPEN && minutes < AFTERNOON_CLOSE)
  );
}

/** Trading minutes elapsed in the session at `minutes` since midnight (0…240). */
export function tradingMinutesElapsed(minutes: number): number {
  const morning = Math.min(Math.max(minutes - MORNING_OPEN, 0), MORNING_CLOSE - MORNING_OPEN);
  const afternoon = Math.min(Math.max(minutes - AFTERNOON_OPEN, 0), AFTERNOON_CLOSE - AFTERNOON_OPEN);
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
 * Only a quote for today (China time) that is newer than the last bar is used,
 * and it is appended. The exception is a quote at or after the afternoon close
 * for a last bar dated today: that bar was fetched before the close and is
 * replaced by the closing quote, so the prediction does not keep a partial
 * close. Mid-session volume is scaled to a full-session estimate (× 240 /
 * elapsed minutes) so volume-based indicators stay comparable with completed
 * days. A stale quote, a quote from another day, one not newer than the last
 * bar, one far newer than it (the history is out of date, so a live bar would
 * sit after a gap), or with a non-positive price, leaves the series unchanged.
 */
export function mergeLiveBar(bars: readonly Bar[], quote: Quote | undefined, now: Date): LiveMerge {
  const unchanged: LiveMerge = { bars: bars.slice(), provisional: false, volumeScale: 1 };
  if (!quote || quote.stale || !(quote.price > 0)) return unchanged;
  const instant = new Date(quote.time);
  if (Number.isNaN(instant.getTime())) return unchanged;
  const at = toChinaTime(instant);
  if (at.date !== toChinaTime(now).date) return unchanged;
  // A quote dated on a market holiday is not a live session bar: the
  // exchanges are closed, so it must not become the provisional prediction
  // bar (isInTradingHours already gates only the status flag).
  if (!isCnTradingDay(at.date)) return unchanged;
  const last = bars[bars.length - 1];
  const closing = last !== undefined && at.date === last.date && at.minutes >= AFTERNOON_CLOSE;
  if (last && at.date < last.date) return unchanged;
  if (last && at.date === last.date && !closing) return unchanged;
  if (last && daysBetween(last.date, at.date) > MAX_LIVE_GAP_DAYS) return unchanged;

  if (at.minutes < MORNING_OPEN) return unchanged;
  const elapsed = tradingMinutesElapsed(at.minutes);
  const volumeScale = elapsed > 0 && elapsed < SESSION_MINUTES ? SESSION_MINUTES / elapsed : 1;

  const replaced = closing ? bars[bars.length - 1] : undefined;
  const open = quote.open > 0 ? quote.open : (replaced?.open ?? quote.price);
  const live: Bar = {
    date: at.date,
    open,
    high: Math.max(quote.high > 0 ? quote.high : (replaced?.high ?? quote.price), quote.price, open),
    low: Math.min(quote.low > 0 ? quote.low : (replaced?.low ?? quote.price), quote.price, open),
    close: quote.price,
    volume: quote.volume * volumeScale,
    amount: quote.amount * volumeScale,
  };
  const kept = replaced ? bars.slice(0, -1) : bars;
  return { bars: [...kept, live], provisional: true, volumeScale };
}
