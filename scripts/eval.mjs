#!/usr/bin/env node
/**
 * Accuracy harness over the frozen real evaluation set in eval/data.
 *
 *   npm run eval                      print the report
 *   npm run eval -- --update          rewrite eval/baseline.json from the current engine
 *   npm run eval -- --check           fail unless eval/baseline.json matches the current engine
 *   npm run eval -- --compare FILE    apply the merge gate: FILE (the base branch's baseline) vs the current engine
 *
 * See docs/ACCURACY.md for the protocol. Everything is deterministic: same
 * engine + same CSV snapshots give the same numbers. User-supplied CSVs in
 * eval/local (gitignored) get a per-fold aggregate diagnostics line in a
 * separate section and never enter the baseline. Synthetic fixtures are a
 * separate harness: npm run eval:synthetic.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gate, sameUniverse, sharedAggregates } from './evalGate.mjs';
import {
  HORIZON,
  evaluate,
  foldAggregate,
  foldStats,
  loadCsv,
  loadEngine,
  printReport,
  root,
  scoreSamples,
  updateOrCheck,
} from './evalLib.mjs';

const SYMBOLS = ['SH600519', 'SZ000001', 'SZ300750', 'SH000001'];
/** User-supplied local CSVs (gitignored): evaluated and printed, never part of the frozen baseline. */
const LOCAL_DIR = join(root, 'eval', 'local');

async function evaluateLocal(engine, splitDate) {
  const { priceLimit } = engine;
  if (!existsSync(LOCAL_DIR)) return null;
  const symbols = readdirSync(LOCAL_DIR)
    .filter((f) => f.endsWith('.csv'))
    .map((f) => f.slice(0, -4))
    .sort();
  if (symbols.length === 0) return null;
  const tune = {};
  const test = {};
  for (const symbol of symbols) {
    const bars = loadCsv(symbol, LOCAL_DIR);
    const options = { horizon: HORIZON, priceLimit: priceLimit(symbol) };
    const samples = scoreSamples(engine, bars, options);
    tune[symbol] = foldStats(engine, samples.filter((s) => s.outcomeDate <= splitDate));
    test[symbol] = foldStats(engine, samples.filter((s) => s.date > splitDate));
  }
  return {
    symbols,
    tune: foldAggregate(tune),
    test: foldAggregate(test),
  };
}

const args = process.argv.slice(2);
const engine = await loadEngine();
const next = await evaluate(engine, SYMBOLS, join(root, 'eval', 'data'));
printReport('Frozen real set (eval/data)', next);

const local = await evaluateLocal(engine, next.splitDate);
if (local) {
  const mini = (fold) => `signals ${fold.signals}, hit ${fold.hitRatePct}%, excess proxy ${fold.meanExcessProxyPts} pts`;
  console.log('\nLocal user-supplied data (eval/local, not part of the frozen baseline):');
  console.log(`  ${local.symbols.length} symbols; tune: ${mini(local.tune)}; test: ${mini(local.test)}`);
}

if (updateOrCheck(join(root, 'eval', 'baseline.json'), next, args)) process.exit(1);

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
