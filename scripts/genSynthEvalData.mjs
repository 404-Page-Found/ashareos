#!/usr/bin/env node
/**
 * Generate the synthetic eval fixtures in eval/synthetic/data (the synthetic symbols below).
 *
 * These files are NOT market data. They are deterministic, seeded random
 * walks with regime switches, generated locally so the accuracy harness has
 * enough series to exercise boards, costs and price limits in CI without
 * redistributing provider quotes. See docs/ACCURACY.md.
 *
 *   node scripts/genSynthEvalData.mjs        # regenerate eval/data/SYNTH*.csv
 *
 * The trading calendar and row count follow eval/data/SH000001.csv so every
 * fixture shares the real frozen window (2024-11-15 to 2026-12-08).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Symbols are validly-formatted but unused code ranges; data is synthetic. */
export const SYNTH_SYMBOLS = [
  // Shanghai main board (10% limit)
  'SH609001', 'SH609002', 'SH609003',
  // Shenzhen main board (10% limit)
  'SZ009001', 'SZ009002', 'SZ009003',
  // Shenzhen unused 309 prefix (10% limit under the engine's rules)
  'SZ309001', 'SZ309002', 'SZ309003',
  // STAR-style (20% limit)
  'SH688901', 'SH688902', 'SH688903',
];

/** mulberry32 PRNG seeded from the symbol name: same input, same file. */
function rng(seedText) {
  let a = 2166136261;
  for (const ch of seedText) a = Math.imul(a ^ (ch.codePointAt(0) ?? 0), 16777619);
  // 32-bit wraparound (as int32); Math.trunc would change the PRNG stream.
  const int32 = (x) => {
    const m = x % 4294967296;
    return m >= 2147483648 ? m - 4294967296 : m;
  };
  return () => {
    a = int32(a);
    a = int32(a + 0x6d2b79f5);
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Approximate standard normal (mean 0, sd 1) via the central limit theorem. */
const gauss = (rand) => (rand() + rand() + rand() + rand() - 2) * Math.sqrt(3);

/** Regimes: drift and volatility per day; switches keep series trending or choppy for weeks at a time. */
const REGIMES = [
  { drift: 0.0022, vol: 1.0 }, // bull
  { drift: -0.0024, vol: 1.1 }, // bear
  { drift: 0.0, vol: 0.55 }, // chop
];

function generate(symbol, dates) {
  const rand = rng(`ashareos-synth-v1:${symbol}`);
  const wide = symbol.startsWith('SH6889'); // 20% limit under the engine's priceLimit rules
  const baseVol = wide ? 0.024 : 0.016;
  const limit = wide ? 0.2 : 0.1;
  const hasFlow = rand() < 0.7;
  let price = 15 + rand() * 85;
  let regime = Math.floor(rand() * 3);
  let prevClose = price;
  const rows = [];
  for (const date of dates) {
    if (rand() < 0.02) regime = Math.floor(rand() * 3);
    const { drift, vol } = REGIMES[regime];
    let ret = drift + gauss(rand) * baseVol * vol;
    // Occasional limit-up / limit-down day, opening at the limit so the
    // backtest's limit-blocked fill logic is exercised too.
    const limitDay = rand() < 0.008;
    if (limitDay) ret = rand() < 0.5 ? limit : -limit;
    ret = Math.max(-limit, Math.min(limit, ret));
    const close = Math.max(1, prevClose * (1 + ret));
    const open = limitDay ? prevClose * (1 + ret) : prevClose * (1 + gauss(rand) * baseVol * 0.3);
    const high = Math.max(open, close) * (1 + Math.abs(gauss(rand)) * baseVol * 0.35);
    const low = Math.min(open, close) * (1 - Math.abs(gauss(rand)) * baseVol * 0.35);
    const volume = Math.round(20000 + Math.exp(gauss(rand) * 0.7 + 10) * (1 + Math.abs(ret) * 30));
    const amount = Math.round(volume * close * 100) / 100;
    const turnover = Math.round((0.3 + Math.abs(gauss(rand)) * 1.2 * (1 + Math.abs(ret) * 20)) * 100) / 100;
    // Money flow only for the last ~120 rows of some symbols, like the real files.
    let mainNetInflow = '';
    if (hasFlow && rows.length >= dates.length - 120) {
      mainNetInflow = (Math.round(ret * volume * close * 0.4 + gauss(rand) * volume * close * 0.05)).toFixed(1);
    }
    rows.push(
      `${date},${open.toFixed(2)},${high.toFixed(2)},${low.toFixed(2)},${close.toFixed(2)},${volume},${amount.toFixed(2)},${turnover.toFixed(2)},${mainNetInflow}`,
    );
    prevClose = close;
  }
  return rows;
}

export function writeSyntheticFixtures() {
  const dates = readFileSync(join(root, 'eval', 'data', 'SH000001.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(',')[0]);
  const header = 'date,open,high,low,close,volume,amount,turnover,mainNetInflow';
  const dir = join(root, 'eval', 'synthetic', 'data');
  mkdirSync(dir, { recursive: true });
  for (const symbol of SYNTH_SYMBOLS) {
    const rows = generate(symbol, dates);
    writeFileSync(join(dir, `${symbol}.csv`), `${header}\n${rows.join('\n')}\n`);
    console.log(`${symbol}: ${rows.length} synthetic bars`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeSyntheticFixtures();
}
