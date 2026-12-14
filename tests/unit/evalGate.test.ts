import { describe, expect, it } from 'vitest';
import { gate, sameUniverse, sharedAggregates } from '../../scripts/evalGate.mjs';

const result = (hitRatePct: number, meanExcessPts: number) => ({ aggregate: { signals: 800, hitRatePct, meanExcessPts } });

describe('accuracy merge gate', () => {
  it('passes an unchanged result', () => {
    expect(gate(result(52, -3), result(52, -3))).toEqual([]);
  });

  it('passes when excess return improves, even if the hit rate dips slightly', () => {
    expect(gate(result(52, -5.5), result(51.95, -3.06))).toEqual([]);
  });

  it('fails when excess return falls without a hit-rate gain', () => {
    expect(gate(result(52, -3), result(52.2, -5.5))).toHaveLength(1);
    expect(gate(result(52, -3), result(51, -3.5))).toHaveLength(1);
  });

  it('allows a small excess loss that buys a clear hit-rate gain', () => {
    expect(gate(result(52, -3), result(53, -4))).toEqual([]);
  });

  it('fails a large excess loss even with a hit-rate gain', () => {
    expect(gate(result(52, -3), result(56, -6))).toHaveLength(1);
  });

  it('ignores rounding noise', () => {
    expect(gate(result(52, -3), result(52, -3.04))).toEqual([]);
  });
});

describe('sameUniverse', () => {
  it('is true for the same symbol list', () => {
    expect(sameUniverse({ ...result(50, -3), symbols: ['A', 'B'] }, { ...result(50, -3), symbols: ['A', 'B'] })).toBe(true);
  });

  it('is order-insensitive on membership', () => {
    expect(sameUniverse({ ...result(50, -3), symbols: ['A', 'B'] }, { ...result(50, -3), symbols: ['B', 'A'] })).toBe(true);
    expect(sameUniverse(result(50, -3), result(50, -3))).toBe(true);
  });

  it('is false when a dataset PR changes the symbol list', () => {
    expect(sameUniverse({ ...result(50, -3), symbols: ['A'] }, { ...result(50, -3), symbols: ['A', 'B'] })).toBe(false);
    expect(sameUniverse(result(50, -3), { ...result(50, -3), symbols: ['A'] })).toBe(false);
  });
});

describe('sharedAggregates', () => {
  const base = {
    symbols: ['A', 'B'],
    aggregate: { signals: 200, hitRatePct: 52, meanExcessPts: -1 },
    perSymbol: {
      A: { signals: 100, hitRatePct: 50, excessPts: -3 },
      B: { signals: 100, hitRatePct: 54, excessPts: 1 },
    },
  };

  it('recomputes aggregates over the shared symbols only', () => {
    const next = {
      symbols: ['A', 'B', 'C'],
      aggregate: base.aggregate,
      perSymbol: { ...base.perSymbol, C: { signals: 100, hitRatePct: 90, excessPts: 50 } },
    };
    const { shared, baseAgg, nextAgg } = sharedAggregates(base, next);
    expect(shared).toEqual(['A', 'B']);
    expect(nextAgg).toEqual(baseAgg);
    expect(nextAgg!.aggregate.meanExcessPts).toBe(-1);
    // and the shared aggregates still feed the gate: a kept-symbol regression fails
    const worse = {
      symbols: ['A', 'B', 'C'],
      aggregate: base.aggregate,
      perSymbol: {
        A: { signals: 100, hitRatePct: 50, excessPts: -6 },
        B: { signals: 100, hitRatePct: 54, excessPts: 1 },
        C: { signals: 100, hitRatePct: 90, excessPts: 50 },
      },
    };
    const check = sharedAggregates(base, worse);
    expect(gate(check.baseAgg!, check.nextAgg!)).toHaveLength(1);
  });
});
