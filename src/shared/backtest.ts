/**
 * Walk-forward backtest of the rule engine on daily bars.
 *
 * At every bar with enough history the engine is evaluated using only data up
 * to that bar, and the call is compared with the close `horizon` bars later.
 * Indicators are causal, so computing them once over the full series does not
 * leak future data.
 */
import { MIN_BARS, RULE_WEIGHTS, computeIndicators, evaluateAt } from './rules/engine';
import type { Direction, PredictOptions, Prediction, RuleId } from './rules/engine';
import { computeRuleMetrics } from './ruleMetrics';
import type { RuleMetrics, RuleSample } from './ruleMetrics';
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
  /** Buy at the open after the first scored bar and sell at the last close, after the same costs, in percent; null without samples, 0 when no later session exists to sell. */
  buyHoldReturnPct: number | null;
  /** strategyReturnPct − buyHoldReturnPct, in percentage points; null without samples. */
  excessReturnPts: number | null;
  /** Largest peak-to-trough decline of the strategy's marks, including entry fees, in percent (>= 0). */
  maxDrawdownPct: number;
  /** Mark-to-market equity, one point per bar from the first scored bar, starting at 1. */
  equity: { date: string; value: number }[];
  /** Per-rule measurements over the scored bars: IC, hit rate, score buckets, confidence calibration. */
  ruleMetrics: RuleMetrics;
}

/** Custom per-bar predictor, e.g. the market-relative challenger; defaults to the rule engine. */
export type PredictAt = (i: number) => Prediction | null;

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

/** Exchange daily limit prices for bar `k`, from the previous close; null when the instrument has no limit. */
function limitBounds(bars: readonly Bar[], k: number, priceLimit: number | null | undefined): { up: number; down: number } | null {
  if (!priceLimit) return null;
  const prev = bars[k - 1]!.close;
  return { up: Math.round(prev * (1 + priceLimit) * 100) / 100, down: Math.round(prev * (1 - priceLimit) * 100) / 100 };
}

/** A suspended bar (no volume) cannot fill, and neither can a buy whose open is at the upper limit. */
function canBuyAtOpen(bars: readonly Bar[], k: number, priceLimit: number | null | undefined): boolean {
  if (bars[k]!.volume <= 0) return false;
  const bounds = limitBounds(bars, k, priceLimit);
  return !bounds || bars[k]!.open < bounds.up;
}

/** As canBuyAtOpen, but a sell is blocked when the open is at the lower limit. */
function canSellAtOpen(bars: readonly Bar[], k: number, priceLimit: number | null | undefined): boolean {
  if (bars[k]!.volume <= 0) return false;
  const bounds = limitBounds(bars, k, priceLimit);
  return !bounds || bars[k]!.open > bounds.down;
}

/**
 * Long-only strategy: a bar predicted "up" is read at its close, the position
 * is bought at the next bar's open and sold at the open `horizon` bars later,
 * all-in, then re-evaluated. Because the exit is always a later session than
 * the entry, T+1 holds for every horizon. Gaps between sessions are captured by
 * open-to-open returns. Buys are skipped when the open is at the upper limit;
 * sells wait for the next open that is not at the lower limit. Suspended bars
 * (zero volume) cannot fill. Down and neutral calls keep the strategy flat, as
 * A-shares cannot be shorted by most accounts. Costs are charged on entry and exit.
 */
export function runBacktest(
  bars: readonly Bar[],
  options: PredictOptions,
  costs: TradingCosts = A_SHARE_COSTS,
  predictAt?: PredictAt,
): BacktestReport {
  const { horizon } = options;
  const ind = computeIndicators(bars);
  const engineAt: PredictAt = predictAt ?? ((i: number) => evaluateAt(bars, ind, i, options));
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
  const start = MIN_BARS - 1;
  const ruleIds = Object.keys(RULE_WEIGHTS) as RuleId[];
  const ruleSamples: RuleSample[] = [];

  for (let i = start; i + horizon < bars.length; i++) {
    const prediction = engineAt(i);
    if (!prediction) continue;
    const base = bars[i]!.close;
    const future = bars[i + horizon]!;
    const actualReturn = future.close / base - 1;

    samples++;
    if (from === null) from = bars[i]!.date;
    to = future.date;
    const bucket = byDirection[prediction.direction];
    bucket.count++;
    if (SIGN[prediction.direction] * actualReturn > 0) bucket.hits++;
    errorSum += Math.abs(prediction.target.mid - future.close) / future.close;
    if (future.close >= prediction.target.low && future.close <= prediction.target.high) covered++;
    ruleSamples.push({
      date: bars[i]!.date,
      rules: Object.fromEntries(prediction.rules.map((rule) => [rule.id, rule.score])) as Record<RuleId, number>,
      score: prediction.score,
      direction: prediction.direction,
      confidence: prediction.confidence.value,
      actualReturn,
    });
  }

  const equity: { date: string; value: number }[] = [];
  // Every mark-to-market value, including the post-fee value on entry bars that the curve overwrites.
  const marks: number[] = [];
  const mark = (date: string, markValue: number) => {
    equity.push({ date, value: markValue });
    marks.push(markValue);
  };
  let value = 1;
  if (samples > 0) {
    mark(bars[start]!.date, value);
    let i = start;
    while (i + 1 < bars.length) {
      const entry = i + 1;
      const prediction = engineAt(i);
      if (
        prediction?.direction !== 'up' ||
        entry + horizon >= bars.length ||
        !canBuyAtOpen(bars, entry, options.priceLimit)
      ) {
        i = entry;
        mark(bars[entry]!.date, value);
        continue;
      }
      const shares = value / (1 + costs.buy) / bars[entry]!.open;
      let exit = entry + horizon;
      for (let k = entry; k < exit; k++) mark(bars[k]!.date, shares * bars[k]!.close);
      while (exit < bars.length - 1 && !canSellAtOpen(bars, exit, options.priceLimit)) {
        mark(bars[exit]!.date, shares * bars[exit]!.close);
        exit++;
      }
      // At the end of the data a sale that still cannot fill is closed at the last close.
      const exitPrice = canSellAtOpen(bars, exit, options.priceLimit) ? bars[exit]!.open : bars[exit]!.close;
      value = shares * exitPrice * (1 - costs.sell);
      mark(bars[exit]!.date, value);
      i = exit;
    }
  }

  const signals = byDirection.up.count + byDirection.down.count;
  const hits = byDirection.up.hits + byDirection.down.hits;
  const strategyReturnPct = (value - 1) * 100;
  let buyHoldReturnPct: number | null = null;
  if (samples > 0) {
    const buyHoldEntry = start + 1;
    buyHoldReturnPct =
      buyHoldEntry < bars.length - 1
        ? ((bars.at(-1)!.close * (1 - costs.sell)) / (bars[buyHoldEntry]!.open * (1 + costs.buy)) - 1) * 100
        : 0;
  }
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
    ruleMetrics: computeRuleMetrics(ruleSamples, ruleIds),
  };
}
