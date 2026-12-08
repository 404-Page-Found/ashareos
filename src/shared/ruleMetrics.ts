/**
 * Per-rule measurement harness.
 *
 * The backtest already evaluates every rule at every scored bar and knows the
 * realized return over the horizon. This module turns those paired
 * observations into measurements: per-rule IC (Spearman rank correlation
 * between rule score and realized return), per-rule hit rate, score-bucket
 * monotonicity, and confidence calibration. All statistics are descriptive:
 * they answer "which rules earned their weight on this sample", nothing more.
 */
import type { Direction, RuleId } from './rules/engine';

/** One scored bar: every rule's score, the combined call, and what actually happened. */
export interface RuleSample {
  date: string;
  /** Score each rule returned at this bar, in [-1, 1]. */
  rules: Record<RuleId, number>;
  /** Combined score in [-100, 100]. */
  score: number;
  direction: Direction;
  /** Confidence value in [0, 100]. */
  confidence: number;
  /** Realized close-to-close return over the horizon, as a fraction. */
  actualReturn: number;
}

/** Average-rank ordering of `values`; ties share the mean of their ranks. */
function ranks(values: readonly number[]): number[] {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array<number>(values.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]!.v === order[i]!.v) j++;
    const mean = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]!.i] = mean;
    i = j + 1;
  }
  return out;
}

/**
 * Spearman rank correlation, or null when either side has fewer than two
 * distinct values (correlation is undefined) or fewer than 3 observations.
 */
export function spearman(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  if (new Set(xs).size < 2 || new Set(ys).size < 2) return null;
  const rx = ranks(xs.slice(0, n));
  const ry = ranks(ys.slice(0, n));
  const meanX = rx.reduce((a, b) => a + b, 0) / n;
  const meanY = ry.reduce((a, b) => a + b, 0) / n;
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = rx[i]! - meanX;
    const dy = ry[i]! - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  if (varX === 0 || varY === 0) return null;
  return cov / Math.sqrt(varX * varY);
}

export interface RuleMetric {
  id: RuleId;
  /** Bars at which the rule returned a non-zero (directional) score. */
  active: number;
  /** Spearman correlation of rule score vs realized return across all samples. */
  ic: number | null;
  /** Share of active bars where sign(score) matched sign(realized return). */
  hitRate: number | null;
}

export interface ScoreBucket {
  /** Inclusive lower bound of the combined score. */
  min: number;
  /** Exclusive upper bound, except the last bucket which includes 100. */
  max: number;
  count: number;
  /** Mean realized return in percent; null when empty. */
  avgReturnPct: number | null;
  /** Share of samples that rose over the horizon; null when empty. */
  upRate: number | null;
}

export interface ConfidenceBucket {
  min: number;
  max: number;
  count: number;
  /** Mean stated confidence among the bucket's directional calls (the population accuracy measures); null when there are none. */
  avgConfidence: number | null;
  /** Share of directional calls in the bucket that hit; null when empty. */
  accuracy: number | null;
}

export interface RuleMetrics {
  perRule: RuleMetric[];
  scoreBuckets: ScoreBucket[];
  confidenceBuckets: ConfidenceBucket[];
}

/** Combined-score buckets, split at 0 and at multiples of the direction threshold. */
const SCORE_EDGES = [-100, -60, -20, 0, 20, 60, 100] as const;
const CONFIDENCE_EDGES = [0, 20, 40, 60, 80, 100] as const;

function bucketize(edges: readonly number[]): { min: number; max: number }[] {
  return edges.slice(0, -1).map((min, i) => ({ min, max: edges[i + 1]! }));
}

function bucketIndex(edges: readonly number[], value: number): number {
  for (let i = 0; i < edges.length - 1; i++) {
    const hi = edges[i + 1]!;
    if (value < hi || (i === edges.length - 2 && value <= hi)) return i;
  }
  return edges.length - 2;
}

export function computeRuleMetrics(samples: readonly RuleSample[], ruleIds: readonly RuleId[]): RuleMetrics {
  const perRule: RuleMetric[] = ruleIds.map((id) => {
    const scores = samples.map((s) => s.rules[id]);
    const returns = samples.map((s) => s.actualReturn);
    const activeSamples = samples.filter((s) => s.rules[id] !== 0);
    const hits = activeSamples.filter((s) => s.rules[id] * s.actualReturn > 0).length;
    return {
      id,
      active: activeSamples.length,
      ic: spearman(scores, returns),
      hitRate: activeSamples.length > 0 ? hits / activeSamples.length : null,
    };
  });

  const scoreDefs = bucketize(SCORE_EDGES);
  const scoreBuckets: ScoreBucket[] = scoreDefs.map((def, i) => {
    const members = samples.filter((s) => bucketIndex(SCORE_EDGES, s.score) === i);
    const up = members.filter((s) => s.actualReturn > 0).length;
    const sum = members.reduce((acc, s) => acc + s.actualReturn, 0);
    return {
      ...def,
      count: members.length,
      avgReturnPct: members.length > 0 ? (sum / members.length) * 100 : null,
      upRate: members.length > 0 ? up / members.length : null,
    };
  });

  const confidenceBuckets: ConfidenceBucket[] = bucketize(CONFIDENCE_EDGES).map((def, i) => {
    const members = samples.filter((s) => bucketIndex(CONFIDENCE_EDGES, s.confidence) === i);
    const directional = members.filter((s) => s.direction !== 'neutral');
    const hits = directional.filter((s) => (s.direction === 'up' ? 1 : -1) * s.actualReturn > 0).length;
    const sum = directional.reduce((acc, s) => acc + s.confidence, 0);
    return {
      ...def,
      count: members.length,
      avgConfidence: directional.length > 0 ? sum / directional.length : null,
      accuracy: directional.length > 0 ? hits / directional.length : null,
    };
  });

  return { perRule, scoreBuckets, confidenceBuckets };
}
