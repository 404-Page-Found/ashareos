import { describe, expect, it } from 'vitest';
import { maxDrawdown, runBacktest } from '../../src/shared/backtest';
import { MIN_BARS, predict } from '../../src/shared/rules/engine';
import { makeBars } from './helpers';

describe('maxDrawdown', () => {
  it('finds the largest peak-to-trough decline', () => {
    expect(maxDrawdown([1, 1.2, 0.9, 1.1, 0.6])).toBeCloseTo(0.5, 12);
  });

  it('is zero for a non-decreasing or empty series', () => {
    expect(maxDrawdown([1, 1, 2, 3])).toBe(0);
    expect(maxDrawdown([])).toBe(0);
  });
});

describe('runBacktest', () => {
  it('reports no samples when history is too short', () => {
    const report = runBacktest(makeBars(MIN_BARS + 2), { horizon: 5 });
    expect(report).toMatchObject({ samples: 0, signals: 0, hitRate: null, avgErrorPct: null, maxDrawdownPct: 0, buyHoldReturnPct: null, excessReturnPts: null });
    expect(report.equity).toEqual([]);
  });

  it('scores every bar that has both enough history and a future close', () => {
    const horizon = 5;
    const bars = makeBars(200, { noise: 0.03, seed: 8 });
    const report = runBacktest(bars, { horizon });
    expect(report.samples).toBe(200 - (MIN_BARS - 1) - horizon);
    expect(report.from).toBe(bars[MIN_BARS - 1]!.date);
    expect(report.to).toBe(bars.at(-1)!.date);
    const { up, down, neutral } = report.byDirection;
    expect(up.count + down.count + neutral.count).toBe(report.samples);
    expect(report.signals).toBe(up.count + down.count);
    expect(neutral.hits).toBe(0);
  });

  it('gets a perfect hit rate and no drawdown on a monotonic uptrend', () => {
    const report = runBacktest(makeBars(200, { drift: 0.004 }), { horizon: 5 });
    expect(report.signals).toBeGreaterThan(0);
    expect(report.byDirection.down.count).toBe(0);
    expect(report.hitRate).toBe(1);
    expect(report.maxDrawdownPct).toBe(0);
    expect(report.signalReturnPct).toBeGreaterThan(0);
  });

  it('matches a hand-rolled walk-forward loop', () => {
    const horizon = 3;
    const bars = makeBars(140, { noise: 0.04, seed: 17 });
    let signals = 0;
    let hits = 0;
    let errorSum = 0;
    let samples = 0;
    for (let i = MIN_BARS - 1; i + horizon < bars.length; i++) {
      const p = predict(bars.slice(0, i + 1), { horizon })!;
      const actual = bars[i + horizon]!.close;
      samples++;
      errorSum += Math.abs(p.target.mid - actual) / actual;
      if (p.direction === 'neutral') continue;
      signals++;
      if ((p.direction === 'up') === actual > bars[i]!.close && actual !== bars[i]!.close) hits++;
    }
    const report = runBacktest(bars, { horizon });
    expect(report.signals).toBe(signals);
    expect(report.hits).toBe(hits);
    expect(report.hitRate).toBeCloseTo(hits / signals, 12);
    expect(report.avgErrorPct).toBeCloseTo((errorSum / samples) * 100, 10);
  });

  it('builds the equity curve from non-overlapping periods', () => {
    const horizon = 5;
    const bars = makeBars(200, { noise: 0.03, seed: 8 });
    const report = runBacktest(bars, { horizon });
    const periods = Math.ceil(report.samples / horizon);
    expect(report.equity).toHaveLength(periods + 1);
    expect(report.equity[0]).toEqual({ date: bars[MIN_BARS - 1]!.date, value: 1 });
    expect(report.signalReturnPct).toBeCloseTo((report.equity.at(-1)!.value - 1) * 100, 10);
    expect(report.maxDrawdownPct).toBeCloseTo(maxDrawdown(report.equity.map((e) => e.value)) * 100, 10);
  });

  it('computes buy-and-hold from the first scored close to the last future close', () => {
    const horizon = 5;
    const bars = makeBars(200, { noise: 0.03, seed: 8 });
    const report = runBacktest(bars, { horizon });
    const first = bars.find((bar) => bar.date === report.from)!;
    const last = bars.find((bar) => bar.date === report.to)!;
    expect(report.buyHoldReturnPct).toBeCloseTo((last.close / first.close - 1) * 100, 10);
    expect(report.excessReturnPts).toBeCloseTo(report.signalReturnPct - report.buyHoldReturnPct!, 10);
  });
});
