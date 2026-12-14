export interface EvalResult {
  symbols?: string[];
  aggregate: { signals: number; hitRatePct: number | null; meanExcessPts: number };
  perSymbol?: Record<string, { signals?: number; hitRatePct?: number | null; excessPts?: number | null }>;
}
export function sameUniverse(base: EvalResult, next: EvalResult): boolean;
export function sharedAggregates(
  base: EvalResult,
  next: EvalResult,
): { shared: string[]; baseAgg: EvalResult | null; nextAgg: EvalResult | null };
export function gate(base: EvalResult, next: EvalResult): string[];
export const GATE_LIMITS: { EPS: number; HIT_GAIN: number; MAX_EXCESS_LOSS: number };
