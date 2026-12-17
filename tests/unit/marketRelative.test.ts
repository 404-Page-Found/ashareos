import { describe, expect, it } from 'vitest';
import { A_SHARE_COSTS, runBacktest } from '../../src/shared/backtest';
import { computeIndicators, evaluateAt } from '../../src/shared/rules/engine';
import {
  MR_MIN_TRAIN,
  benchmarkCandidates,
  createMarketRelativePredictor,
  predictMarketRelative,
} from '../../src/shared/rules/marketRelative';
import type { Bar } from '../../src/shared/types';
import { lcg, makeBars } from './helpers';

/** Benchmark (random walk) plus a stock that tracks it with a planted, predictable excess return. */
function makePair(
  count: number,
  options: { seed?: number; excess?: (t: number, closes: number[], bench: number[]) => number } = {},
): { stock: Bar[]; bench: Bar[] } {
  const { seed = 7, excess } = options;
  const bench = makeBars(count, { noise: 0.008, seed });
  const random = lcg(seed + 1000);
  const stock: Bar[] = [];
  let prev = 50;
  for (let t = 0; t < count; t++) {
    const benchRet = bench[t]!.close / (t > 0 ? bench[t - 1]!.close : bench[0]!.open) - 1;
    const e = excess && t > 0 ? excess(t, stock.map((b) => b.close), bench.map((b) => b.close)) : 0;
    const close = prev * (1 + benchRet + e + (random() - 0.5) * 0.006);
    stock.push({
      date: bench[t]!.date,
      open: prev,
      high: Math.max(prev, close) * 1.003,
      low: Math.min(prev, close) * 0.997,
      close,
      volume: 2000,
    });
    prev = close;
  }
  return { stock, bench };
}

/** Walk the predictor over every scorable day and collect the non-null predictions. */
function walk(stock: Bar[], bench: Bar[], options: { horizon: number }) {
  const predictor = createMarketRelativePredictor(stock, bench, options);
  const out = [];
  for (let i = 0; i + options.horizon < stock.length; i++) {
    const p = predictor.predictAt(i);
    if (p) out.push(p);
  }
  return out;
}

const rel5At = (stock: Bar[], bench: Bar[], date: string): number => {
  const i = stock.findIndex((b) => b.date === date);
  const j = bench.findIndex((b) => b.date === date);
  return stock[i]!.close / stock[i - 5]!.close - 1 - (bench[j]!.close / bench[j - 5]!.close - 1);
};

describe('benchmarkCandidates', () => {
  it('maps boards to their indices with broad fallbacks', () => {
    expect(benchmarkCandidates('SH600519')).toEqual(['SH000001', 'SH000300']);
    expect(benchmarkCandidates('SH688981')[0]).toBe('SH000688');
    expect(benchmarkCandidates('SZ300750')).toEqual(['SZ399006', 'SZ399001', 'SH000300']);
    expect(benchmarkCandidates('SZ000001')).toEqual(['SZ399001', 'SH000300', 'SH000001']);
    expect(benchmarkCandidates('BJ920002')[0]).toBe('BJ899050');
  });

  it('returns nothing for indices, funds and non-A-share symbols', () => {
    expect(benchmarkCandidates('SH000001')).toEqual([]);
    expect(benchmarkCandidates('SZ399006')).toEqual([]);
    expect(benchmarkCandidates('SH510300')).toEqual([]);
    expect(benchmarkCandidates('HK00700')).toEqual([]);
    expect(benchmarkCandidates('USAAPL.OQ')).toEqual([]);
    expect(benchmarkCandidates('not-a-symbol')).toEqual([]);
  });
});

describe('market-relative predictor', () => {
  it('is deterministic and shaped like a Prediction', () => {
    const { stock, bench } = makeBarsPair();
    const a = predictMarketRelative(stock, bench, { horizon: 5 });
    const b = predictMarketRelative(stock, bench, { horizon: 5 });
    expect(a).toEqual(b);
    expect(a).not.toBeNull();
    expect(a!.model).toBe('market-relative');
    expect(a!.expected.totalPct).toBeCloseTo(a!.expected.marketPct + a!.expected.excessPct, 10);
    expect(a!.trainSamples).toBeGreaterThanOrEqual(MR_MIN_TRAIN);
    expect(a!.target.low).toBeLessThanOrEqual(a!.target.mid);
    expect(a!.target.mid).toBeLessThanOrEqual(a!.target.high);
    expect(Math.abs(a!.score)).toBeLessThanOrEqual(100);
  });

  it('returns null without enough labelled history', () => {
    const { stock, bench } = makeBarsPair(150);
    // 150 bars leave far fewer than MR_MIN_TRAIN labelled samples.
    expect(predictMarketRelative(stock, bench, { horizon: 5 })).toBeNull();
  });

  it('recovers a planted relative-strength effect', () => {
    // Today's excess return fades yesterday's 5-day relative return:
    // stocks that outran the benchmark give some back and vice versa.
    const { stock, bench } = makeBarsPairPlanted(0.3);
    const predictions = walk(stock, bench, { horizon: 5 });
    expect(predictions.length).toBeGreaterThan(100);
    // Group by quintile of the 5-day relative return: the planted effect is
    // small, so absolute thresholds would select nothing.
    const rel5s = predictions.map((p) => rel5At(stock, bench, p.asOf)).sort((a, b) => a - b);
    const q20 = rel5s[Math.floor(rel5s.length * 0.2)]!;
    const q80 = rel5s[Math.floor(rel5s.length * 0.8)]!;
    const lagging = predictions.filter((p) => rel5At(stock, bench, p.asOf) <= q20);
    const leading = predictions.filter((p) => rel5At(stock, bench, p.asOf) >= q80);
    expect(lagging.length).toBeGreaterThan(0);
    expect(leading.length).toBeGreaterThan(0);
    const share = (rows: typeof predictions, direction: string) =>
      rows.filter((p) => p.direction === direction).length / rows.length;
    const meanExcess = (rows: typeof predictions) => rows.reduce((sum, p) => sum + p.expected.excessPct, 0) / rows.length;
    // The excess model separates the tails with the right sign…
    expect(meanExcess(lagging)).toBeGreaterThan(0.05);
    expect(meanExcess(leading)).toBeLessThan(-0.05);
    // …and the calls lean the same way: laggards are called up far more than
    // down, leaders are called up far less often than laggards.
    expect(share(lagging, 'up')).toBeGreaterThan(share(lagging, 'down') * 3);
    expect(share(leading, 'up')).toBeLessThan(share(lagging, 'up'));
  });

  it('has no lookahead: later bars never change an earlier call', () => {
    const { stock, bench } = makeBarsPair();
    const cutoff = 300;
    const stockAlt = stock.slice(0, cutoff + 1).concat(makeBars(80, { noise: 0.02, seed: 99, start: 40 }));
    const benchAlt = bench.slice(0, cutoff + 1).concat(makeBars(80, { noise: 0.02, seed: 98, start: 2800 }));
    // Keep dates identical so alignment is unchanged.
    for (let k = cutoff + 1; k < stockAlt.length; k++) {
      stockAlt[k] = { ...stockAlt[k]!, date: stock[k]!.date };
      benchAlt[k] = { ...benchAlt[k]!, date: bench[k]!.date };
    }
    const base = createMarketRelativePredictor(stock, bench, { horizon: 5 });
    const alt = createMarketRelativePredictor(stockAlt, benchAlt, { horizon: 5 });
    for (let i = 0; i <= cutoff - 5; i++) {
      expect(alt.predictAt(i)).toEqual(base.predictAt(i));
    }
  });

  it('stays neutral or silent when nothing is predictable', () => {
    // Pure tracking plus noise: no systematic excess to find.
    const { stock, bench } = makeBarsPair(400);
    const predictions = walk(stock, bench, { horizon: 5 });
    const calls = predictions.filter((p) => p.direction !== 'neutral').length;
    // Whatever it calls, it must be a small minority of days.
    expect(calls).toBeLessThan(predictions.length * 0.4);
  });

  it('skips stock bars without a same-date benchmark bar', () => {
    const { stock, bench } = makeBarsPair(400);
    const gappyBench = bench.filter((_, j) => j % 11 !== 5);
    const alignedCount = walk(stock, gappyBench, { horizon: 5 }).length;
    const fullCount = walk(stock, bench, { horizon: 5 }).length;
    expect(alignedCount).toBeLessThan(fullCount);
  });

  it('clamps the horizon-1 target to the daily price limit', () => {
    const { stock, bench } = makeBarsPair();
    const p = predictMarketRelative(stock, bench, { horizon: 1, priceLimit: 0.1 });
    if (p) {
      const base = p.basePrice;
      expect(p.target.high).toBeLessThanOrEqual(base * 1.1 + 1e-9);
      expect(p.target.low).toBeGreaterThanOrEqual(base * 0.9 - 1e-9);
    }
  });

  it('market-only variant ignores the excess model', () => {
    const { stock, bench } = makeBarsPairPlanted(0.1);
    const full = predictMarketRelative(stock, bench, { horizon: 5 });
    const marketOnly = predictMarketRelative(stock, bench, { horizon: 5, marketOnly: true });
    expect(marketOnly?.expected.excessPct).toBe(0);
    expect(marketOnly?.expected.marketPct).toBeCloseTo(full!.expected.marketPct, 10);
    expect(marketOnly?.expected.totalPct).toBeCloseTo(marketOnly!.expected.marketPct, 10);
  });
});

describe('runBacktest with a custom predictor', () => {
  it('matches the default engine when the hook wraps it', () => {
    const bars = makeBars(200, { noise: 0.03, seed: 4 });
    const options = { horizon: 5 };
    const ind = computeIndicators(bars);
    const viaHook = runBacktest(bars, options, A_SHARE_COSTS, (i) => evaluateAt(bars, ind, i, options));
    const viaDefault = runBacktest(bars, options, A_SHARE_COSTS);
    expect({ ...viaHook, equity: undefined, ruleMetrics: undefined }).toEqual({
      ...viaDefault,
      equity: undefined,
      ruleMetrics: undefined,
    });
    expect(viaHook.equity).toEqual(viaDefault.equity);
  });

  it('runs the challenger end to end', () => {
    const { stock, bench } = makeBarsPair();
    const predictor = createMarketRelativePredictor(stock, bench, { horizon: 5 });
    const report = runBacktest(stock, { horizon: 5 }, A_SHARE_COSTS, predictor.predictAt);
    expect(report.samples).toBeGreaterThan(100);
    expect(report.horizon).toBe(5);
    expect(Number.isFinite(report.strategyReturnPct)).toBe(true);
  });
});

function makeBarsPair(count = 420): { stock: Bar[]; bench: Bar[] } {
  return makePair(count);
}

function makeBarsPairPlanted(gamma: number): { stock: Bar[]; bench: Bar[] } {
  return makePair(460, {
    seed: 21,
    excess: (t, closes, benchCloses) => {
      if (t < 6) return 0;
      const rel = closes[t - 1]! / closes[t - 6]! - 1 - (benchCloses[t - 1]! / benchCloses[t - 6]! - 1);
      return -gamma * rel;
    },
  });
}
