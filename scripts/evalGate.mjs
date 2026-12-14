/** The merge gate for engine changes; see docs/ACCURACY.md. */
/** Gate tolerance: moves smaller than this are rounding noise (percentage points). */
const EPS = 0.05;
/** A hit-rate gain of at least this many points justifies a small excess-return loss. */
const HIT_GAIN = 0.5;
/** …but never an excess-return loss larger than this many points. */
const MAX_EXCESS_LOSS = 2;

/**
 * Whether two baselines cover the same symbols (order-independent). When the
 * set changed (a dataset PR), the caller gates on the shared symbols instead
 * of comparing headline aggregates.
 */
export function sameUniverse(base, next) {
  // Legacy baselines without a symbol list are comparable (the original set).
  if (base.symbols === undefined && next.symbols === undefined) return true;
  if (base.symbols === undefined || next.symbols === undefined) return false;
  const norm = (xs) => JSON.stringify([...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  return norm(base.symbols) === norm(next.symbols);
}

/**
 * Regression protection for dataset-changing PRs: when the symbol sets
 * differ, compare only the symbols present in both baselines, with the same
 * tolerances as the main gate. A dataset PR must not move the numbers of the
 * symbols it keeps. Returns a {baseAgg, nextAgg, shared} pair for reporting.
 */
export function sharedAggregates(base, next) {
  const keep = new Set(base.symbols ?? []);
  const shared = (next.symbols ?? []).filter((s) => keep.has(s));
  const agg = (result) => {
    let signals = 0;
    let hits = 0;
    let excessSum = 0;
    for (const s of shared) {
      const v = result.perSymbol?.[s];
      if (!v) return null;
      signals += v.signals ?? 0;
      if (v.hitRatePct !== null && v.hitRatePct !== undefined) hits += (v.hitRatePct / 100) * (v.signals ?? 0);
      excessSum += v.excessPts ?? 0;
    }
    return {
      signals,
      hitRatePct: signals > 0 ? Math.round((hits / signals) * 10000) / 100 : null,
      meanExcessPts: Math.round((excessSum / shared.length) * 100) / 100,
    };
  };
  const baseAgg = agg(base);
  const nextAgg = agg(next);
  return {
    shared,
    baseAgg: baseAgg && { symbols: shared, aggregate: baseAgg },
    nextAgg: nextAgg && { symbols: shared, aggregate: nextAgg },
  };
}

/** The merge gate. Returns a list of failure messages (empty = pass). */
export function gate(base, next) {
  const failures = [];
  const dHit = Math.round(((next.aggregate.hitRatePct ?? 0) - (base.aggregate.hitRatePct ?? 0)) * 100) / 100;
  const dExcess = Math.round((next.aggregate.meanExcessPts - base.aggregate.meanExcessPts) * 100) / 100;
  if (dExcess < -EPS && dHit < HIT_GAIN) {
    failures.push(
      `excess return fell ${(-dExcess).toFixed(2)} pts (${base.aggregate.meanExcessPts} -> ${next.aggregate.meanExcessPts}) without a hit-rate gain of at least ${HIT_GAIN} pts (hit rate ${dHit >= 0 ? '+' : ''}${dHit.toFixed(2)})`,
    );
  } else if (dExcess < -MAX_EXCESS_LOSS) {
    failures.push(`excess return fell ${(-dExcess).toFixed(2)} pts, more than the ${MAX_EXCESS_LOSS} pt allowance even with a hit-rate gain`);
  }
  return failures;
}


export const GATE_LIMITS = { EPS, HIT_GAIN, MAX_EXCESS_LOSS };
