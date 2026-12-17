/**
 * Market-relative challenger predictor (experimental, opt-in).
 *
 * Instead of reading one stock's chart alone, this model splits the forecast
 * over the configured horizon into two parts and adds them:
 *
 *   expected total return = expected benchmark move + expected excess vs benchmark
 *
 * Each part is a small ridge-regression model fitted walk-forward: the
 * prediction at day t is fitted only on outcomes knowable by day t (labelled
 * at least `horizon` days earlier), so the backtest has no lookahead.
 * Features are the rule engine's technical score, the stock's 5/20-day
 * returns relative to the benchmark, the benchmark's own 5/20-day trend, and
 * volatility (ATR%). When the estimated edge is small compared with recent
 * forecast errors the model stays neutral. Confidence and the target band
 * come from actual past forecast errors, not from indicator agreement.
 *
 * The rule engine stays the default; this predictor only runs when selected.
 * Without usable benchmark data the caller must fall back to the rule engine.
 */
import { MIN_BARS, computeIndicators, evaluateAt, regimeAt } from './engine';
import type { Direction, Prediction, PredictOptions } from './engine';
import { splitSymbol } from '../symbols';
import type { Bar } from '../types';

/** Labelled training samples required before the model emits calls. */
export const MR_MIN_TRAIN = 120;
/** Ridge penalty on standardized features. */
export const MR_RIDGE_LAMBDA = 10;
/** Neutral band half-width in forecast-error units: |edge| below k·sigma stays neutral. */
export const MR_EDGE_K = 0.5;
/** Out-of-sample residuals required before they replace training residuals for the band and confidence. */
export const MR_MIN_OOS = 30;
/** Prior strength pulling the calibrated hit probability toward 50%. */
export const MR_CONFIDENCE_PRIOR = 10;

export interface MarketRelativeOptions extends PredictOptions {
  /** Ridge penalty; defaults to MR_RIDGE_LAMBDA. */
  lambda?: number;
  /** Neutral band multiplier; defaults to MR_EDGE_K. */
  edgeK?: number;
  /** Minimum training samples; defaults to MR_MIN_TRAIN. */
  minTrain?: number;
  /** Symbol of the benchmark series, for reporting. */
  benchmarkSymbol?: string;
  /** Reference variant: skip the excess model (expected excess = 0) so the stock simply follows the market forecast. */
  marketOnly?: boolean;
}

export interface MarketRelativePrediction extends Prediction {
  model: 'market-relative';
  benchmark: { symbol: string; date: string };
  /** Decomposition of the expected horizon return, in percent. */
  expected: { totalPct: number; marketPct: number; excessPct: number };
  /** Forecast-error scale behind the neutral band, target band and score, in percent. */
  sigmaPct: number;
  /** Labelled samples behind the fit, and out-of-sample residuals behind sigma/confidence. */
  trainSamples: number;
  oosSamples: number;
}

export interface MarketRelativePredictor {
  predictAt: (i: number) => MarketRelativePrediction | null;
}

/** Narrow a Prediction to the market-relative variant. */
export function isMarketRelativePrediction(prediction: Prediction | null): prediction is MarketRelativePrediction {
  return prediction !== null && 'model' in prediction && prediction.model === 'market-relative';
}

/**
 * Board-appropriate benchmark candidates for an A-share stock, best first.
 * Returns an empty list for non-A-share symbols and for indices themselves
 * (an index relative to itself is degenerate). Callers try the candidates in
 * order and fall back to the rule engine when none yields data.
 */
export function benchmarkCandidates(symbol: string): string[] {
  let parsed: { market: string; code: string };
  try {
    parsed = splitSymbol(symbol);
  } catch {
    return [];
  }
  const { market, code } = parsed;
  if (market === 'SH') {
    if (code.startsWith('000')) return []; // SH index
    if (code.startsWith('68')) return ['SH000688', 'SH000300', 'SH000001']; // STAR Market
    if (/^60/.test(code)) return ['SH000001', 'SH000300'];
    return [];
  }
  if (market === 'SZ') {
    if (code.startsWith('399')) return []; // SZ index
    if (/^30/.test(code)) return ['SZ399006', 'SZ399001', 'SH000300']; // ChiNext
    if (/^00/.test(code)) return ['SZ399001', 'SH000300', 'SH000001'];
    return [];
  }
  if (market === 'BJ') {
    if (code.startsWith('899')) return [];
    return ['BJ899050', 'SH000300', 'SH000001']; // 北证50
  }
  return [];
}

interface RidgeFit {
  intercept: number;
  coef: number[];
}

/** Ridge regression on standardized columns via the normal equations. */
function fitRidge(rows: readonly (readonly number[])[], ys: readonly number[], lambda: number): RidgeFit {
  const p = rows[0]?.length ?? 0;
  const n = rows.length;
  const mean = new Array<number>(p).fill(0);
  const sd = new Array<number>(p).fill(1);
  let yMean = 0;
  for (let k = 0; k < p; k++) {
    for (const row of rows) mean[k]! += row[k]! / n;
    let v = 0;
    for (const row of rows) v += (row[k]! - mean[k]!) ** 2;
    sd[k] = Math.sqrt(v / n) || 1; // a constant column carries no signal; leave it unscored
  }
  for (const y of ys) yMean += y / n;

  const a: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const c = new Array<number>(p).fill(0);
  for (let r = 0; r < n; r++) {
    const z = rows[r]!.map((x, k) => (x - mean[k]!) / sd[k]!);
    const dy = ys[r]! - yMean;
    for (let k = 0; k < p; k++) {
      c[k]! += z[k]! * dy;
      for (let l = k; l < p; l++) a[k]![l]! += z[k]! * z[l]!;
    }
  }
  for (let k = 0; k < p; k++) {
    a[k]![k]! += lambda;
    for (let l = 0; l < k; l++) a[k]![l] = a[l]![k]!;
  }

  // Gaussian elimination with partial pivoting; singular directions keep coefficient 0.
  for (let col = 0; col < p; col++) {
    let pivot = col;
    for (let r = col + 1; r < p; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    if (Math.abs(a[pivot]![col]!) < 1e-12) continue;
    if (pivot !== col) {
      [a[col], a[pivot]] = [a[pivot]!, a[col]!];
      [c[col], c[pivot]] = [c[pivot]!, c[col]!];
    }
    for (let r = col + 1; r < p; r++) {
      const f = a[r]![col]! / a[col]![col]!;
      for (let l = col; l < p; l++) a[r]![l]! -= f * a[col]![l]!;
      c[r]! -= f * c[col]!;
    }
  }
  const z = new Array<number>(p).fill(0);
  for (let col = p - 1; col >= 0; col--) {
    if (Math.abs(a[col]![col]!) < 1e-12) continue;
    let s = c[col]!;
    for (let l = col + 1; l < p; l++) s -= a[col]![l]! * z[l]!;
    z[col] = s / a[col]![col]!;
  }
  const coef = z.map((b, k) => b / sd[k]!);
  let intercept = yMean;
  for (let k = 0; k < p; k++) intercept -= coef[k]! * mean[k]!;
  return { intercept, coef };
}

const applyRidge = (fit: RidgeFit, row: readonly number[]): number => {
  let y = fit.intercept;
  for (let k = 0; k < fit.coef.length; k++) y += fit.coef[k]! * row[k]!;
  return y;
};

/** q-th quantile (linear interpolation) of absolute values; 0 on empty input. */
function quantileAbs(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = values.map((v) => Math.abs(v)).sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

const rmse = (values: readonly number[]): number =>
  values.length === 0 ? 0 : Math.sqrt(values.reduce((s, v) => s + v * v, 0) / values.length);

interface StockDay {
  /** Stock bar index. */
  i: number;
  /** Aligned benchmark bar index (same trading date). */
  j: number;
  /** [technical score (-1..1), relative 5d return, relative 20d return, benchmark 5d return, ATR% (fraction)]. */
  features: number[];
  /** Excess return over the horizon, once knowable. */
  excess: number | null;
  /** Total return over the horizon, once knowable. */
  total: number | null;
}

/**
 * Build the walk-forward predictor for one stock/benchmark pair. Bars must be
 * completed sessions, ascending by date. The benchmark is aligned by exact
 * trading date; stock bars without a same-date benchmark bar are skipped.
 *
 * predictAt is memoized per bar and safe to call repeatedly; out-of-sample
 * error statistics accrue in call order and only absorb forecasts whose
 * horizon outcome is knowable by the day being predicted.
 */
export function createMarketRelativePredictor(
  bars: readonly Bar[],
  benchmarkBars: readonly Bar[],
  options: MarketRelativeOptions,
): MarketRelativePredictor {
  if (!Number.isInteger(options.horizon) || options.horizon < 1) throw new RangeError('horizon must be a positive integer');
  const horizon = options.horizon;
  const lambda = options.lambda ?? MR_RIDGE_LAMBDA;
  const edgeK = options.edgeK ?? MR_EDGE_K;
  const minTrain = options.minTrain ?? MR_MIN_TRAIN;
  const benchmarkSymbol = options.benchmarkSymbol ?? 'benchmark';

  const ind = computeIndicators(bars);
  const benchInd = computeIndicators(benchmarkBars);
  const benchDateIndex = new Map<string, number>();
  benchmarkBars.forEach((bar, j) => benchDateIndex.set(bar.date, j));

  const benchRet = (j: number, days: number): number | null =>
    j >= days ? benchmarkBars[j]!.close / benchmarkBars[j - days]!.close - 1 : null;

  // One aligned row per stock bar with a same-date benchmark bar and full
  // 20-day history on both series, in ascending bar order.
  const aligned: StockDay[] = [];
  for (let i = MIN_BARS - 1; i < bars.length; i++) {
    const bar = bars[i]!;
    const j = benchDateIndex.get(bar.date);
    if (j === undefined || j < 20 || i < 20) continue;
    const b5 = benchRet(j, 5);
    const b20 = benchRet(j, 20);
    if (b5 === null || b20 === null) continue;
    const s5 = bar.close / bars[i - 5]!.close - 1;
    const s20 = bar.close / bars[i - 20]!.close - 1;
    const score = evaluateAt(bars, ind, i, { horizon })?.score;
    const atrValue = ind.atr14[i]!;
    if (score === undefined || !Number.isFinite(atrValue)) continue;
    let excess: number | null = null;
    let total: number | null = null;
    const future = bars[i + horizon];
    if (future) {
      const jf = benchDateIndex.get(future.date);
      if (jf !== undefined) {
        total = future.close / bar.close - 1;
        excess = total - (benchmarkBars[jf]!.close / benchmarkBars[j]!.close - 1);
      }
    }
    aligned.push({ i, j, features: [score / 100, s5 - b5, s20 - b20, b5, atrValue / bar.close], excess, total });
  }
  const byIndex = new Map<number, StockDay>();
  for (const d of aligned) byIndex.set(d.i, d);

  // Benchmark-only rows for the market model, over all benchmark history.
  interface BenchDay {
    j: number;
    features: number[];
    ret: number | null;
  }
  const benchDays: BenchDay[] = [];
  for (let j = 20; j < benchmarkBars.length; j++) {
    const b5 = benchRet(j, 5);
    const b20 = benchRet(j, 20);
    const atrValue = benchInd.atr14[j]!;
    if (b5 === null || b20 === null || !Number.isFinite(atrValue)) continue;
    const future = benchmarkBars[j + horizon];
    benchDays.push({ j, features: [b5, b20, atrValue / benchmarkBars[j]!.close], ret: future ? future.close / benchmarkBars[j]!.close - 1 : null });
  }
  const benchRowAt = new Map<number, readonly number[]>();
  for (const d of benchDays) benchRowAt.set(d.j, d.features);

  // State accrued over the walk: forecasts made but not yet scored, and the
  // out-of-sample errors/calls already knowable. Memoized results keep
  // repeated calls for the same bar from double-counting.
  const pending = new Map<number, { total: number; direction: Direction }>();
  const oosResiduals: number[] = [];
  let oosHits = 0;
  let oosCalls = 0;
  const memo = new Map<number, MarketRelativePrediction | null>();

  const predictAt = (i: number): MarketRelativePrediction | null => {
    const cached = memo.get(i);
    if (cached !== undefined) return cached;
    const prediction = computeAt(i);
    memo.set(i, prediction);
    return prediction;
  };

  const computeAt = (i: number): MarketRelativePrediction | null => {
    const day = byIndex.get(i);
    const bar = bars[i];
    if (!day || !bar) return null;

    // Absorb forecasts whose horizon outcome is knowable by day i.
    for (const [pi, f] of pending) {
      if (pi > i - horizon) continue;
      const pd = byIndex.get(pi);
      if (!pd || pd.total === null) continue;
      oosResiduals.push(pd.total - f.total);
      if (f.direction !== 'neutral') {
        oosCalls++;
        if (Math.sign(pd.total) === (f.direction === 'up' ? 1 : -1)) oosHits++;
      }
      pending.delete(pi);
    }

    // Training rows: labelled aligned days old enough to be labelled by day i,
    // and benchmark rows likewise.
    const xRows: number[][] = [];
    const xYs: number[] = [];
    const xDays: StockDay[] = [];
    for (const d of aligned) {
      if (d.i > i - horizon) break;
      if (d.excess === null || d.total === null) continue;
      xRows.push(d.features);
      xYs.push(d.excess);
      xDays.push(d);
    }
    const mRows: number[][] = [];
    const mYs: number[] = [];
    for (const d of benchDays) {
      if (d.j > day.j - horizon) break;
      if (d.ret === null) continue;
      mRows.push(d.features);
      mYs.push(d.ret);
    }
    if (xRows.length < minTrain || mRows.length < minTrain) return null;

    const excessFit = fitRidge(xRows, xYs, lambda);
    const marketFit = fitRidge(mRows, mYs, lambda);
    const expectedExcess = options.marketOnly ? 0 : applyRidge(excessFit, day.features);
    const expectedMarket = applyRidge(marketFit, benchRowAt.get(day.j)!);
    const expectedTotal = expectedMarket + expectedExcess;

    // Error scale: out-of-sample residuals once enough exist, else in-sample
    // residuals of the combined model on the training window.
    let sigma: number;
    let bandHalf: number;
    if (oosResiduals.length >= MR_MIN_OOS) {
      sigma = rmse(oosResiduals);
      bandHalf = quantileAbs(oosResiduals, 0.8);
    } else {
      const residuals: number[] = [];
      for (let r = 0; r < xRows.length; r++) {
        const d = xDays[r]!;
        residuals.push(d.total! - (applyRidge(marketFit, benchRowAt.get(d.j)!) + applyRidge(excessFit, xRows[r]!)));
      }
      sigma = rmse(residuals);
      bandHalf = quantileAbs(residuals, 0.8);
    }
    if (!Number.isFinite(sigma) || sigma <= 0 || !Number.isFinite(bandHalf) || bandHalf <= 0) return null;

    const direction: Direction = expectedTotal > edgeK * sigma ? 'up' : expectedTotal < -edgeK * sigma ? 'down' : 'neutral';

    // Confidence: calibrated out-of-sample hit rate of past non-neutral
    // calls, shrunk toward 50%; an unproven model reports low confidence.
    let confidence: Prediction['confidence'];
    if (oosCalls >= MR_MIN_OOS) {
      const p = (oosHits + MR_CONFIDENCE_PRIOR * 0.5) / (oosCalls + MR_CONFIDENCE_PRIOR);
      const value = Math.round(Math.min(1, Math.max(0, p)) * 100);
      confidence = { level: value >= 60 ? 'high' : value >= 35 ? 'medium' : 'low', value };
    } else {
      confidence = { level: 'low', value: 0 };
    }

    pending.set(i, { total: expectedTotal, direction });

    const atrValue = ind.atr14[i]!;
    const score = Math.round(Math.max(-100, Math.min(100, (expectedTotal / (2 * sigma)) * 100)));
    const directionThreshold = edgeK * 50; // |score| at the neutral-band edge
    let mid = bar.close * (1 + expectedTotal);
    let low = mid - bandHalf * bar.close;
    let high = mid + bandHalf * bar.close;
    if (horizon === 1 && options.priceLimit) {
      const floor = bar.close * (1 - options.priceLimit);
      const ceiling = bar.close * (1 + options.priceLimit);
      low = Math.min(Math.max(low, floor), ceiling);
      mid = Math.min(Math.max(mid, floor), ceiling);
      high = Math.min(Math.max(high, floor), ceiling);
    }
    low = Math.max(low, 0);

    return {
      model: 'market-relative',
      asOf: bar.date,
      horizon,
      basePrice: bar.close,
      score,
      direction,
      regime: regimeAt(ind, i), // displayed for continuity; the challenger does not gate on it
      directionThreshold,
      confidence,
      target: { kind: options.targetKind ?? 'close', low, mid, high },
      atrPct: (atrValue / bar.close) * 100,
      rules: evaluateAt(bars, ind, i, { horizon })?.rules ?? [],
      benchmark: { symbol: benchmarkSymbol, date: benchmarkBars[day.j]!.date },
      expected: { totalPct: expectedTotal * 100, marketPct: expectedMarket * 100, excessPct: expectedExcess * 100 },
      sigmaPct: sigma * 100,
      trainSamples: xRows.length,
      oosSamples: oosResiduals.length,
    };
  };

  return { predictAt };
}

/**
 * Predict from the last bar of `bars`, fitting on everything knowable by then.
 * Returns null without enough aligned history; the caller falls back to the rule engine.
 */
export function predictMarketRelative(
  bars: readonly Bar[],
  benchmarkBars: readonly Bar[],
  options: MarketRelativeOptions,
): MarketRelativePrediction | null {
  if (bars.length < MIN_BARS || benchmarkBars.length < MIN_BARS) return null;
  return createMarketRelativePredictor(bars, benchmarkBars, options).predictAt(bars.length - 1);
}
