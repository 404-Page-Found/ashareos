import { describe, expect, it } from 'vitest';
import { analyse } from '../../src/shared/analysis';
import { predict } from '../../src/shared/rules/engine';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { Bar, Quote } from '../../src/shared/types';
import { makeBars } from './helpers';

// 80 completed sessions ending 2026-11-26, plus the partial bar a source reports during 2026-11-27.
const history: Bar[] = makeBars(80, { drift: 0.002, noise: 0.02, seed: 31 }).map((bar, i, all) => {
  const date = new Date(Date.UTC(2026, 10, 26) - (all.length - 1 - i) * 86_400_000).toISOString().slice(0, 10);
  return { ...bar, date };
});
const lastClose = history.at(-1)!.close;
const partial: Bar = { date: '2026-11-27', open: lastClose, high: lastClose * 1.01, low: lastClose * 0.99, close: lastClose * 1.005, volume: 400 };
const quote: Quote = {
  symbol: 'SH600000', name: '测试', price: lastClose * 1.02, prevClose: lastClose, open: lastClose, high: lastClose * 1.03, low: lastClose * 0.99,
  volume: 875, amount: 0, change: 0, changePct: 2, time: '2026-11-27T14:45:00+08:00', source: 'eastmoney', stale: false,
};
const duringPreClose = new Date('2026-11-27T14:46:00+08:00');
const base = { symbol: 'SH600000', name: '测试', bars: [...history, partial], quote, now: duringPreClose };

describe('analyse', () => {
  it('standard mode ignores the in-progress session and uses the configured horizon', () => {
    const result = analyse({ ...base, settings: { ...DEFAULT_SETTINGS, horizon: 10 } });
    expect(result.bars).toEqual(history);
    expect(result.horizon).toBe(10);
    expect(result.preClose).toMatchObject({ enabled: false, merge: null, inTradingHours: true });
    expect(result.prediction).toEqual(predict(history, { horizon: 10, targetKind: 'close', priceLimit: 0.1 }));
  });

  it('standard mode keeps today’s bar once the session has closed', () => {
    const result = analyse({ ...base, now: new Date('2026-11-27T15:05:00+08:00'), settings: DEFAULT_SETTINGS });
    expect(result.bars.at(-1)).toEqual(partial);
  });

  it('pre-close mode uses the latest price as today’s close and predicts the next session', () => {
    const settings = { ...DEFAULT_SETTINGS, horizon: 10, preClose: { ...DEFAULT_SETTINGS.preClose, enabled: true } };
    const result = analyse({ ...base, settings });
    expect(result.horizon).toBe(1);
    expect(result.targetKind).toBe('close');
    expect(result.preClose.merge?.provisional).toBe(true);
    const live = result.bars.at(-1)!;
    expect(live.date).toBe('2026-11-27');
    expect(live.close).toBe(quote.price);
    // 14:45 is 225 of 240 trading minutes.
    expect(live.volume).toBeCloseTo(875 * (240 / 225), 9);
    expect(result.prediction).toMatchObject({ asOf: '2026-11-27', basePrice: quote.price, horizon: 1 });
  });

  it('the pre-close target definition is configurable', () => {
    const settings = { ...DEFAULT_SETTINGS, preClose: { ...DEFAULT_SETTINGS.preClose, enabled: true, target: 'nextRange' as const } };
    const range = analyse({ ...base, settings });
    const close = analyse({ ...base, settings: { ...settings, preClose: { ...settings.preClose, target: 'nextClose' } } });
    expect(range.targetKind).toBe('range');
    expect(range.prediction!.target.high - range.prediction!.target.low).toBeGreaterThan(close.prediction!.target.high - close.prediction!.target.low);
  });

  it('realtime mode without a quote falls back to completed sessions and reports trading hours', () => {
    const settings = { ...DEFAULT_SETTINGS, preClose: { ...DEFAULT_SETTINGS.preClose, enabled: true } };
    const result = analyse({ ...base, quote: undefined, now: new Date('2026-11-27T12:00:00+08:00'), settings });
    expect(result.bars).toEqual(history);
    expect(result.preClose).toMatchObject({ enabled: true, inTradingHours: false });
    expect(result.preClose.merge?.provisional).toBe(false);
  });

  it('pre-close mode does not apply outside the A-share markets', () => {
    const settings = { ...DEFAULT_SETTINGS, horizon: 10, preClose: { ...DEFAULT_SETTINGS.preClose, enabled: true } };
    const result = analyse({ ...base, symbol: 'HK00700', settings });
    expect(result.preClose).toMatchObject({ supported: false, enabled: false, merge: null });
    expect(result.horizon).toBe(10);
    // 14:46 in Hong Kong: the session is open, so the partial bar is left out and no price limit applies.
    expect(result.prediction).toEqual(predict(history, { horizon: 10, targetKind: 'close', priceLimit: null }));
  });

  it('returns no prediction when history is too short', () => {
    const result = analyse({ ...base, bars: history.slice(-30), settings: DEFAULT_SETTINGS });
    expect(result.prediction).toBeNull();
    expect(result.indicators).not.toBeNull();
    expect(analyse({ ...base, bars: [], quote: undefined, settings: DEFAULT_SETTINGS }).indicators).toBeNull();
  });
});
