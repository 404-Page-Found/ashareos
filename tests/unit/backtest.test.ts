import { describe, expect, it } from 'vitest';
import { A_SHARE_COSTS, NO_COSTS, feesModelled, maxDrawdown, runBacktest } from '../../src/shared/backtest';
import type { TradingCosts } from '../../src/shared/backtest';
import { MIN_BARS, predict } from '../../src/shared/rules/engine';
import type { Bar } from '../../src/shared/types';
import { makeBars } from './helpers';

/** Independent replay of the long-only rule: terminal value and the mark-to-market values per bar. */
function replayStrategy(bars: readonly Bar[], horizon: number, costs: TradingCosts) {
  const marks: number[] = [];
  let value = 1;
  let i = MIN_BARS - 1;
  marks.push(value);
  while (i + horizon < bars.length) {
    if (predict(bars.slice(0, i + 1), { horizon })?.direction !== 'up') {
      i++;
      marks.push(value);
      continue;
    }
    const shares = value / (1 + costs.buy) / bars[i]!.close;
    marks.push(value / (1 + costs.buy));
    for (let k = i + 1; k <= i + horizon; k++) {
      marks.push(shares * bars[k]!.close * (k === i + horizon ? 1 - costs.sell : 1));
    }
    value = marks.at(-1)!;
    i += horizon;
  }
  for (let k = i + 1; k < bars.length; k++) marks.push(value);
  return { value, marks };
}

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

  it('gets a perfect hit rate on a monotonic uptrend, with only entry fees dipping the curve', () => {
    const report = runBacktest(makeBars(200, { drift: 0.004 }), { horizon: 5 });
    expect(report.signals).toBeGreaterThan(0);
    expect(report.byDirection.down.count).toBe(0);
    expect(report.hitRate).toBe(1);
    expect(report.maxDrawdownPct).toBeCloseTo((A_SHARE_COSTS.buy / (1 + A_SHARE_COSTS.buy)) * 100, 10);
    expect(report.strategyReturnPct).toBeGreaterThan(0);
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

  it('marks the equity curve to market on every bar from the first scored bar to the last', () => {
    const bars = makeBars(200, { noise: 0.03, seed: 8 });
    const report = runBacktest(bars, { horizon: 5 });
    const start = MIN_BARS - 1;
    expect(report.equity).toHaveLength(bars.length - start);
    report.equity.forEach((point, k) => expect(point.date).toBe(bars[start + k]!.date));
    expect(report.equity.at(-1)!.date).toBe(report.to);
    expect(report.equity[0]).toEqual({ date: bars[start]!.date, value: 1 });
    expect(report.maxDrawdownPct).toBeCloseTo(maxDrawdown(replayStrategy(bars, 5, A_SHARE_COSTS).marks) * 100, 10);
  });

  it('matches an independent replay of trades, costs and marks', () => {
    const horizon = 5;
    const bars = makeBars(200, { noise: 0.03, seed: 8 });
    const report = runBacktest(bars, { horizon });
    const replay = replayStrategy(bars, horizon, A_SHARE_COSTS);
    expect(report.equity.at(-1)!.value).toBeCloseTo(replay.value, 10);
    expect(report.strategyReturnPct).toBeCloseTo((replay.value - 1) * 100, 10);
    expect(report.maxDrawdownPct).toBeCloseTo(maxDrawdown(replay.marks) * 100, 10);
  });

  it('is flat with no drawdown when the strategy never buys', () => {
    const report = runBacktest(makeBars(200, { drift: -0.004 }), { horizon: 5 });
    expect(report.byDirection.up.count).toBe(0);
    expect(report.strategyReturnPct).toBe(0);
    expect(report.maxDrawdownPct).toBe(0);
  });

  it('computes buy-and-hold from the first scored close to the last future close, after costs', () => {
    const horizon = 5;
    const bars = makeBars(200, { noise: 0.03, seed: 8 });
    const report = runBacktest(bars, { horizon });
    const first = bars.find((bar) => bar.date === report.from)!;
    const last = bars.find((bar) => bar.date === report.to)!;
    const expected = ((last.close * (1 - 0.0018)) / (first.close * (1 + 0.0013)) - 1) * 100;
    expect(report.buyHoldReturnPct).toBeCloseTo(expected, 10);
    expect(report.excessReturnPts).toBeCloseTo(report.strategyReturnPct - report.buyHoldReturnPct!, 10);
  });

  it('charges no fees when the instrument has no modelled cost schedule', () => {
    const horizon = 5;
    const bars = makeBars(200, { noise: 0.03, seed: 8 });
    const free = runBacktest(bars, { horizon }, NO_COSTS);
    const first = bars.find((bar) => bar.date === free.from)!;
    const last = bars.find((bar) => bar.date === free.to)!;
    expect(free.buyHoldReturnPct).toBeCloseTo((last.close / first.close - 1) * 100, 10);
    expect(free.strategyReturnPct).toBeGreaterThan(runBacktest(bars, { horizon }).strategyReturnPct);
  });

  it('models fees for A-share stocks only', () => {
    expect(feesModelled('SH600519')).toBe(true);
    expect(feesModelled('SZ000001')).toBe(true);
    expect(feesModelled('BJ920002')).toBe(true);
    expect(feesModelled('SH000001')).toBe(false);
    expect(feesModelled('SH510300')).toBe(false);
    expect(feesModelled('HK00700')).toBe(false);
    expect(feesModelled('USAAPL.OQ')).toBe(false);
  });
});
