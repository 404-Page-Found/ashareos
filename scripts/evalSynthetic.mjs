#!/usr/bin/env node
/**
 * Synthetic-fixture harness: same machinery as scripts/eval.mjs but over
 * eval/synthetic/data, the seeded random series from
 * scripts/genSynthEvalData.mjs. NOT market data — this path exercises
 * boards, costs and price limits in CI and validates the harness mechanics.
 * It has its own baseline (eval/synthetic/baseline.json) with --check only:
 * the merge gate lives on the real set (npm run eval).
 *
 *   npm run eval:synthetic                print the report
 *   npm run eval:synthetic -- --update    rewrite eval/synthetic/baseline.json
 *   npm run eval:synthetic -- --check     fail unless the baseline matches
 */
import { join } from 'node:path';
import { evaluate, loadEngine, printReport, root, updateOrCheck } from './evalLib.mjs';
import { SYNTH_SYMBOLS } from './genSynthEvalData.mjs';

const args = process.argv.slice(2);
const engine = await loadEngine();
const result = await evaluate(engine, SYNTH_SYMBOLS, join(root, 'eval', 'synthetic', 'data'));
printReport('Synthetic fixtures (eval/synthetic/data, not market data)', result);
if (updateOrCheck(join(root, 'eval', 'synthetic', 'baseline.json'), result, args)) process.exit(1);
