/**
 * Walk-forward backtest of the rule engine on daily bars.
 *
 * At every bar with enough history the engine is evaluated using only data up
 * to that bar, and the call is compared with the close `horizon` bars later.
 * Indicators are causal, so computing them once over the full series does not
 * leak future data.
 */
import { MIN_BARS, computeIndicators, evaluateAt } from './rules/engine';
import type { Direction, PredictOptions } from './rules/engine';
import type { Bar } from './types';

export interface BacktestReport {
  horizon: number;
  from: string | null;
  to: string | null;
  /** Bars at which a prediction could be scored. */
  samples: number;
  /** Non-neutral calls. */
  signals: number;
  hits: number;
  /** hits / signals; null when there were no signals. */
  hitRate: number | null;
  byDirection: Record<Direction, { count: number; hits: number }>;
  /** Mean |predicted centre − actual close| / actual close, in percent. */
  avgErrorPct: number | null;
  /** Share of samples whose actual close fell inside the predicted range. */
  rangeCoverage: number | null;
  /** Compounded return of the signal over non-overlapping periods, in percent. */
  signalReturnPct: number;
  /** Close of the first scored bar to close of the last scored future bar, in percent; null without samples. */
  buyHoldReturnPct: number | null;
  /** signalReturnPct − buyHoldReturnPct, in percentage points; null without samples. */
  excessReturnPts: number | null;
  /** Largest peak-to-trough decline of the signal equity curve, in percent (>= 0). */
  maxDrawdownPct: number;
  equity: { date: string; value: number }[];
}

const SIGN: Record<Direction, number> = { up: 1, down: -1, neutral: 0 };

/** Largest peak-to-trough decline of a positive value series, as a fraction (0…1). */
export function maxDrawdown(values: readonly number[]): number {
  let peak = -Infinity;
  let worst = 0;
  for (const value of values) {
    peak = Math.max(peak, value);
    if (peak > 0) worst = Math.max(worst, (peak - value) / peak);
  }
  return worst;
}

/**
 * The signal equity curve follows the call direction over consecutive,
 * non-overlapping `horizon`-bar periods: +return for up, −return for down,
 * flat for neutral. It measures signal quality only: no costs, slippage,
 * price limits or shorting constraints are modelled, so it is not a tradable
 * strategy result.
 */
export function runBacktest(bars: readonly Bar[], options: PredictOptions): BacktestReport {
  const { horizon } = options;
  const ind = computeIndicators(bars);
  const byDirection: BacktestReport['byDirection'] = {
    up: { count: 0, hits: 0 },
    down: { count: 0, hits: 0 },
    neutral: { count: 0, hits: 0 },
  };
  let samples = 0;
  let errorSum = 0;
  let covered = 0;
  let from: string | null = null;
  let to: string | null = null;
  let firstClose = 0;
  let lastClose = 0;

  const start = MIN_BARS - 1;
  const equity: { date: string; value: number }[] = [];
  let value = 1;

  for (let i = start; i + horizon < bars.length; i++) {
    const prediction = evaluateAt(bars, ind, i, options);
    if (!prediction) continue;
    const base = bars[i]!.close;
    const future = bars[i + horizon]!;
    const actualReturn = future.close / base - 1;

    samples++;
    if (from === null) {
      from = bars[i]!.date;
      firstClose = base;
    }
    to = future.date;
    lastClose = future.close;
    const bucket = byDirection[prediction.direction];
    bucket.count++;
    if (SIGN[prediction.direction] * actualReturn > 0) bucket.hits++;
    errorSum += Math.abs(prediction.target.mid - future.close) / future.close;
    if (future.close >= prediction.target.low && future.close <= prediction.target.high) covered++;

    if ((i - start) % horizon === 0) {
      if (equity.length === 0) equity.push({ date: bars[i]!.date, value: 1 });
      value *= Math.max(0, 1 + SIGN[prediction.direction] * actualReturn);
      equity.push({ date: future.date, value });
    }
  }

  const signals = byDirection.up.count + byDirection.down.count;
  const hits = byDirection.up.hits + byDirection.down.hits;
  const signalReturnPct = (value - 1) * 100;
  const buyHoldReturnPct = samples > 0 ? (lastClose / firstClose - 1) * 100 : null;
  return {
    horizon,
    from,
    to,
    samples,
    signals,
    hits,
    hitRate: signals > 0 ? hits / signals : null,
    byDirection,
    avgErrorPct: samples > 0 ? (errorSum / samples) * 100 : null,
    rangeCoverage: samples > 0 ? covered / samples : null,
    signalReturnPct,
    buyHoldReturnPct,
    excessReturnPts: buyHoldReturnPct === null ? null : signalReturnPct - buyHoldReturnPct,
    maxDrawdownPct: maxDrawdown(equity.map((point) => point.value)) * 100,
    equity,
  };
}
