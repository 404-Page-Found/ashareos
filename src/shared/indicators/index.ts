/**
 * Technical indicator formulas.
 *
 * All functions are pure and causal: the value at index i depends only on
 * inputs at indices <= i, so a series computed on a full history equals the
 * series computed on any prefix. Positions without enough history are NaN.
 * Conventions follow mainstream Chinese charting software (通达信/同花顺).
 */

export interface OHLCV {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function assertPeriod(period: number): void {
  if (!Number.isInteger(period) || period < 1) throw new RangeError(`invalid period: ${period}`);
}

/** Simple moving average. NaN until `period` values are available. */
export function sma(values: readonly number[], period: number): number[] {
  assertPeriod(period);
  const out = new Array<number>(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i]!;
    if (i >= period) sum -= values[i - period]!;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Exponential moving average, alpha = 2/(period+1), seeded with the first value. */
export function ema(values: readonly number[], period: number): number[] {
  assertPeriod(period);
  const out = new Array<number>(values.length).fill(NaN);
  const alpha = 2 / (period + 1);
  let prev = NaN;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    prev = Number.isNaN(prev) ? v : alpha * v + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

export interface MacdSeries {
  dif: number[];
  dea: number[];
  /** Histogram, 2 × (DIF − DEA) as drawn by Chinese charting software. */
  hist: number[];
}

export function macd(close: readonly number[], fast = 12, slow = 26, signal = 9): MacdSeries {
  const emaFast = ema(close, fast);
  const emaSlow = ema(close, slow);
  const dif = emaFast.map((v, i) => v - emaSlow[i]!);
  const dea = ema(dif, signal);
  const hist = dif.map((v, i) => 2 * (v - dea[i]!));
  return { dif, dea, hist };
}

/**
 * Relative strength index with Wilder smoothing.
 * The first average is the simple mean of the first `period` changes.
 */
export function rsi(close: readonly number[], period = 14): number[] {
  assertPeriod(period);
  const out = new Array<number>(close.length).fill(NaN);
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < close.length; i++) {
    const change = close[i]! - close[i - 1]!;
    const gain = Math.max(change, 0);
    const loss = Math.max(-change, 0);
    if (i <= period) {
      avgGain += gain / period;
      avgLoss += loss / period;
      if (i < period) continue;
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    if (avgGain === 0 && avgLoss === 0) out[i] = 50;
    else if (avgLoss === 0) out[i] = 100;
    else out[i] = 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export interface KdjSeries {
  k: number[];
  d: number[];
  j: number[];
}

/**
 * KDJ(n, m1, m2): RSV over an n-bar window (shorter at the start of the
 * series), K and D smoothed with weight 1/m and initialised at 50, J = 3K − 2D.
 */
export function kdj(bars: readonly OHLCV[], n = 9, m1 = 3, m2 = 3): KdjSeries {
  assertPeriod(n);
  assertPeriod(m1);
  assertPeriod(m2);
  const k: number[] = [];
  const d: number[] = [];
  const j: number[] = [];
  let prevK = 50;
  let prevD = 50;
  for (let i = 0; i < bars.length; i++) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let p = Math.max(0, i - n + 1); p <= i; p++) {
      hh = Math.max(hh, bars[p]!.high);
      ll = Math.min(ll, bars[p]!.low);
    }
    const rsv = hh === ll ? 50 : ((bars[i]!.close - ll) / (hh - ll)) * 100;
    prevK = ((m1 - 1) * prevK + rsv) / m1;
    prevD = ((m2 - 1) * prevD + prevK) / m2;
    k.push(prevK);
    d.push(prevD);
    j.push(3 * prevK - 2 * prevD);
  }
  return { k, d, j };
}

export interface BollSeries {
  mid: number[];
  upper: number[];
  lower: number[];
}

/** Bollinger Bands: SMA ± mult × population standard deviation. */
export function boll(close: readonly number[], period = 20, mult = 2): BollSeries {
  const mid = sma(close, period);
  const upper = new Array<number>(close.length).fill(NaN);
  const lower = new Array<number>(close.length).fill(NaN);
  for (let i = period - 1; i < close.length; i++) {
    const mean = mid[i]!;
    let sq = 0;
    for (let p = i - period + 1; p <= i; p++) sq += (close[p]! - mean) ** 2;
    const sd = Math.sqrt(sq / period);
    upper[i] = mean + mult * sd;
    lower[i] = mean - mult * sd;
  }
  return { mid, upper, lower };
}

/** True range; the first bar has no previous close and uses high − low. */
export function trueRange(bars: readonly OHLCV[]): number[] {
  return bars.map((bar, i) => {
    if (i === 0) return bar.high - bar.low;
    const pc = bars[i - 1]!.close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - pc), Math.abs(bar.low - pc));
  });
}

/** Average true range with Wilder smoothing, seeded by the mean of the first `period` TRs. */
export function atr(bars: readonly OHLCV[], period = 14): number[] {
  assertPeriod(period);
  const tr = trueRange(bars);
  const out = new Array<number>(bars.length).fill(NaN);
  let prev = 0;
  for (let i = 0; i < tr.length; i++) {
    if (i < period) {
      prev += tr[i]! / period;
      if (i === period - 1) out[i] = prev;
    } else {
      prev = (prev * (period - 1) + tr[i]!) / period;
      out[i] = prev;
    }
  }
  return out;
}

/**
 * Daily volume ratio (量比的日线近似): today's volume divided by the mean
 * volume of the previous `period` sessions. The intraday definition uses
 * per-minute averages; on daily bars this is the standard approximation.
 */
export function volumeRatio(volume: readonly number[], period = 5): number[] {
  assertPeriod(period);
  const out = new Array<number>(volume.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < volume.length; i++) {
    if (i >= period) {
      const mean = sum / period;
      if (mean > 0) out[i] = volume[i]! / mean;
      sum -= volume[i - period]!;
    }
    sum += volume[i]!;
  }
  return out;
}

/** On-balance volume, starting at 0. */
export function obv(bars: readonly OHLCV[]): number[] {
  const out: number[] = [];
  let total = 0;
  for (let i = 0; i < bars.length; i++) {
    if (i > 0) {
      const diff = bars[i]!.close - bars[i - 1]!.close;
      if (diff > 0) total += bars[i]!.volume;
      else if (diff < 0) total -= bars[i]!.volume;
    }
    out.push(total);
  }
  return out;
}

export interface AdxSeries {
  adx: number[];
  plusDi: number[];
  minusDi: number[];
}

/**
 * Average Directional Index (Wilder). ADX measures trend strength without
 * direction; +DI/−DI carry the direction. Smoothed values are seeded by the
 * sums of the first `period` terms, then Wilder-smoothed; ADX is the Wilder
 * average of DX seeded by the mean of the first `period` DX values.
 */
export function adx(bars: readonly OHLCV[], period = 14): AdxSeries {
  assertPeriod(period);
  const n = bars.length;
  const adxOut = new Array<number>(n).fill(NaN);
  const plusOut = new Array<number>(n).fill(NaN);
  const minusOut = new Array<number>(n).fill(NaN);
  const tr = trueRange(bars);
  const plusDm = new Array<number>(n).fill(0);
  const minusDm = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = bars[i]!.high - bars[i - 1]!.high;
    const down = bars[i - 1]!.low - bars[i]!.low;
    if (up > down && up > 0) plusDm[i] = up;
    if (down > up && down > 0) minusDm[i] = down;
  }
  const dx = new Array<number>(n).fill(NaN);
  let smoothTr = 0;
  let smoothPlus = 0;
  let smoothMinus = 0;
  for (let i = 1; i < n; i++) {
    if (i <= period) {
      smoothTr += tr[i]!;
      smoothPlus += plusDm[i]!;
      smoothMinus += minusDm[i]!;
      if (i < period) continue;
    } else {
      smoothTr = smoothTr - smoothTr / period + tr[i]!;
      smoothPlus = smoothPlus - smoothPlus / period + plusDm[i]!;
      smoothMinus = smoothMinus - smoothMinus / period + minusDm[i]!;
    }
    const plusDi = smoothTr > 0 ? (100 * smoothPlus) / smoothTr : 0;
    const minusDi = smoothTr > 0 ? (100 * smoothMinus) / smoothTr : 0;
    plusOut[i] = plusDi;
    minusOut[i] = minusDi;
    const diSum = plusDi + minusDi;
    dx[i] = diSum > 0 ? (100 * Math.abs(plusDi - minusDi)) / diSum : 0;
    if (i === period * 2 - 1) {
      let mean = 0;
      for (let k = period; k <= i; k++) mean += dx[k]! / period;
      adxOut[i] = mean;
    } else if (i >= period * 2) {
      adxOut[i] = (adxOut[i - 1]! * (period - 1) + dx[i]!) / period;
    }
  }
  return { adx: adxOut, plusDi: plusOut, minusDi: minusOut };
}
