/**
 * Deterministic rule engine.
 *
 * Each rule looks at indicator values at one bar and returns a score in
 * [-1, 1] with a machine-readable reason. Scores are combined as a weighted
 * average into a total score in [-100, 100], from which direction, confidence
 * and a target price range are derived. There is no randomness and no fitted
 * model: the same bars always give the same output.
 */
import { adx, atr, boll, kdj, macd, obv, rsi, sma, volumeRatio } from '../indicators';
import type { AdxSeries, BollSeries, KdjSeries, MacdSeries } from '../indicators';
import type { Bar } from '../types';

/** Bars required before every indicator used by the rules is defined (MA60). */
export const MIN_BARS = 60;
/** |score| at or above this value yields an up/down call; below it is neutral. */
export const DIRECTION_THRESHOLD = 20;
/** Higher bar for up/down calls in a choppy (low-ADX) regime, where signals are noisier. */
export const CHOP_DIRECTION_THRESHOLD = 30;
/** ADX at or above this value enters the trend regime… */
export const TREND_ADX_ENTER = 25;
/** …and below this value leaves it; between the two the previous regime persists. */
export const TREND_ADX_EXIT = 20;
/** Share of the expected move (ATR × √horizon) that a full ±100 score shifts the target centre by. */
export const DRIFT_FACTOR = 0.5;
/** Half-width of the target range as a multiple of ATR × √horizon. */
export const RANGE_HALF_WIDTH = { close: 0.6, range: 1 } as const;
export const HIGH_VOLATILITY_ATR_PCT = 4;
export const LOW_VOLATILITY_ATR_PCT = 1.5;

export type RuleId = 'trend' | 'longTrend' | 'macd' | 'rsi' | 'kdj' | 'boll' | 'volume' | 'obv' | 'moneyFlow' | 'atr';
export type Direction = 'up' | 'down' | 'neutral';
/** Market regime the weight set is gated on: trending or choppy. */
export type Regime = 'trend' | 'chop';
export type ConfidenceLevel = 'low' | 'medium' | 'high';
/** `close`: range for the closing price; `range`: expected low–high span. */
export type TargetKind = keyof typeof RANGE_HALF_WIDTH;

/**
 * moneyFlow has weight 0: it is computed and shown but does not move the score.
 * On the frozen evaluation set (docs/ACCURACY.md) it cost 2.4 pts of mean excess
 * return and its standalone IC was within noise. Raise it only with a measured gain.
 */
export const RULE_WEIGHTS: Readonly<Record<RuleId, number>> = {
  trend: 15,
  longTrend: 10,
  macd: 15,
  rsi: 10,
  kdj: 10,
  boll: 10,
  volume: 10,
  obv: 10,
  moneyFlow: 0,
  atr: 0,
};

/** Trend regime: momentum rules (MA alignment, MACD, long trend) carry the score. */
export const RULE_WEIGHTS_TREND: Readonly<Record<RuleId, number>> = RULE_WEIGHTS;

/**
 * Chop regime: mean-reversion rules (RSI, KDJ, Bollinger) carry the score and
 * momentum rules are cut back, since trend-following signals whipsaw in a
 * sideways market.
 */
export const RULE_WEIGHTS_CHOP: Readonly<Record<RuleId, number>> = {
  trend: 5,
  longTrend: 5,
  macd: 5,
  rsi: 20,
  kdj: 20,
  boll: 15,
  volume: 10,
  obv: 10,
  moneyFlow: 0,
  atr: 0,
};

export const REGIME_WEIGHTS: Readonly<Record<Regime, Readonly<Record<RuleId, number>>>> = {
  trend: RULE_WEIGHTS_TREND,
  chop: RULE_WEIGHTS_CHOP,
};

export interface IndicatorSet {
  ma5: number[];
  ma10: number[];
  ma20: number[];
  ma60: number[];
  macd: MacdSeries;
  rsi14: number[];
  kdj: KdjSeries;
  boll: BollSeries;
  atr14: number[];
  volRatio: number[];
  obv: number[];
  obvMa20: number[];
  adx: AdxSeries;
}

export interface RuleResult {
  id: RuleId;
  weight: number;
  /** -1 (bearish) … 1 (bullish). */
  score: number;
  /** i18n key suffix describing which branch fired, e.g. "macd.goldenCross". */
  reason: string;
  /** Values quoted in the explanation. */
  params: Record<string, number>;
}

export interface PredictOptions {
  /** Horizon in trading days. */
  horizon: number;
  targetKind?: TargetKind;
  /** Daily price limit as a fraction; clamps the target when horizon is 1. */
  priceLimit?: number | null;
}

export interface Prediction {
  asOf: string;
  horizon: number;
  basePrice: number;
  /** -100 … 100. */
  score: number;
  direction: Direction;
  /** Regime the weight set and direction threshold were gated on. */
  regime: Regime;
  /** |score| needed for an up/down call under the active regime. */
  directionThreshold: number;
  confidence: { level: ConfidenceLevel; value: number };
  target: { kind: TargetKind; low: number; mid: number; high: number };
  atrPct: number;
  rules: RuleResult[];
}

export function computeIndicators(bars: readonly Bar[]): IndicatorSet {
  const close = bars.map((b) => b.close);
  const obvSeries = obv(bars);
  return {
    ma5: sma(close, 5),
    ma10: sma(close, 10),
    ma20: sma(close, 20),
    ma60: sma(close, 60),
    macd: macd(close),
    rsi14: rsi(close, 14),
    kdj: kdj(bars),
    boll: boll(close),
    atr14: atr(bars, 14),
    volRatio: volumeRatio(
      bars.map((b) => b.volume),
      5,
    ),
    obv: obvSeries,
    obvMa20: sma(obvSeries, 20),
    adx: adx(bars),
  };
}

type RuleFn = (bars: readonly Bar[], ind: IndicatorSet, i: number) => Omit<RuleResult, 'id' | 'weight'>;

const at = (series: readonly number[], i: number): number => series[i] ?? NaN;
const result = (score: number, reason: string, params: Record<string, number> = {}) => ({ score, reason, params });
const insufficient = () => result(0, 'insufficient');
const anyNaN = (...values: number[]) => values.some((v) => !Number.isFinite(v));

/** Direction of the most recent crossover of `a` over `b` within the last `lookback` bars, if any. */
function recentCross(a: readonly number[], b: readonly number[], i: number, lookback: number): 'up' | 'down' | null {
  for (let p = i; p > i - lookback && p >= 1; p--) {
    const now = at(a, p) - at(b, p);
    const before = at(a, p - 1) - at(b, p - 1);
    if (anyNaN(now, before)) return null;
    if (before <= 0 && now > 0) return 'up';
    if (before >= 0 && now < 0) return 'down';
  }
  return null;
}

const rules: Record<RuleId, RuleFn> = {
  trend(bars, ind, i) {
    const c = bars[i]!.close;
    const [ma5, ma10, ma20] = [at(ind.ma5, i), at(ind.ma10, i), at(ind.ma20, i)];
    if (anyNaN(ma5, ma10, ma20)) return insufficient();
    const params = { close: c, ma5, ma10, ma20 };
    if (c > ma5 && ma5 > ma10 && ma10 > ma20) return result(1, 'trend.bullAligned', params);
    if (c < ma5 && ma5 < ma10 && ma10 < ma20) return result(-1, 'trend.bearAligned', params);
    if (c > ma20) return result(0.4, 'trend.aboveMa20', params);
    if (c < ma20) return result(-0.4, 'trend.belowMa20', params);
    return result(0, 'trend.flat', params);
  },

  longTrend(bars, ind, i) {
    const c = bars[i]!.close;
    const ma60 = at(ind.ma60, i);
    const ma20 = at(ind.ma20, i);
    const ma20Before = at(ind.ma20, i - 5);
    if (anyNaN(ma60, ma20, ma20Before)) return insufficient();
    const score = 0.5 * Math.sign(c - ma60) + 0.5 * Math.sign(ma20 - ma20Before);
    const params = { close: c, ma60, ma20, ma20Before };
    if (score >= 1) return result(1, 'longTrend.bull', params);
    if (score <= -1) return result(-1, 'longTrend.bear', params);
    return result(score, 'longTrend.mixed', params);
  },

  macd(_bars, ind, i) {
    const { dif, dea, hist } = ind.macd;
    const [d, e, h, hPrev] = [at(dif, i), at(dea, i), at(hist, i), at(hist, i - 1)];
    if (anyNaN(d, e, h, hPrev)) return insufficient();
    const params = { dif: d, dea: e, hist: h };
    const cross = recentCross(dif, dea, i, 3);
    if (cross === 'up') return result(1, 'macd.goldenCross', params);
    if (cross === 'down') return result(-1, 'macd.deadCross', params);
    if (d > e) return h > hPrev ? result(0.6, 'macd.bullExpanding', params) : result(0.3, 'macd.bullFading', params);
    if (d < e) return h < hPrev ? result(-0.6, 'macd.bearExpanding', params) : result(-0.3, 'macd.bearFading', params);
    return result(0, 'macd.flat', params);
  },

  rsi(_bars, ind, i) {
    const value = at(ind.rsi14, i);
    if (anyNaN(value)) return insufficient();
    const params = { rsi: value };
    if (value < 20) return result(1, 'rsi.deepOversold', params);
    if (value < 30) return result(0.6, 'rsi.oversold', params);
    if (value > 80) return result(-1, 'rsi.deepOverbought', params);
    if (value > 70) return result(-0.6, 'rsi.overbought', params);
    if (value > 50) return result(0.3, 'rsi.strong', params);
    if (value < 50) return result(-0.3, 'rsi.weak', params);
    return result(0, 'rsi.neutral', params);
  },

  kdj(_bars, ind, i) {
    const [k, d, j] = [at(ind.kdj.k, i), at(ind.kdj.d, i), at(ind.kdj.j, i)];
    if (anyNaN(k, d, j)) return insufficient();
    const params = { k, d, j };
    const cross = recentCross(ind.kdj.k, ind.kdj.d, i, 2);
    if (cross === 'up') return d < 30 ? result(1, 'kdj.lowGoldenCross', params) : result(0.5, 'kdj.goldenCross', params);
    if (cross === 'down') return d > 70 ? result(-1, 'kdj.highDeadCross', params) : result(-0.5, 'kdj.deadCross', params);
    if (j < 0) return result(0.6, 'kdj.jOversold', params);
    if (j > 100) return result(-0.6, 'kdj.jOverbought', params);
    if (k > d) return result(0.2, 'kdj.kAboveD', params);
    if (k < d) return result(-0.2, 'kdj.kBelowD', params);
    return result(0, 'kdj.flat', params);
  },

  boll(bars, ind, i) {
    const c = bars[i]!.close;
    const [mid, upper, lower] = [at(ind.boll.mid, i), at(ind.boll.upper, i), at(ind.boll.lower, i)];
    if (anyNaN(mid, upper, lower)) return insufficient();
    const params = { close: c, mid, upper, lower };
    if (upper === mid) return result(0, 'boll.flat', params);
    if (c < lower) return result(0.8, 'boll.belowLower', params);
    if (c > upper) return result(-0.8, 'boll.aboveUpper', params);
    const position = (c - mid) / (upper - mid);
    if (position > 0) return result(0.4 * position, 'boll.aboveMid', params);
    if (position < 0) return result(0.4 * position, 'boll.belowMid', params);
    return result(0, 'boll.flat', params);
  },

  volume(bars, ind, i) {
    // Turnover rate (换手率) is the cleaner activity measure: it normalises
    // by the float, so it is comparable across symbols and unaffected by
    // share-count changes. It is only used when the five immediately
    // preceding sessions all have turnover data; otherwise the raw volume
    // ratio takes over, so the comparison window is always complete.
    const turnover = bars[i]!.turnover;
    let ratio: number;
    let turnoverBasis = false;
    if (turnover !== undefined && Number.isFinite(turnover)) {
      let sum = 0;
      let complete = true;
      for (let p = i - 1; p >= i - 5; p--) {
        const prevTurnover = bars[p]?.turnover;
        if (prevTurnover === undefined || !Number.isFinite(prevTurnover)) {
          complete = false;
          break;
        }
        sum += prevTurnover;
      }
      if (complete && sum > 0) {
        ratio = turnover / (sum / 5);
        turnoverBasis = true;
      } else {
        ratio = at(ind.volRatio, i);
      }
    } else {
      ratio = at(ind.volRatio, i);
    }
    if (!turnoverBasis && anyNaN(ratio)) return insufficient();
    const prev = bars[i - 1];
    if (!prev) return insufficient();
    const change = bars[i]!.close - prev.close;
    const params = { ratio };
    if (turnoverBasis) {
      if (ratio >= 1.5 && change > 0) return result(1, 'volume.turnoverSurgeUp', params);
      if (ratio >= 1.5 && change < 0) return result(-1, 'volume.turnoverSurgeDown', params);
      if (ratio <= 0.6 && change > 0) return result(-0.2, 'volume.turnoverShrinkUp', params);
      if (ratio <= 0.6 && change < 0) return result(0.2, 'volume.turnoverShrinkDown', params);
      return result(0, 'volume.turnoverNormal', params);
    }
    if (ratio >= 1.5 && change > 0) return result(1, 'volume.surgeUp', params);
    if (ratio >= 1.5 && change < 0) return result(-1, 'volume.surgeDown', params);
    if (ratio <= 0.6 && change > 0) return result(-0.2, 'volume.shrinkUp', params);
    if (ratio <= 0.6 && change < 0) return result(0.2, 'volume.shrinkDown', params);
    return result(0, 'volume.normal', params);
  },

  /**
   * Main-force money flow (主力资金): cumulative net inflow over the last 5
   * sessions relative to traded amount. Scores the direction of big money,
   * which a 5-day move is mostly driven by. Needs the source to provide
   * mainNetInflow (Eastmoney does; Tencent and CSV do not).
   */
  moneyFlow(bars, _ind, i) {
    // Require the full five-session window: a partial window would be scored
    // as if it were a complete five-session signal.
    let flow = 0;
    let amount = 0;
    for (let p = i; p > i - 5; p--) {
      const inflow = bars[p]?.mainNetInflow;
      const traded = bars[p]?.amount;
      if (inflow === undefined || !Number.isFinite(inflow) || traded === undefined || !(traded > 0)) {
        return insufficient();
      }
      flow += inflow;
      amount += traded;
    }
    const pct = (flow / amount) * 100;
    const params = { pct: Math.abs(pct), days: 5 };
    if (pct >= 5) return result(1, 'moneyFlow.strongInflow', params);
    if (pct >= 2) return result(0.5, 'moneyFlow.inflow', params);
    if (pct <= -5) return result(-1, 'moneyFlow.strongOutflow', params);
    if (pct <= -2) return result(-0.5, 'moneyFlow.outflow', params);
    return result(0, 'moneyFlow.flat', params);
  },

  obv(_bars, ind, i) {
    const [now, before, mean] = [at(ind.obv, i), at(ind.obv, i - 5), at(ind.obvMa20, i)];
    if (anyNaN(now, before, mean)) return insufficient();
    const params = { obv: now, obvMa20: mean };
    if (now > mean && now > before) return result(1, 'obv.rising', params);
    if (now < mean && now < before) return result(-1, 'obv.falling', params);
    return result(0, 'obv.mixed', params);
  },

  /** Not directional: volatility only widens the range and lowers confidence. */
  atr(bars, ind, i) {
    const value = at(ind.atr14, i);
    if (anyNaN(value)) return insufficient();
    const atrPct = (value / bars[i]!.close) * 100;
    const params = { atr: value, atrPct };
    if (atrPct > HIGH_VOLATILITY_ATR_PCT) return result(0, 'atr.high', params);
    if (atrPct < LOW_VOLATILITY_ATR_PCT) return result(0, 'atr.low', params);
    return result(0, 'atr.normal', params);
  },
};

const RULE_ORDER = Object.keys(RULE_WEIGHTS) as RuleId[];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Regime at bar `i` with hysteresis: trend once ADX reaches TREND_ADX_ENTER,
 * chop once it falls below TREND_ADX_EXIT, unchanged between the two. Before
 * ADX is defined the market is treated as choppy (the conservative regime:
 * higher direction threshold).
 */
export function regimeAt(ind: IndicatorSet, i: number): Regime {
  for (let p = Math.min(i, ind.adx.adx.length - 1); p >= 0; p--) {
    const value = ind.adx.adx[p]!;
    if (!Number.isFinite(value)) continue;
    if (value >= TREND_ADX_ENTER) return 'trend';
    if (value < TREND_ADX_EXIT) return 'chop';
  }
  return 'chop';
}

/**
 * Evaluate all rules at bar `i` using precomputed indicators.
 * Returns null when there is not enough history.
 */
export function evaluateAt(
  bars: readonly Bar[],
  ind: IndicatorSet,
  i: number,
  options: PredictOptions,
): Prediction | null {
  const bar = bars[i];
  if (!bar || i < MIN_BARS - 1) return null;
  if (!Number.isInteger(options.horizon) || options.horizon < 1) throw new RangeError('horizon must be a positive integer');

  const regime = regimeAt(ind, i);
  const weights = REGIME_WEIGHTS[regime];
  const fired: RuleResult[] = RULE_ORDER.map((id) => ({ id, weight: weights[id], ...rules[id](bars, ind, i) }));

  let weighted = 0;
  let totalWeight = 0;
  for (const rule of fired) {
    // A rule without its input data (reason 'insufficient') does not
    // participate: its zero score must not dilute the weighted average.
    if (rule.reason === 'insufficient') continue;
    weighted += rule.weight * rule.score;
    totalWeight += rule.weight;
  }
  const score = totalWeight > 0 ? (weighted / totalWeight) * 100 : 0;
  const directionThreshold = regime === 'trend' ? DIRECTION_THRESHOLD : CHOP_DIRECTION_THRESHOLD;
  const direction: Direction = score >= directionThreshold ? 'up' : score <= -directionThreshold ? 'down' : 'neutral';

  const atrValue = at(ind.atr14, i);
  const atrPct = (atrValue / bar.close) * 100;

  // Confidence: strength of the score plus how many directional rules agree with it,
  // penalised when volatility is high.
  const directional = fired.filter((r) => r.weight > 0 && r.score !== 0);
  const agreeing = directional.filter((r) => Math.sign(r.score) === Math.sign(score)).length;
  const agreement = directional.length > 0 && score !== 0 ? agreeing / directional.length : 0;
  const penalty = atrPct > HIGH_VOLATILITY_ATR_PCT ? 10 : 0;
  const confidenceValue = Math.round(clamp(Math.abs(score) * 0.6 + agreement * 40 - penalty, 0, 100));
  const level: ConfidenceLevel = confidenceValue >= 60 ? 'high' : confidenceValue >= 35 ? 'medium' : 'low';

  const kind: TargetKind = options.targetKind ?? 'close';
  const expectedMove = atrValue * Math.sqrt(options.horizon);
  let mid = bar.close + (score / 100) * DRIFT_FACTOR * expectedMove;
  let low = mid - RANGE_HALF_WIDTH[kind] * expectedMove;
  let high = mid + RANGE_HALF_WIDTH[kind] * expectedMove;
  if (options.horizon === 1 && options.priceLimit) {
    const floor = bar.close * (1 - options.priceLimit);
    const ceiling = bar.close * (1 + options.priceLimit);
    low = clamp(low, floor, ceiling);
    mid = clamp(mid, floor, ceiling);
    high = clamp(high, floor, ceiling);
  }
  low = Math.max(low, 0);

  return {
    asOf: bar.date,
    horizon: options.horizon,
    basePrice: bar.close,
    score,
    direction,
    regime,
    directionThreshold,
    confidence: { level, value: confidenceValue },
    target: { kind, low, mid, high },
    atrPct,
    rules: fired,
  };
}

/** Predict from the last bar of `bars`. Returns null with fewer than MIN_BARS bars. */
export function predict(bars: readonly Bar[], options: PredictOptions): Prediction | null {
  if (bars.length < MIN_BARS) return null;
  return evaluateAt(bars, computeIndicators(bars), bars.length - 1, options);
}
