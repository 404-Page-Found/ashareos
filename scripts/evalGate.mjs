/** The merge gate for engine changes; see docs/ACCURACY.md. */
/** Gate tolerance: moves smaller than this are rounding noise (percentage points). */
const EPS = 0.05;
/** A hit-rate gain of at least this many points justifies a small excess-return loss. */
const HIT_GAIN = 0.5;
/** …but never an excess-return loss larger than this many points. */
const MAX_EXCESS_LOSS = 2;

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
