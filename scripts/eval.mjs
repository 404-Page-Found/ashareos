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
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gate } from './evalGate.mjs';
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SYMBOLS = ['SH600519', 'SZ000001', 'SZ300750', 'SH000001'];
const HORIZON = 5;
const entry = `
import { A_SHARE_COSTS, NO_COSTS, feesModelled, runBacktest } from './src/shared/backtest';
import { priceLimit } from './src/shared/symbols';
export { A_SHARE_COSTS, NO_COSTS, feesModelled, runBacktest, priceLimit };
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

const r2 = (x) => (x === null || x === undefined ? null : Math.round(x * 100) / 100);
const r3 = (x) => (x === null || x === undefined ? null : Math.round(x * 1000) / 1000);

async function evaluate() {
  const { runBacktest, priceLimit, feesModelled, A_SHARE_COSTS, NO_COSTS } = await loadEngine();
  const symbols = {};
  let signals = 0;
  let hits = 0;
  let excessSum = 0;
  for (const symbol of SYMBOLS) {
    const bars = loadCsv(symbol);
    const costs = feesModelled(symbol) ? A_SHARE_COSTS : NO_COSTS;
    const report = runBacktest(bars, { horizon: HORIZON, priceLimit: priceLimit(symbol) }, costs);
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
  }
  return {
    horizon: HORIZON,
    symbols: SYMBOLS,
    aggregate: {
      signals,
      hitRatePct: r2(signals > 0 ? (hits / signals) * 100 : null),
      meanExcessPts: r2(excessSum / SYMBOLS.length),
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

const args = process.argv.slice(2);
const next = await evaluate();
console.log(table(next));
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
