import { describe, expect, it } from 'vitest';
import { gate } from '../../scripts/evalGate.mjs';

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
