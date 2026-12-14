#!/usr/bin/env node
/**
 * Shared accuracy-harness machinery: CSV loading, walk-forward scoring,
 * fold statistics and report tables. Used by scripts/eval.mjs (the real
 * frozen set + optional local data) and scripts/evalSynthetic.mjs (the
 * synthetic fixtures). See docs/ACCURACY.md.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const HORIZON = 5;
/** Share of the shared scored-day calendar in the tuning fold. */
export const TUNE_SHARE = 0.7;
/** Index whose scored days define the shared split calendar. */
export const CALENDAR_SYMBOL = 'SH000001';
const RULE_IDS = ['trend', 'longTrend', 'macd', 'rsi', 'kdj', 'boll', 'volume', 'obv', 'moneyFlow', 'atr'];

const entry = `
import { A_SHARE_COSTS, NO_COSTS, feesModelled, runBacktest } from './src/shared/backtest';
import { priceLimit } from './src/shared/symbols';
import { computeIndicators, evaluateAt, MIN_BARS } from './src/shared/rules/engine';
import { spearman } from './src/shared/ruleMetrics';
export { A_SHARE_COSTS, NO_COSTS, feesModelled, runBacktest, priceLimit, computeIndicators, evaluateAt, MIN_BARS, spearman };
`;

export async function loadEngine() {
  const out = await build({
    stdin: { contents: entry, resolveDir: root, sourcefile: 'eval-entry.ts', loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'error',
  });
  const dir = mkdtempSync(join(tmpdir(), 'ashareos-eval-'));
  try {
    const file = join(dir, 'engine.mjs');
    writeFileSync(file, out.outputFiles[0].text);
    return await import(pathToFileURL(file).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function loadCsv(symbol, dir) {
  const [head, ...lines] = readFileSync(join(dir, `${symbol}.csv`), 'utf8').trim().split(/\r?\n/);
  const cols = head.split(',');
  return lines.map((line) => {
    const cells = line.split(',');
    const row = Object.fromEntries(cols.map((c, i) => [c, cells[i]]));
    // Fold splits compare date strings lexicographically; only ISO dates sort correctly.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date)) throw new Error(`${symbol}: non-ISO date "${row.date}"`);
    const bar = {
      date: row.date,
      open: Number(row.open),
      high: Number(row.high),
      low: Number(row.low),
      close: Number(row.close),
      volume: Number(row.volume),
      amount: Number(row.amount),
    };
    if (row.turnover !== '' && row.turnover !== undefined) bar.turnover = Number(row.turnover);
    if (row.mainNetInflow !== '' && row.mainNetInflow !== undefined) bar.mainNetInflow = Number(row.mainNetInflow);
    return bar;
  });
}

export const r2 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
export const r3 = (x) => (x === null || x === undefined ? null : Math.round(x * 1000) / 1000);

/**
 * Per-sample scores, mirroring the scoring loop in runBacktest: at every bar
 * with enough history, the engine is evaluated on data up to that bar and the
 * call is compared with the close HORIZON bars later.
 */
export function scoreSamples(engine, bars, options) {
  const { computeIndicators, evaluateAt, MIN_BARS } = engine;
  const ind = computeIndicators(bars);
  const samples = [];
  for (let i = MIN_BARS - 1; i + HORIZON < bars.length; i++) {
    const prediction = evaluateAt(bars, ind, i, options);
    if (!prediction) continue;
    const future = bars[i + HORIZON];
    const actualReturn = future.close / bars[i].close - 1;
    samples.push({
      date: bars[i].date,
      outcomeDate: future.date,
      direction: prediction.direction,
      rules: Object.fromEntries(prediction.rules.map((rule) => [rule.id, rule.score])),
      actualReturn,
      covered: future.close >= prediction.target.low && future.close <= prediction.target.high,
      errorPct: Math.abs(prediction.target.mid - future.close) / future.close,
    });
  }
  return samples;
}

/**
 * Per-signal fold diagnostics for one symbol: pooled hit rate, and the mean
 * forward return of up-calls minus the mean forward return of all scored
 * days (a timing-excess proxy, not a compounded or after-cost return).
 */
export function foldStats(engine, samples) {
  const { spearman } = engine;
  const signals = samples.filter((s) => s.direction !== 'neutral');
  const hits = signals.filter((s) => (s.direction === 'up' ? 1 : -1) * s.actualReturn > 0).length;
  const ups = samples.filter((s) => s.direction === 'up');
  const mean = (xs) => (xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const upFwdPts = mean(ups.map((s) => s.actualReturn * 100));
  const allFwdPts = mean(samples.map((s) => s.actualReturn * 100));
  const ic = {};
  for (const id of RULE_IDS) {
    ic[id] = r3(spearman(samples.map((s) => s.rules[id]), samples.map((s) => s.actualReturn)));
  }
  return {
    samples: samples.length,
    signals: signals.length,
    hitRatePct: r2(signals.length > 0 ? (hits / signals.length) * 100 : null),
    upFwdPts: r2(upFwdPts),
    allFwdPts: r2(allFwdPts),
    excessProxyPts: r2(upFwdPts === null || allFwdPts === null ? null : upFwdPts - allFwdPts),
    avgErrorPct: r2(mean(samples.map((s) => s.errorPct * 100))),
    rangeCoveragePct: r2(mean(samples.map((s) => (s.covered ? 100 : 0)))),
    ic,
  };
}

export function foldAggregate(perSymbol) {
  let signals = 0;
  let hits = 0;
  const excesses = [];
  for (const stats of Object.values(perSymbol)) {
    signals += stats.signals;
    if (stats.hitRatePct !== null) hits += (stats.hitRatePct / 100) * stats.signals;
    if (stats.excessProxyPts !== null) excesses.push(stats.excessProxyPts);
  }
  return {
    signals,
    hitRatePct: r2(signals > 0 ? (hits / signals) * 100 : null),
    meanExcessProxyPts: r2(excesses.length > 0 ? excesses.reduce((a, b) => a + b, 0) / excesses.length : null),
  };
}

/**
 * Evaluate one set of symbols (same directory of CSVs): full-sample
 * runBacktest numbers plus purged tune/test fold diagnostics. The split
 * date comes from CALENDAR_SYMBOL's scored days; tune-fold labels end at or
 * before it, test-fold predictions start after it, so no 5-day label window
 * crosses the split.
 */
export async function evaluate(engine, symbols, dir) {
  const { runBacktest, priceLimit, feesModelled, A_SHARE_COSTS, NO_COSTS } = engine;
  const perSymbol = {};
  const allSamples = {};
  let signals = 0;
  let hits = 0;
  let excessSum = 0;
  for (const symbol of symbols) {
    const bars = loadCsv(symbol, dir);
    const costs = feesModelled(symbol) ? A_SHARE_COSTS : NO_COSTS;
    const options = { horizon: HORIZON, priceLimit: priceLimit(symbol) };
    const report = runBacktest(bars, options, costs);
    signals += report.signals;
    hits += report.hits;
    excessSum += report.excessReturnPts ?? 0;
    perSymbol[symbol] = {
      bars: bars.length,
      samples: report.samples,
      signals: report.signals,
      hitRatePct: r2(report.hitRate === null ? null : report.hitRate * 100),
      excessPts: r2(report.excessReturnPts),
      strategyPct: r2(report.strategyReturnPct),
      buyHoldPct: r2(report.buyHoldReturnPct),
      avgErrorPct: r2(report.avgErrorPct),
      rangeCoveragePct: r2(report.rangeCoverage === null ? null : report.rangeCoverage * 100),
      ic: Object.fromEntries(report.ruleMetrics.perRule.map((m) => [m.id, r3(m.ic)])),
    };
    allSamples[symbol] = scoreSamples(engine, bars, options);
  }
  const calendarSymbol = symbols.includes(CALENDAR_SYMBOL) ? CALENDAR_SYMBOL : symbols[0];
  const calendar = allSamples[calendarSymbol].map((s) => s.date);
  if (calendar.length < 10) throw new Error(`${calendarSymbol}: only ${calendar.length} scored days, too few to split`);
  const splitDate = calendar[Math.floor(calendar.length * TUNE_SHARE) - 1];
  const tune = {};
  const test = {};
  for (const symbol of symbols) {
    const samples = allSamples[symbol];
    const tuneSamples = samples.filter((s) => s.outcomeDate <= splitDate);
    const testSamples = samples.filter((s) => s.date > splitDate);
    tune[symbol] = { to: splitDate, ...foldStats(engine, tuneSamples) };
    test[symbol] = { from: testSamples.length > 0 ? testSamples[0].date : null, ...foldStats(engine, testSamples) };
  }
  return {
    horizon: HORIZON,
    tuneShare: TUNE_SHARE,
    splitDate,
    symbols,
    aggregate: {
      signals,
      hitRatePct: r2(signals > 0 ? (hits / signals) * 100 : null),
      meanExcessPts: r2(excessSum / symbols.length),
    },
    folds: {
      tune: { aggregate: foldAggregate(tune), perSymbol: tune },
      test: { aggregate: foldAggregate(test), perSymbol: test },
    },
    perSymbol,
  };
}

export function table(result) {
  const rows = [['symbol', 'samples', 'signals', 'hit %', 'excess pts', 'avg err %', 'range cov %']];
  for (const [s, v] of Object.entries(result.perSymbol)) {
    rows.push([s, v.samples, v.signals, v.hitRatePct, v.excessPts, v.avgErrorPct, v.rangeCoveragePct].map(String));
  }
  const a = result.aggregate;
  rows.push(['ALL', '', a.signals, a.hitRatePct, a.meanExcessPts, '', ''].map(String));
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => c.padStart(widths[i] ?? 0)).join('  ')).join('\n');
}

export function foldTable(fold) {
  const rows = [['symbol', 'samples', 'signals', 'hit %', 'up fwd pts', 'all fwd pts', 'excess proxy pts']];
  for (const [s, v] of Object.entries(fold.perSymbol)) {
    rows.push([s, v.samples, v.signals, v.hitRatePct, v.upFwdPts, v.allFwdPts, v.excessProxyPts].map(String));
  }
  const a = fold.aggregate;
  rows.push(['ALL', '', a.signals, a.hitRatePct, '', '', a.meanExcessProxyPts].map(String));
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => c.padStart(widths[i] ?? 0)).join('  ')).join('\n');
}

export function printReport(label, result) {
  console.log(`${label} — full sample (gate numbers):\n${table(result)}`);
  console.log(`\nTuning fold (labels end by ${result.splitDate}):\n${foldTable(result.folds.tune)}`);
  console.log(`\nTest fold (predictions after ${result.splitDate}, final evaluation only):\n${foldTable(result.folds.test)}`);
}

/** --update / --check handling for one baseline file. Returns true on failure. */
export function updateOrCheck(baselinePath, result, args) {
  const format = (x) => JSON.stringify(x, null, 2) + '\n';
  if (args.includes('--update')) {
    writeFileSync(baselinePath, format(result));
    console.log(`\nWrote ${baselinePath}`);
  } else if (args.includes('--check')) {
    if (!existsSync(baselinePath) || readFileSync(baselinePath, 'utf8') !== format(result)) {
      console.error(`\n${baselinePath} does not match the current engine on the frozen data. Run the matching --update script and commit it.`);
      return true;
    }
    console.log(`\n${baselinePath} is current.`);
  }
  return false;
}
