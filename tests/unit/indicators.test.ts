import { describe, expect, it } from 'vitest';
import { adx, atr, boll, ema, kdj, macd, obv, rsi, sma, trueRange, volumeRatio } from '../../src/shared/indicators';
import { makeBars, ohlc } from './helpers';

describe('sma', () => {
  it('averages the trailing window and is NaN during warm-up', () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([NaN, NaN, 2, 3, 4]);
  });

  it('rejects invalid periods', () => {
    expect(() => sma([1], 0)).toThrow(RangeError);
    expect(() => sma([1], 1.5)).toThrow(RangeError);
  });
});

describe('ema', () => {
  it('seeds with the first value and smooths with alpha = 2/(n+1)', () => {
    expect(ema([1, 2, 3], 3)).toEqual([1, 1.5, 2.25]);
  });
});

describe('macd', () => {
  it('is zero on a constant series', () => {
    const { dif, dea, hist } = macd(new Array(40).fill(10));
    expect(dif.every((v) => v === 0)).toBe(true);
    expect(dea.every((v) => v === 0)).toBe(true);
    expect(hist.every((v) => v === 0)).toBe(true);
  });

  it('builds DIF from the two EMAs and doubles the histogram', () => {
    const close = makeBars(60, { drift: 0.002, noise: 0.02, seed: 7 }).map((b) => b.close);
    const { dif, dea, hist } = macd(close);
    const fast = ema(close, 12);
    const slow = ema(close, 26);
    const signal = ema(dif, 9);
    for (const i of [0, 25, 59]) {
      expect(dif[i]).toBeCloseTo(fast[i]! - slow[i]!, 12);
      expect(dea[i]).toBeCloseTo(signal[i]!, 12);
      expect(hist[i]).toBeCloseTo(2 * (dif[i]! - dea[i]!), 12);
    }
  });

  it('has positive DIF in a sustained uptrend', () => {
    const close = Array.from({ length: 60 }, (_, i) => 100 + i);
    expect(macd(close).dif.at(-1)!).toBeGreaterThan(0);
  });
});

describe('rsi', () => {
  it('matches hand-computed Wilder values', () => {
    // changes: +1, +1, -1, +1 with period 2
    const out = rsi([1, 2, 3, 2, 3], 2);
    expect(out.slice(0, 2)).toEqual([NaN, NaN]);
    expect(out[2]).toBe(100);
    expect(out[3]).toBeCloseTo(50, 10);
    expect(out[4]).toBeCloseTo(75, 10);
  });

  it('is 50 when the price never moves and 0 when it only falls', () => {
    expect(rsi([5, 5, 5, 5], 2).at(-1)).toBe(50);
    expect(rsi([5, 4, 3, 2], 2).at(-1)).toBe(0);
  });
});

describe('kdj', () => {
  it('starts K and D at 50 and smooths by one third', () => {
    const { k, d, j } = kdj([{ open: 5, high: 10, low: 0, close: 10, volume: 0 }]);
    expect(k[0]).toBeCloseTo(200 / 3, 10);
    expect(d[0]).toBeCloseTo(50 * (2 / 3) + 200 / 9, 10);
    expect(j[0]).toBeCloseTo(3 * k[0]! - 2 * d[0]!, 10);
  });

  it('uses RSV 50 when the window has no range', () => {
    const { k, d, j } = kdj(ohlc([[10, 10, 10], [10, 10, 10]]));
    expect(k).toEqual([50, 50]);
    expect(d).toEqual([50, 50]);
    expect(j).toEqual([50, 50]);
  });

  it('only looks back n bars for the high/low range', () => {
    // The 100 high has left the 2-bar window by the last bar: range is 8..12, close 12 => RSV 100.
    const bars = ohlc([[100, 90, 95], [10, 8, 9], [12, 9, 12]]);
    const two = kdj(bars, 2);
    const prevK = two.k[1]!;
    expect(two.k[2]).toBeCloseTo((2 * prevK + 100) / 3, 10);
  });
});

describe('boll', () => {
  it('uses population standard deviation', () => {
    // mean 5, population sd 2
    const { mid, upper, lower } = boll([2, 4, 4, 4, 5, 5, 7, 9], 8, 2);
    expect(mid[7]).toBe(5);
    expect(upper[7]).toBeCloseTo(9, 10);
    expect(lower[7]).toBeCloseTo(1, 10);
    expect(Number.isNaN(upper[6]!)).toBe(true);
  });
});

describe('atr', () => {
  const bars = ohlc([[10, 8, 9], [11, 9, 10], [12, 7, 8]]);

  it('computes true range against the previous close', () => {
    expect(trueRange(bars)).toEqual([2, 2, 5]);
  });

  it('seeds with the mean TR and then applies Wilder smoothing', () => {
    const out = atr(bars, 2);
    expect(Number.isNaN(out[0]!)).toBe(true);
    expect(out[1]).toBe(2);
    expect(out[2]).toBe(3.5);
  });

  it('includes gaps', () => {
    // Gap up: previous close 10, today 15..14 => TR = 15 - 10 = 5, not 1.
    expect(trueRange(ohlc([[10, 9, 10], [15, 14, 15]]))[1]).toBe(5);
  });
});

describe('volumeRatio', () => {
  it('divides by the mean of the previous sessions, excluding today', () => {
    const out = volumeRatio([10, 10, 10, 10, 10, 20, 5], 5);
    expect(out.slice(0, 5).every(Number.isNaN)).toBe(true);
    expect(out[5]).toBe(2);
    expect(out[6]).toBeCloseTo(5 / 12, 10);
  });

  it('is NaN when prior volume is zero', () => {
    expect(Number.isNaN(volumeRatio([0, 0, 5], 2)[2]!)).toBe(true);
  });
});

describe('obv', () => {
  it('adds volume on up days, subtracts on down days, ignores flat days', () => {
    const bars = ohlc([[10, 10, 10, 100], [11, 11, 11, 200], [11, 11, 11, 300], [9, 9, 9, 400]]);
    expect(obv(bars)).toEqual([0, 200, 200, -200]);
  });
});

describe('causality', () => {
  it('gives the same values on a prefix as on the full series', () => {
    const bars = makeBars(120, { drift: 0.001, noise: 0.03, seed: 42 });
    const prefix = bars.slice(0, 80);
    const close = bars.map((b) => b.close);
    const pairs: [number[], number[]][] = [
      [sma(close, 20), sma(close.slice(0, 80), 20)],
      [ema(close, 12), ema(close.slice(0, 80), 12)],
      [macd(close).hist, macd(close.slice(0, 80)).hist],
      [rsi(close), rsi(close.slice(0, 80))],
      [kdj(bars).j, kdj(prefix).j],
      [boll(close).upper, boll(close.slice(0, 80)).upper],
      [atr(bars), atr(prefix)],
      [volumeRatio(bars.map((b) => b.volume)), volumeRatio(prefix.map((b) => b.volume))],
      [obv(bars), obv(prefix)],
      [adx(bars).adx, adx(prefix).adx],
      [adx(bars).plusDi, adx(prefix).plusDi],
    ];
    for (const [full, part] of pairs) expect(full.slice(0, 80)).toEqual(part);
  });
});

describe('adx', () => {
  it('is zero on a flat series with no range at all', () => {
    const bars = makeBars(60, { drift: 0, noise: 0 });
    const { adx: values } = adx(bars);
    expect(values[27]).toBe(0);
    expect(values[59]).toBe(0);
  });

  it('is high with +DI above -DI in a steady uptrend, and the mirror in a downtrend', () => {
    const up = makeBars(60, { drift: 0.01, noise: 0 });
    const upAdx = adx(up);
    expect(upAdx.adx[59]!).toBeGreaterThan(90);
    expect(upAdx.plusDi[59]!).toBeGreaterThan(upAdx.minusDi[59]!);
    const down = makeBars(60, { drift: -0.01, noise: 0 });
    const downAdx = adx(down);
    expect(downAdx.adx[59]!).toBeGreaterThan(90);
    expect(downAdx.minusDi[59]!).toBeGreaterThan(downAdx.plusDi[59]!);
  });

  it('is NaN until the smoothing windows are seeded', () => {
    const { adx: values, plusDi } = adx(makeBars(60, { drift: 0.005, noise: 0.01 }));
    expect(Number.isNaN(values[26])).toBe(true);
    expect(Number.isNaN(values[27])).toBe(false);
    expect(Number.isNaN(plusDi[13])).toBe(true);
    expect(Number.isNaN(plusDi[14])).toBe(false);
  });

  it('rejects invalid periods', () => {
    expect(() => adx(makeBars(5), 0)).toThrow(RangeError);
  });
});
