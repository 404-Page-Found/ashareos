import type { Bar } from '../../src/shared/types';

/** Deterministic pseudo-random generator (LCG) so fixtures never change between runs. */
export function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function isoDate(dayIndex: number): string {
  return new Date(Date.UTC(2024, 0, 1) + dayIndex * 86_400_000).toISOString().slice(0, 10);
}

export interface BarOptions {
  /** Daily drift as a fraction, e.g. 0.01 for +1% per bar. */
  drift?: number;
  /** Noise amplitude as a fraction. */
  noise?: number;
  seed?: number;
  start?: number;
}

export function makeBars(count: number, options: BarOptions = {}): Bar[] {
  const { drift = 0, noise = 0, seed = 1, start = 100 } = options;
  const random = lcg(seed);
  const bars: Bar[] = [];
  let prev = start;
  for (let i = 0; i < count; i++) {
    const close = prev * (1 + drift + (random() - 0.5) * 2 * noise);
    const open = prev;
    const high = Math.max(open, close) * (1 + random() * noise);
    const low = Math.min(open, close) * (1 - random() * noise);
    bars.push({ date: isoDate(i), open, high, low, close, volume: 1000 + Math.round(random() * 500 * (noise > 0 ? 1 : 0)) });
    prev = close;
  }
  return bars;
}

export function ohlc(rows: [high: number, low: number, close: number, volume?: number][]): Bar[] {
  return rows.map(([high, low, close, volume = 0], i) => ({ date: isoDate(i), open: close, high, low, close, volume }));
}
