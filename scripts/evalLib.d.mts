export const root: string;
export const HORIZON: number;
export const TUNE_SHARE: number;
export const CALENDAR_SYMBOL: string;

export interface Engine {
  spearman(xs: readonly number[], ys: readonly number[]): number | null;
  [key: string]: unknown;
}

export interface EvalSample {
  date: string;
  outcomeDate: string;
  direction: 'up' | 'down' | 'neutral';
  rules: Record<string, number>;
  actualReturn: number;
  covered: boolean;
  errorPct: number;
}

export interface FoldStats {
  samples: number;
  signals: number;
  hitRatePct: number | null;
  upFwdPts: number | null;
  allFwdPts: number | null;
  excessProxyPts: number | null;
  avgErrorPct: number | null;
  rangeCoveragePct: number | null;
  ic: Record<string, number | null>;
}

export interface FoldAggregate {
  signals: number;
  hitRatePct: number | null;
  meanExcessProxyPts: number | null;
}

export function loadEngine(): Promise<Engine>;
export function loadCsv(symbol: string, dir: string): unknown[];
export function scoreSamples(engine: Engine, bars: readonly unknown[], options: unknown): EvalSample[];
export function foldStats(engine: Engine, samples: readonly EvalSample[]): FoldStats;
export function foldAggregate(perSymbol: Record<string, FoldStats>): FoldAggregate;
export function evaluate(engine: Engine, symbols: string[], dir: string): Promise<unknown>;
export function table(result: unknown): string;
export function foldTable(fold: unknown): string;
export function printReport(label: string, result: unknown): void;
export function updateOrCheck(baselinePath: string, result: unknown, args: string[]): boolean;
export function r2(x: number | null | undefined): number | null;
export function r3(x: number | null | undefined): number | null;
