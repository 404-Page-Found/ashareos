export interface EvalResult {
  aggregate: { signals: number; hitRatePct: number; meanExcessPts: number };
}
export function gate(base: EvalResult, next: EvalResult): string[];
export const GATE_LIMITS: { EPS: number; HIT_GAIN: number; MAX_EXCESS_LOSS: number };
