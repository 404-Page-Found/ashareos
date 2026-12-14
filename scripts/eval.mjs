#!/usr/bin/env node
/**
 * Accuracy harness over the frozen evaluation set in eval/data.
 *
 *   npm run eval                      print the report
 *   npm run eval -- --update          rewrite eval/baseline.json from the current engine
 *   npm run eval -- --check           fail unless eval/baseline.json matches the current engine
 *   npm run eval -- --compare FILE    apply the merge gate: FILE (the base branch's baseline) vs the current engine
 *
 * See docs/ACCURACY.md for the protocol. Everything is deterministic: same
 * engine + same CSV snapshots give the same numbers.
 *
 * Each symbol's scored samples are split by date into a tuning fold (the
 * earlier TUNE_SHARE) and a test fold (the rest). Fold metrics are per-signal
 * diagnostics: pooled hit rate, and the mean forward return of up-calls minus
 * the mean forward return of all scored days (a timing-excess proxy, not the
 * compounded strategy excess). Only the full-sample numbers gate merges.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gate, sameUniverse, sharedAggregates } from './evalGate.mjs';
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Existing frozen symbols first, then the Dec 2026 widening: main-board SH/SZ,
// ChiNext (30xxxx) and STAR (688xxx) large caps across sectors, plus the board
// indices used as relative-strength references. See docs/ACCURACY.md.
const SYMBOLS = [
  'SH600519', 'SZ000001', 'SZ300750', 'SH000001',
  'SH601318', 'SH600036', 'SH600900', 'SH601899', 'SH600276', 'SH601888',
  'SH601012', 'SH600030', 'SH600887', 'SH601857', 'SH600585',
  'SZ000002', 'SZ000858', 'SZ000333', 'SZ000651', 'SZ002415', 'SZ002594',
  'SZ000063', 'SZ002475', 'SZ000725', 'SZ002304',
  'SZ300059', 'SZ300760', 'SZ300124', 'SZ300274', 'SZ300015', 'SZ300433',
  'SH688981', 'SH688111', 'SH688036', 'SH688008', 'SH688256',
  'SZ399001', 'SZ399006', 'SH000300', 'SH000688',
];
const HORIZON = 5;
/** Index whose scored days define the shared split calendar. */
const CALENDAR_SYMBOL = 'SH000001';
/** Share of each symbol's scored samples (earliest by date) in the tuning fold. */
const TUNE_SHARE = 0.7;
const RULE_IDS = ['trend', 'longTrend', 'macd', 'rsi', 'kdj', 'boll', 'volume', 'obv', 'moneyFlow', 'atr'];
const entry = `
import { A_SHARE_COSTS, NO_COSTS, feesModelled, runBacktest } from './src/shared/backtest';
import { priceLimit } from './src/shared/symbols';
import { computeIndicators, evaluateAt, MIN_BARS } from './src/shared/rules/engine';
import { spearman } from './src/shared/ruleMetrics';
export { A_SHARE_COSTS, NO_COSTS, feesModelled, runBacktest, priceLimit, computeIndicators, evaluateAt, MIN_BARS, spearman };
`;

async function loadEngine() {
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

function loadCsv(symbol) {
  const [head, ...lines] = readFileSync(join(root, 'eval', 'data', `${symbol}.csv`), 'utf8').trim().split(/\r?\n/);
  const cols = head.split(',');
  return lines.map((line) => {
    const cells = line.split(',');
    const row = Object.fromEntries(cols.map((c, i) => [c, cells[i]]));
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

const r2 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const r3 = (x) => (x === null || x === undefined ? null : Math.round(x * 1000) / 1000);

/**
 * Per-sample scores, mirroring the scoring loop in runBacktest: at every bar
 * with enough history, the engine is evaluated on data up to that bar and the
 * call is compared with the close HORIZON bars later.
 */
function scoreSamples(engine, bars, options) {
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

/** Per-signal fold diagnostics for one symbol; see the header comment. */
function foldStats(engine, samples) {
  const { spearman } = engine;
  const signals = samples.filter((s) => s.direction !== 'neutral');
  const hits = signals.filter(
    (s) => (s.direction === 'up' ? 1 : -1) * s.actualReturn > 0,
  ).length;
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
    rangeCoveragePct: r2(mean(samples.map((s) => (s.covered ? 1 : 0)) * 100)),
    ic,
  };
}

function foldAggregate(perSymbol) {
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

async function evaluate() {
  const engine = await loadEngine();
  const { runBacktest, priceLimit, feesModelled, A_SHARE_COSTS, NO_COSTS } = engine;
  const symbols = {};
  const folds = { tune: {}, test: {} };
  const allSamples = {};
  let signals = 0;
  let hits = 0;
  let excessSum = 0;
  for (const symbol of SYMBOLS) {
    const bars = loadCsv(symbol);
    const costs = feesModelled(symbol) ? A_SHARE_COSTS : NO_COSTS;
    const options = { horizon: HORIZON, priceLimit: priceLimit(symbol) };
    const report = runBacktest(bars, options, costs);
    signals += report.signals;
    hits += report.hits;
    excessSum += report.excessReturnPts ?? 0;
    symbols[symbol] = {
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
  // Shared calendar cutoff: the split date comes from the index's scored
  // days, so every symbol tunes and tests on the same market window.
  // Purged split: tune-fold labels end at or before the split date and
  // test-fold predictions start after it, so no 5-day label window crosses.
  const calendar = allSamples[CALENDAR_SYMBOL].map((s) => s.date);
  const splitDate = calendar[Math.floor(calendar.length * TUNE_SHARE) - 1];
  for (const symbol of SYMBOLS) {
    const samples = allSamples[symbol];
    const tune = samples.filter((s) => s.outcomeDate <= splitDate);
    const test = samples.filter((s) => s.date > splitDate);
    folds.tune[symbol] = { to: splitDate, ...foldStats(engine, tune) };
    folds.test[symbol] = { from: test.length > 0 ? test[0].date : null, ...foldStats(engine, test) };
  }
  return {
    horizon: HORIZON,
    tuneShare: TUNE_SHARE,
    splitDate,
    symbols: SYMBOLS,
    aggregate: {
      signals,
      hitRatePct: r2(signals > 0 ? (hits / signals) * 100 : null),
      meanExcessPts: r2(excessSum / SYMBOLS.length),
    },
    folds: {
      tune: { aggregate: foldAggregate(folds.tune), perSymbol: folds.tune },
      test: { aggregate: foldAggregate(folds.test), perSymbol: folds.test },
    },
    perSymbol: symbols,
  };
}

function table(result) {
  const rows = [['symbol', 'samples', 'signals', 'hit %', 'excess pts', 'avg err %', 'range cov %']];
  for (const [s, v] of Object.entries(result.perSymbol)) {
    rows.push([s, v.samples, v.signals, v.hitRatePct, v.excessPts, v.avgErrorPct, v.rangeCoveragePct].map(String));
  }
  const a = result.aggregate;
  rows.push(['ALL', '', a.signals, a.hitRatePct, a.meanExcessPts, '', ''].map(String));
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => c.padStart(widths[i] ?? 0)).join('  ')).join('\n');
}

function foldTable(fold) {
  const rows = [['symbol', 'samples', 'signals', 'hit %', 'up fwd pts', 'all fwd pts', 'excess proxy pts']];
  for (const [s, v] of Object.entries(fold.perSymbol)) {
    rows.push([s, v.samples, v.signals, v.hitRatePct, v.upFwdPts, v.allFwdPts, v.excessProxyPts].map(String));
  }
  const a = fold.aggregate;
  rows.push(['ALL', '', a.signals, a.hitRatePct, '', '', a.meanExcessProxyPts].map(String));
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => c.padStart(widths[i] ?? 0)).join('  ')).join('\n');
}

const args = process.argv.slice(2);
const next = await evaluate();
console.log('Full sample (gate numbers):\n' + table(next));
console.log(`\nTuning fold (labels end by ${next.splitDate}):\n` + foldTable(next.folds.tune));
console.log(`\nTest fold (predictions after ${next.splitDate}, final evaluation only):\n` + foldTable(next.folds.test));
const baselinePath = join(root, 'eval', 'baseline.json');
const format = (x) => JSON.stringify(x, null, 2) + '\n';

if (args.includes('--update')) {
  writeFileSync(baselinePath, format(next));
  console.log('\nWrote eval/baseline.json');
} else if (args.includes('--check')) {
  if (!existsSync(baselinePath) || readFileSync(baselinePath, 'utf8') !== format(next)) {
    console.error('\neval/baseline.json does not match the current engine on the frozen data. Run `npm run eval -- --update` and commit it.');
    process.exit(1);
  }
  console.log('\neval/baseline.json is current.');
}
const compareAt = args.indexOf('--compare');
if (compareAt >= 0) {
  const file = args[compareAt + 1];
  if (!file || !existsSync(file)) {
    console.log('\nNo base baseline to compare against; gate skipped.');
  } else {
    const base = JSON.parse(readFileSync(file, 'utf8'));
    if (!sameUniverse(base, next)) {
      // A dataset PR changes the symbol set, so headline aggregates are not
      // comparable. Regression protection still applies to the unchanged
      // benchmark: the shared symbols must hold their numbers.
      const { shared, baseAgg, nextAgg } = sharedAggregates(base, next);
      if (shared.length === 0 || !baseAgg || !nextAgg) {
        console.log('\nBase baseline shares no symbols; gate comparison skipped. See docs/ACCURACY.md.');
      } else {
        console.log(`\nSymbol set changed (dataset PR); gating on the ${shared.length} shared symbols only.`);
        console.log(`Base (shared): hit ${baseAgg.aggregate.hitRatePct}%, excess ${baseAgg.aggregate.meanExcessPts} pts`);
        console.log(`This (shared): hit ${nextAgg.aggregate.hitRatePct}%, excess ${nextAgg.aggregate.meanExcessPts} pts`);
        const failures = gate(baseAgg, nextAgg);
        if (failures.length > 0) {
          for (const f of failures) console.error(`GATE FAILED: ${f}`);
          process.exit(1);
        }
        console.log('Shared-benchmark gate passed.');
      }
    } else {
      const failures = gate(base, next);
      console.log(`\nBase: hit ${base.aggregate.hitRatePct}%, excess ${base.aggregate.meanExcessPts} pts`);
      console.log(`This: hit ${next.aggregate.hitRatePct}%, excess ${next.aggregate.meanExcessPts} pts`);
      if (failures.length > 0) {
        for (const f of failures) console.error(`GATE FAILED: ${f}`);
        process.exit(1);
      }
      console.log('Gate passed.');
    }
  }
}
