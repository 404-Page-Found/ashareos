import { describe, expect, it } from 'vitest';
import { foldStats } from '../../scripts/evalLib.mjs';

const engine = {
  spearman: () => null,
};

const sample = (direction: 'up' | 'down' | 'neutral', actualReturn: number, covered: boolean) => ({
  date: '2026-01-01',
  outcomeDate: '2026-01-08',
  direction,
  rules: {},
  actualReturn,
  covered,
  errorPct: 0.01,
});

describe('foldStats', () => {
  it('computes range coverage as a percentage, never a blanket null', () => {
    // Regression: a misplaced `* 100` outside the map made this always null.
    const stats = foldStats(engine, [
      sample('up', 0.01, true),
      sample('up', -0.01, false),
      sample('neutral', 0.02, true),
      sample('down', 0.01, false),
    ]);
    expect(stats.rangeCoveragePct).toBe(50);
  });

  it('excess proxy is the up-call mean minus the all-days mean', () => {
    const stats = foldStats(engine, [
      sample('up', 0.06, true),
      sample('neutral', 0.02, true),
      sample('down', 0.02, false), // price rose: the down call missed
    ]);
    // up mean 6%, all-days mean (6 + 2 + 2) / 3 = 3.33% → proxy 2.67 pts
    expect(stats.upFwdPts).toBe(6);
    expect(stats.allFwdPts).toBe(3.33);
    expect(stats.excessProxyPts).toBe(2.67);
    expect(stats.signals).toBe(2);
    expect(stats.hitRatePct).toBe(50);
  });

  it('returns nulls when there is nothing to score', () => {
    const stats = foldStats(engine, []);
    expect(stats.hitRatePct).toBeNull();
    expect(stats.excessProxyPts).toBeNull();
    expect(stats.rangeCoveragePct).toBeNull();
  });
});
