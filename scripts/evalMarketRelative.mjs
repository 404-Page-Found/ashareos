#!/usr/bin/env node
/**
 * Market-relative challenger report over the frozen real evaluation set.
 *
 *   npm run eval:market-relative                       report, default hyperparameters
 *   npm run eval:market-relative -- --lambda 10 --edge-k 0.5
 *   npm run eval:market-relative -- --tune-only   hide the test fold (required while tuning)
 *
 * Compares the challenger (src/shared/rules/marketRelative.ts) against the
 * rule-engine control on the same frozen bars, full sample and purged
 * tune/test folds. SH000001 (上证指数) stands in as the broad benchmark for
 * every stock; the frozen set has no board-specific indices. This report is
 * informational only: it never enters eval/baseline.json and the merge gate
 * keeps judging the default engine alone. Tuning discipline follows
 * docs/ACCURACY.md: pick hyperparameters on the tune fold, read the test
 * fold once.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { HORIZON, TUNE_SHARE, foldAggregate, foldStats, loadCsv, loadEngine, r2, root, scoreSamples } from './evalLib.mjs';

/** Stocks in the frozen set; SH000001 doubles as the benchmark. */
const STOCKS = ['SH600519', 'SZ000001', 'SZ300750'];
const BENCHMARK = 'SH000001';

const entry = `
import { A_SHARE_COSTS, NO_COSTS, feesModelled, runBacktest } from './src/shared/backtest';
import { priceLimit } from './src/shared/symbols';
import { createMarketRelativePredictor } from './src/shared/rules/marketRelative';
export { A_SHARE_COSTS, NO_COSTS, feesModelled, runBacktest, priceLimit, createMarketRelativePredictor };
`;

async function loadBundle() {
  const out = await build({
    stdin: { contents: entry, resolveDir: root, sourcefile: 'eval-mr-entry.ts', loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'error',
  });
  const dir = mkdtempSync(join(tmpdir(), 'ashareos-eval-mr-'));
  try {
    const file = join(dir, 'bundle.mjs');
    writeFileSync(file, out.outputFiles[0].text);
    return await import(pathToFileURL(file).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const opt = (name) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? Number(args[at + 1]) : undefined;
};
const lambda = opt('lambda');
const edgeK = opt('edge-k');
// Hyperparameter selection may only see the tuning fold (docs/ACCURACY.md);
// --tune-only keeps the test fold out of the report while tuning.
const tuneOnly = args.includes('--tune-only');

const { A_SHARE_COSTS, NO_COSTS, feesModelled, runBacktest, priceLimit, createMarketRelativePredictor } = await loadBundle();
const engine = await loadEngine();

/** Per-day scored samples via a predictor, mirroring scoreSamples in evalLib. */
function samplesVia(predictAt, bars) {
  const samples = [];
  for (let i = 0; i + HORIZON < bars.length; i++) {
    const prediction = predictAt(i);
    if (!prediction) continue;
    const future = bars[i + HORIZON];
    const actualReturn = future.close / bars[i].close - 1;
    samples.push({
      date: bars[i].date,
      outcomeDate: future.date,
      direction: prediction.direction,
      rules: {},
      actualReturn,
      covered: future.close >= prediction.target.low && future.close <= prediction.target.high,
      errorPct: Math.abs(prediction.target.mid - future.close) / future.close,
    });
  }
  return samples;
}

const benchBars = loadCsv(BENCHMARK, join(root, 'eval', 'data'));
const rows = [];
const foldSamples = { control: {}, challenger: {}, marketOnly: {} };

const stats = (report) => ({
  samples: report.samples,
  signals: report.signals,
  hitRatePct: r2(report.hitRate === null ? null : report.hitRate * 100),
  excessPts: r2(report.excessReturnPts),
  rangeCoveragePct: r2(report.rangeCoverage === null ? null : report.rangeCoverage * 100),
});

for (const symbol of STOCKS) {
  const bars = loadCsv(symbol, join(root, 'eval', 'data'));
  const costs = feesModelled(symbol) ? A_SHARE_COSTS : NO_COSTS;
  const options = { horizon: HORIZON, priceLimit: priceLimit(symbol) };

  const control = runBacktest(bars, options, costs);
  const mrOptions = {
    ...options,
    benchmarkSymbol: BENCHMARK,
    ...(lambda !== undefined ? { lambda } : {}),
    ...(edgeK !== undefined ? { edgeK } : {}),
  };
  const challenger = runBacktest(bars, options, costs, createMarketRelativePredictor(bars, benchBars, mrOptions).predictAt);
  const marketOnly = runBacktest(
    bars,
    options,
    costs,
    createMarketRelativePredictor(bars, benchBars, { ...mrOptions, marketOnly: true }).predictAt,
  );

  rows.push({
    symbol,
    control: stats(control),
    challenger: stats(challenger),
    marketOnly: stats(marketOnly),
  });

  // Fold diagnostics need the same walk-forward call order as the backtest; a
  // fresh predictor replays it (the trading loop's calls are memoized repeats).
  foldSamples.challenger[symbol] = samplesVia(createMarketRelativePredictor(bars, benchBars, mrOptions).predictAt, bars);
  foldSamples.marketOnly[symbol] = samplesVia(
    createMarketRelativePredictor(bars, benchBars, { ...mrOptions, marketOnly: true }).predictAt,
    bars,
  );
}

// Control fold samples come from the same scoring loop with the default engine.
for (const symbol of STOCKS) {
  const bars = loadCsv(symbol, join(root, 'eval', 'data'));
  foldSamples.control[symbol] = scoreSamples(engine, bars, { horizon: HORIZON, priceLimit: priceLimit(symbol) });
}

// Shared split date from the control's scored days (same rule as evalLib).
const calendar = foldSamples.control[STOCKS[0]].map((s) => s.date);
const splitDate = calendar[Math.floor(calendar.length * TUNE_SHARE) - 1];

function folds(which) {
  const tune = {};
  const test = {};
  for (const symbol of STOCKS) {
    const samples = foldSamples[which][symbol];
    tune[symbol] = foldStats(engine, samples.filter((s) => s.outcomeDate <= splitDate));
    test[symbol] = foldStats(engine, samples.filter((s) => s.date > splitDate));
  }
  return { tune: foldAggregate(tune), test: foldAggregate(test) };
}

console.log(`Market-relative challenger vs rule-engine control — frozen set, horizon ${HORIZON}, benchmark ${BENCHMARK}`);
if (lambda !== undefined || edgeK !== undefined) console.log(`Hyperparameters: lambda=${lambda ?? 'default'}, edgeK=${edgeK ?? 'default'}`);
console.log('\nFull sample (after-cost long-only vs buy-and-hold, as in the gate):');
console.log('symbol      model        samples  signals  hit %   excess pts  range cov %');
for (const row of rows) {
  for (const model of ['control', 'challenger', 'marketOnly']) {
    const v = row[model];
    console.log(
      `${row.symbol}  ${model.padEnd(11)}  ${String(v.samples).padStart(7)}  ${String(v.signals).padStart(7)}  ${String(v.hitRatePct).padStart(6)}  ${String(v.excessPts).padStart(10)}  ${String(v.rangeCoveragePct).padStart(11)}`,
    );
  }
}

for (const [label, fold] of [
  [`Tuning fold (labels end by ${splitDate})`, 'tune'],
  ...(tuneOnly ? [] : [[`Test fold (predictions after ${splitDate}; read once)`, 'test']]),
]) {
  const control = folds('control')[fold];
  const challenger = folds('challenger')[fold];
  const marketOnly = folds('marketOnly')[fold];
  console.log(`\n${label} (per-signal diagnostics, no costs):`);
  console.log(`  control      signals ${control.signals}, hit ${control.hitRatePct}%, excess proxy ${control.meanExcessProxyPts} pts`);
  console.log(`  challenger   signals ${challenger.signals}, hit ${challenger.hitRatePct}%, excess proxy ${challenger.meanExcessProxyPts} pts`);
  console.log(`  market-only  signals ${marketOnly.signals}, hit ${marketOnly.hitRatePct}%, excess proxy ${marketOnly.meanExcessProxyPts} pts`);
}
