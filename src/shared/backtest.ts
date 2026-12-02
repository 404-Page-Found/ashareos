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
import { isAShare, kindOf } from './symbols';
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
  /** Net return of the long-only strategy after costs, in percent. */
  strategyReturnPct: number;
  /** Buy at the first scored close and sell at the last future close, after the same costs, in percent; null without samples. */
  buyHoldReturnPct: number | null;
  /** strategyReturnPct − buyHoldReturnPct, in percentage points; null without samples. */
  excessReturnPts: number | null;
  /** Largest peak-to-trough decline of the strategy's marks, including entry fees, in percent (>= 0). */
  maxDrawdownPct: number;
  /** Mark-to-market equity, one point per bar from the first scored bar, starting at 1. */
  equity: { date: string; value: number }[];
}

export interface TradingCosts {
  /** Fraction of the traded value charged on entry. */
  buy: number;
  /** Fraction of the traded value charged on exit. */
  sell: number;
}

/** Commission 0.03% and slippage 0.1% on buys; plus stamp duty 0.05% on sells. */
export const A_SHARE_COSTS: TradingCosts = { buy: 0.0013, sell: 0.0018 };
export const NO_COSTS: TradingCosts = { buy: 0, sell: 0 };

/** The A-share cost model covers A-share stocks only; indices cannot be bought and fund fees differ. */
export function feesModelled(symbol: string): boolean {
  return isAShare(symbol) && kindOf(symbol) === 'stock';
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
 * Long-only strategy: buy at the close of a bar predicted "up", sell at the
 * close `horizon` bars later, all-in, then re-evaluate. Down and neutral calls
 * keep the strategy flat, as A-shares cannot be shorted by most accounts.
 * Costs are charged on entry and exit. Limit-up/limit-down fills and overnight
 * execution are not modelled, so this approximates a tradable result.
 */
export function runBacktest(bars: readonly Bar[], options: PredictOptions, costs: TradingCosts = A_SHARE_COSTS): BacktestReport {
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
  }

  const equity: { date: string; value: number }[] = [];
  // Every mark-to-market value, including the post-fee value on entry bars that the curve overwrites.
  const marks: number[] = [];
  const mark = (date: string, markValue: number) => {
    equity.push({ date, value: markValue });
    marks.push(markValue);
  };
  let value = 1;
  let i = start;
  if (samples > 0) {
    mark(bars[start]!.date, value);
    while (i + horizon < bars.length) {
      const prediction = evaluateAt(bars, ind, i, options);
      if (prediction?.direction !== 'up') {
        i++;
        mark(bars[i]!.date, value);
        continue;
      }
      // Bar i already holds its pre-entry mark; restate it after the entry fee.
      const entryValue = value / (1 + costs.buy);
      equity.at(-1)!.value = entryValue;
      marks.push(entryValue);
      const shares = entryValue / bars[i]!.close;
      for (let k = i + 1; k <= i + horizon; k++) {
        const bar = bars[k]!;
        const exitFactor = k === i + horizon ? 1 - costs.sell : 1;
        mark(bar.date, shares * bar.close * exitFactor);
      }
      i += horizon;
      value = equity.at(-1)!.value;
    }
    for (let k = i + 1; k < bars.length; k++) mark(bars[k]!.date, value);
  }

  const signals = byDirection.up.count + byDirection.down.count;
  const hits = byDirection.up.hits + byDirection.down.hits;
  const strategyReturnPct = (value - 1) * 100;
  const buyHoldReturnPct =
    samples > 0 ? ((lastClose * (1 - costs.sell)) / (firstClose * (1 + costs.buy)) - 1) * 100 : null;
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
    strategyReturnPct,
    buyHoldReturnPct,
    excessReturnPts: buyHoldReturnPct === null ? null : strategyReturnPct - buyHoldReturnPct,
    maxDrawdownPct: maxDrawdown(marks) * 100,
    equity,
  };
}
