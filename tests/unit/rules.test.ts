import { describe, expect, it } from 'vitest';
import {
  CHOP_DIRECTION_THRESHOLD,
  DIRECTION_THRESHOLD,
  MIN_BARS,
  RULE_WEIGHTS,
  RULE_WEIGHTS_CHOP,
  RULE_WEIGHTS_TREND,
  computeIndicators,
  evaluateAt,
  predict,
  regimeAt,
} from '../../src/shared/rules/engine';
import type { IndicatorSet, Prediction, RuleId } from '../../src/shared/rules/engine';
import type { Bar } from '../../src/shared/types';
import { makeBars } from './helpers';

const rule = (p: Prediction, id: RuleId) => p.rules.find((r) => r.id === id)!;
const must = (p: Prediction | null): Prediction => {
  if (!p) throw new Error('expected a prediction');
  return p;
};

describe('predict', () => {
  it('returns null without enough history', () => {
    expect(predict(makeBars(MIN_BARS - 1), { horizon: 5 })).toBeNull();
    expect(predict(makeBars(MIN_BARS), { horizon: 5 })).not.toBeNull();
  });

  it('rejects an invalid horizon', () => {
    expect(() => predict(makeBars(80), { horizon: 0 })).toThrow(RangeError);
  });

  it('is deterministic', () => {
    const bars = makeBars(200, { noise: 0.03, seed: 3 });
    expect(predict(bars, { horizon: 5 })).toEqual(predict(bars, { horizon: 5 }));
  });

  it('calls a steady uptrend up and explains it with aligned moving averages', () => {
    const p = must(predict(makeBars(120, { drift: 0.004, noise: 0.004, seed: 5 }), { horizon: 5 }));
    expect(p.direction).toBe('up');
    expect(p.score).toBeGreaterThanOrEqual(DIRECTION_THRESHOLD);
    expect(rule(p, 'trend').reason).toBe('trend.bullAligned');
    expect(rule(p, 'longTrend').reason).toBe('longTrend.bull');
    expect(p.target.mid).toBeGreaterThan(p.basePrice);
  });

  it('calls a steady downtrend down', () => {
    const p = must(predict(makeBars(120, { drift: -0.004, noise: 0.004, seed: 5 }), { horizon: 5 }));
    expect(p.direction).toBe('down');
    expect(rule(p, 'trend').reason).toBe('trend.bearAligned');
    expect(p.target.mid).toBeLessThan(p.basePrice);
  });

  it('is neutral with a zero score on a completely flat series', () => {
    const p = must(predict(makeBars(80), { horizon: 5 }));
    expect(p.direction).toBe('neutral');
    expect(p.score).toBe(0);
    expect(p.confidence).toEqual({ level: 'low', value: 0 });
  });

  it('keeps score, rule scores and confidence within bounds and reports every rule', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const p = must(predict(makeBars(150, { noise: 0.05, seed }), { horizon: 3 }));
      expect(Math.abs(p.score)).toBeLessThanOrEqual(100);
      expect(p.confidence.value).toBeGreaterThanOrEqual(0);
      expect(p.confidence.value).toBeLessThanOrEqual(100);
      expect(p.rules.map((r) => r.id)).toEqual(Object.keys(RULE_WEIGHTS));
      for (const r of p.rules) {
        expect(Math.abs(r.score)).toBeLessThanOrEqual(1);
        // moneyFlow needs provider-supplied flow data, which synthetic bars lack.
        if (r.id === 'moneyFlow') continue;
        expect(r.reason).not.toBe('insufficient');
      }
      expect(p.target.low).toBeLessThanOrEqual(p.target.mid);
      expect(p.target.mid).toBeLessThanOrEqual(p.target.high);
    }
  });

  it('score is the weighted average of rule scores, excluding rules without data', () => {
    const p = must(predict(makeBars(150, { noise: 0.05, seed: 9 }), { horizon: 5 }));
    // moneyFlow has no flow data on synthetic bars and must not dilute the score.
    expect(rule(p, 'moneyFlow').reason).toBe('insufficient');
    const participating = p.rules.filter((r) => r.reason !== 'insufficient');
    const total = participating.reduce((sum, r) => sum + r.weight, 0);
    const weighted = participating.reduce((sum, r) => sum + r.weight * r.score, 0);
    expect(p.score).toBeCloseTo((weighted / total) * 100, 10);
  });

});

describe('individual rules', () => {
  const base = makeBars(100, { noise: 0.01, seed: 11 });
  const withLast = (patch: (last: Bar, prev: Bar) => Bar): Bar[] => {
    const bars = base.slice();
    bars[bars.length - 1] = patch(bars.at(-1)!, bars.at(-2)!);
    return bars;
  };

  it('volume surge on an up day is bullish, on a down day bearish', () => {
    const up = must(predict(withLast((b, prev) => ({ ...b, close: prev.close * 1.02, high: prev.close * 1.03, volume: 10_000 })), { horizon: 1 }));
    expect(rule(up, 'volume')).toMatchObject({ score: 1, reason: 'volume.surgeUp' });
    const down = must(predict(withLast((b, prev) => ({ ...b, close: prev.close * 0.98, low: prev.close * 0.97, volume: 10_000 })), { horizon: 1 }));
    expect(rule(down, 'volume')).toMatchObject({ score: -1, reason: 'volume.surgeDown' });
  });

  it('a close below the lower Bollinger band is treated as oversold', () => {
    const p = must(predict(withLast((b, prev) => ({ ...b, close: prev.close * 0.8, low: prev.close * 0.8 })), { horizon: 1 }));
    expect(rule(p, 'boll').reason).toBe('boll.belowLower');
    expect(rule(p, 'boll').score).toBeGreaterThan(0);
  });

  it('RSI extremes are contrarian', () => {
    const rising = must(predict(makeBars(100, { drift: 0.01 }), { horizon: 1 }));
    expect(rule(rising, 'rsi')).toMatchObject({ score: -1, reason: 'rsi.deepOverbought' });
    const falling = must(predict(makeBars(100, { drift: -0.01 }), { horizon: 1 }));
    expect(rule(falling, 'rsi')).toMatchObject({ score: 1, reason: 'rsi.deepOversold' });
  });

  it('ATR never contributes to the score', () => {
    expect(RULE_WEIGHTS.atr).toBe(0);
    const p = must(predict(makeBars(100, { noise: 0.08, seed: 2 }), { horizon: 1 }));
    expect(rule(p, 'atr').score).toBe(0);
    expect(rule(p, 'atr').reason).toBe('atr.high');
  });
});

describe('target range', () => {
  const bars = makeBars(150, { drift: 0.002, noise: 0.02, seed: 21 });

  it('widens with the square root of the horizon', () => {
    const one = must(predict(bars, { horizon: 1 }));
    const four = must(predict(bars, { horizon: 4 }));
    expect(four.target.high - four.target.low).toBeCloseTo(2 * (one.target.high - one.target.low), 8);
  });

  it('the high-low target is wider than the close target', () => {
    const close = must(predict(bars, { horizon: 1, targetKind: 'close' }));
    const range = must(predict(bars, { horizon: 1, targetKind: 'range' }));
    expect(range.target.mid).toBe(close.target.mid);
    expect(range.target.high - range.target.low).toBeGreaterThan(close.target.high - close.target.low);
  });

  it('clamps a one-day target to the daily price limit only', () => {
    const wild = makeBars(150, { noise: 0.09, seed: 4 });
    const limited = must(predict(wild, { horizon: 1, targetKind: 'range', priceLimit: 0.05 }));
    expect(limited.target.high).toBeLessThanOrEqual(limited.basePrice * 1.05 + 1e-9);
    expect(limited.target.low).toBeGreaterThanOrEqual(limited.basePrice * 0.95 - 1e-9);
    const free = must(predict(wild, { horizon: 1, targetKind: 'range' }));
    expect(free.target.high).toBeGreaterThan(free.basePrice * 1.05);
    const multiDay = must(predict(wild, { horizon: 5, targetKind: 'range', priceLimit: 0.05 }));
    expect(multiDay.target.high).toBeGreaterThan(multiDay.basePrice * 1.05);
  });
});

describe('evaluateAt', () => {
  it('uses no data after the evaluated bar', () => {
    const bars = makeBars(160, { noise: 0.04, seed: 13 });
    const ind = computeIndicators(bars);
    for (const i of [MIN_BARS - 1, 90, 130, 159]) {
      expect(evaluateAt(bars, ind, i, { horizon: 5 })).toEqual(predict(bars.slice(0, i + 1), { horizon: 5 }));
    }
  });
});

describe('regime gate', () => {
  it('applies trend weights and the standard threshold in a trending market', () => {
    const p = must(predict(makeBars(120, { drift: 0.004, noise: 0.004, seed: 5 }), { horizon: 5 }));
    expect(p.regime).toBe('trend');
    expect(p.directionThreshold).toBe(DIRECTION_THRESHOLD);
    expect(rule(p, 'trend').weight).toBe(RULE_WEIGHTS_TREND.trend);
    expect(rule(p, 'rsi').weight).toBe(RULE_WEIGHTS_TREND.rsi);
  });

  it('applies reversal weights and the higher threshold in a choppy market', () => {
    // Alternating closes around 100 with constant high/low: no directional
    // movement, so ADX stays at zero and the market is choppy.
    const bars: Bar[] = Array.from({ length: 120 }, (_, i) => ({
      date: new Date(Date.UTC(2024, 0, 1) + i * 86_400_000).toISOString().slice(0, 10),
      open: 100,
      high: 100.3,
      low: 99.7,
      close: 100 + (i % 2 === 0 ? 0.2 : -0.2),
      volume: 1000,
    }));
    const p = must(predict(bars, { horizon: 5 }));
    expect(p.regime).toBe('chop');
    expect(p.directionThreshold).toBe(CHOP_DIRECTION_THRESHOLD);
    expect(rule(p, 'rsi').weight).toBe(RULE_WEIGHTS_CHOP.rsi);
    expect(rule(p, 'macd').weight).toBe(RULE_WEIGHTS_CHOP.macd);
    // Reversal rules outrank momentum rules in the chop set.
    expect(RULE_WEIGHTS_CHOP.rsi).toBeGreaterThan(RULE_WEIGHTS_CHOP.macd);
    expect(RULE_WEIGHTS_TREND.macd).toBeGreaterThan(RULE_WEIGHTS_TREND.rsi);
  });

  it('keeps the regime in the dead zone between the ADX enter and exit levels', () => {
    const withAdx = (values: number[]): IndicatorSet =>
      ({ adx: { adx: values, plusDi: [], minusDi: [] } }) as unknown as IndicatorSet;
    // Entered the trend regime at 26, still in it while ADX holds 22 and 21.
    expect(regimeAt(withAdx([NaN, 26, 22, 21]), 3)).toBe('trend');
    // Leaving it only below the exit level.
    expect(regimeAt(withAdx([NaN, 26, 22, 19]), 3)).toBe('chop');
    // Never entered: the dead zone after a low reading stays choppy.
    expect(regimeAt(withAdx([NaN, 18, 22]), 2)).toBe('chop');
    // Before ADX is defined the conservative regime applies.
    expect(regimeAt(withAdx([NaN, NaN]), 1)).toBe('chop');
  });
});

describe('money flow and turnover', () => {
  const flowBars = (inflows: number[]): Bar[] =>
    makeBars(120, { drift: 0.002, noise: 0.01, seed: 11 }).map((bar, i) =>
      i >= 115 ? { ...bar, amount: 1e9, mainNetInflow: inflows[i - 115]! } : bar,
    );

  it('scores strong main-force inflow bullish and strong outflow bearish', () => {
    const pIn = must(predict(flowBars([3e7, 3e7, 3e7, 3e7, 3e7]), { horizon: 5 }));
    // 15e7 / 5e9 = 3% → inflow branch
    expect(rule(pIn, 'moneyFlow')).toMatchObject({ score: 0.5, reason: 'moneyFlow.inflow' });
    const strong = must(predict(flowBars([1e8, 1e8, 1e8, 1e8, 1e8]), { horizon: 5 }));
    expect(rule(strong, 'moneyFlow')).toMatchObject({ score: 1, reason: 'moneyFlow.strongInflow' });
    const out = must(predict(flowBars([-1e8, -1e8, -1e8, -1e8, -1e8]), { horizon: 5 }));
    expect(rule(out, 'moneyFlow')).toMatchObject({ score: -1, reason: 'moneyFlow.strongOutflow' });
  });

  it('is insufficient without provider flow data or with a partial window', () => {
    const p = must(predict(makeBars(120, { noise: 0.02, seed: 2 }), { horizon: 5 }));
    expect(rule(p, 'moneyFlow').reason).toBe('insufficient');
    const partial = must(predict(flowBars([0, 0, 3e7, 3e7, 3e7]).map((b, i) => (i === 117 || i === 118 ? { ...b, mainNetInflow: undefined } : b)), { horizon: 5 }));
    expect(rule(partial, 'moneyFlow').reason).toBe('insufficient');
  });

  it('prefers the turnover ratio over the raw volume ratio when turnover exists', () => {
    const base = makeBars(120, { noise: 0.01, seed: 4 });
    const bars = base.map((bar, i) => ({ ...bar, turnover: i === 119 ? 9 : 3 }));
    const p = must(predict(bars, { horizon: 5 }));
    // Turnover triples on an up move: the turnover branch fires, not the volume one.
    if (bars[119]!.close > bars[118]!.close) {
      expect(rule(p, 'volume').reason).toBe('volume.turnoverSurgeUp');
    } else {
      expect(rule(p, 'volume').reason).toBe('volume.turnoverSurgeDown');
    }
    expect(rule(p, 'volume').params.ratio).toBeCloseTo(3, 5);
  });

  it('falls back to the volume ratio when the five-session turnover window is incomplete', () => {
    const base = makeBars(120, { noise: 0.01, seed: 4 });
    // The bar three sessions back lacks turnover, so the turnover window is incomplete.
    const bars = base.map((bar, i) => (i === 116 ? bar : { ...bar, turnover: i === 119 ? 9 : 3 }));
    const p = must(predict(bars, { horizon: 5 }));
    expect(rule(p, 'volume').reason).toMatch(/^volume\.(surgeUp|surgeDown|shrinkUp|shrinkDown|normal)$/);
    expect(rule(p, 'volume').reason.startsWith('volume.turnover')).toBe(false);
  });
});
