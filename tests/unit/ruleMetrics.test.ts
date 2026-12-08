import { describe, expect, it } from 'vitest';
import { runBacktest } from '../../src/shared/backtest';
import { RULE_WEIGHTS } from '../../src/shared/rules/engine';
import type { Direction, RuleId } from '../../src/shared/rules/engine';
import { computeRuleMetrics, spearman } from '../../src/shared/ruleMetrics';
import type { RuleSample } from '../../src/shared/ruleMetrics';
import { makeBars } from './helpers';

const RULE_IDS = Object.keys(RULE_WEIGHTS) as RuleId[];

function sample(overrides: { score: number; direction?: Direction; confidence?: number; actualReturn: number; rule?: Partial<Record<RuleId, number>> }): RuleSample {
  const rules = Object.fromEntries(RULE_IDS.map((id) => [id, 0])) as Record<RuleId, number>;
  Object.assign(rules, overrides.rule ?? {});
  const direction: Direction = overrides.direction ?? (overrides.score >= 20 ? 'up' : overrides.score <= -20 ? 'down' : 'neutral');
  return {
    date: '2024-01-01',
    rules,
    score: overrides.score,
    direction,
    confidence: overrides.confidence ?? 50,
    actualReturn: overrides.actualReturn,
  };
}

describe('spearman', () => {
  it('is 1 for a perfect monotone relation and -1 for its inverse', () => {
    const xs = [1, 2, 3, 4, 5];
    expect(spearman(xs, [10, 20, 30, 40, 50])).toBeCloseTo(1);
    expect(spearman(xs, [50, 40, 30, 20, 10])).toBeCloseTo(-1);
  });

  it('assigns average ranks to ties', () => {
    // ranks of xs: 1.5, 1.5, 3; ranks of ys: 1, 2, 3
    const value = spearman([1, 1, 2], [1, 2, 3]);
    expect(value).not.toBeNull();
    expect(value!).toBeGreaterThan(0);
    expect(value!).toBeLessThan(1);
  });

  it('is null with too few observations or a constant side', () => {
    expect(spearman([1, 2], [1, 2])).toBeNull();
    expect(spearman([5, 5, 5], [1, 2, 3])).toBeNull();
    expect(spearman([], [])).toBeNull();
  });
});

describe('computeRuleMetrics', () => {
  it('measures per-rule IC and hit rate independently', () => {
    // Tied rule scores with identically tied returns are perfectly rank-correlated.
    const samples = [
      sample({ score: 30, actualReturn: 0.02, rule: { trend: 1, macd: -1 } }),
      sample({ score: 40, actualReturn: 0.02, rule: { trend: 1, macd: -1 } }),
      sample({ score: -30, actualReturn: -0.01, rule: { trend: -1, macd: 1 } }),
      sample({ score: -40, actualReturn: -0.01, rule: { trend: -1, macd: 1 } }),
    ];
    const metrics = computeRuleMetrics(samples, RULE_IDS);
    const trend = metrics.perRule.find((r) => r.id === 'trend')!;
    const macd = metrics.perRule.find((r) => r.id === 'macd')!;
    const rsi = metrics.perRule.find((r) => r.id === 'rsi')!;
    expect(trend.active).toBe(4);
    expect(trend.ic).toBeCloseTo(1);
    expect(trend.hitRate).toBe(1);
    expect(macd.ic).toBeCloseTo(-1);
    expect(macd.hitRate).toBe(0);
    // A rule that never fired has no hit rate and no IC.
    expect(rsi.active).toBe(0);
    expect(rsi.hitRate).toBeNull();
    expect(rsi.ic).toBeNull();
  });

  it('buckets combined scores on the fixed edges, including the extremes', () => {
    const returns = [0.01, -0.01, 0.02, -0.02, 0.03, 0.01];
    const scores = [-100, -60, -20, 0, 20, 100];
    const samples = scores.map((score, i) => sample({ score, actualReturn: returns[i]! }));
    const buckets = computeRuleMetrics(samples, RULE_IDS).scoreBuckets;
    expect(buckets.map((b) => [b.min, b.max])).toEqual([
      [-100, -60],
      [-60, -20],
      [-20, 0],
      [0, 20],
      [20, 60],
      [60, 100],
    ]);
    // -100 is included in the first bucket; each interior edge opens its own bucket ([min, max)).
    expect(buckets.map((b) => b.count)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(buckets[0]!.avgReturnPct).toBeCloseTo(1);
    expect(buckets[1]!.avgReturnPct).toBeCloseTo(-1);
    expect(buckets[4]!.avgReturnPct).toBeCloseTo(3);
    expect(buckets[4]!.upRate).toBe(1);
  });

  it('calibrates confidence against realized accuracy of directional calls only', () => {
    const samples = [
      sample({ score: 30, direction: 'up', confidence: 10, actualReturn: 0.01 }),
      sample({ score: 30, direction: 'up', confidence: 15, actualReturn: -0.01 }),
      sample({ score: 10, direction: 'neutral', confidence: 90, actualReturn: 0.01 }),
      sample({ score: -30, direction: 'down', confidence: 95, actualReturn: -0.01 }),
    ];
    // The neutral call counts toward the bucket size but not the calibration pair.
    const buckets = computeRuleMetrics(samples, RULE_IDS).confidenceBuckets;
    expect(buckets.map((b) => [b.min, b.max])).toEqual([
      [0, 20],
      [20, 40],
      [40, 60],
      [60, 80],
      [80, 100],
    ]);
    expect(buckets[0]!.count).toBe(2);
    expect(buckets[0]!.avgConfidence).toBeCloseTo(12.5);
    // One of the two low-confidence up calls rose.
    expect(buckets[0]!.accuracy).toBe(0.5);
    expect(buckets[4]!.count).toBe(2);
    // The neutral call is excluded from both calibration numbers; the down call hit.
    expect(buckets[4]!.avgConfidence).toBe(95);
    expect(buckets[4]!.accuracy).toBe(1);
  });

  it('treats an empty sample set as empty buckets with null statistics', () => {
    const metrics = computeRuleMetrics([], RULE_IDS);
    expect(metrics.perRule.every((r) => r.active === 0 && r.ic === null && r.hitRate === null)).toBe(true);
    expect(metrics.scoreBuckets.every((b) => b.count === 0 && b.avgReturnPct === null && b.upRate === null)).toBe(true);
    expect(metrics.confidenceBuckets.every((b) => b.count === 0 && b.accuracy === null)).toBe(true);
  });
});

describe('runBacktest rule metrics', () => {
  it('reports one entry per rule and buckets that cover every sample', () => {
    const bars = makeBars(160, { drift: 0.001, noise: 0.02, seed: 7 });
    const report = runBacktest(bars, { horizon: 5 });
    expect(report.samples).toBeGreaterThan(0);
    expect(report.ruleMetrics.perRule.map((r) => r.id)).toEqual(RULE_IDS);
    for (const rule of report.ruleMetrics.perRule) {
      expect(rule.active).toBeLessThanOrEqual(report.samples);
    }
    expect(report.ruleMetrics.scoreBuckets.reduce((sum, b) => sum + b.count, 0)).toBe(report.samples);
    expect(report.ruleMetrics.confidenceBuckets.reduce((sum, b) => sum + b.count, 0)).toBe(report.samples);
    // With noise-driven bars at least one directional rule should have fired.
    expect(report.ruleMetrics.perRule.some((r) => r.active > 0)).toBe(true);
  });
});
