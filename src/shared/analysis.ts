/**
 * Turns raw data (daily bars + latest quote) and settings into the inputs and
 * outputs shown on the prediction and indicator screens.
 */
import { completedBars, isInTradingHours, liveCutoffDate, mergeLiveBar, toChinaTime } from './preclose';
import type { LiveMerge } from './preclose';
import { MIN_BARS, computeIndicators, evaluateAt } from './rules/engine';
import type { IndicatorSet, Prediction, TargetKind } from './rules/engine';
import { predictMarketRelative } from './rules/marketRelative';
import { isAShare, priceLimit } from './symbols';
import type { Bar, PredictorId, Quote, Settings } from './types';

export interface AnalysisInput {
  symbol: string;
  name: string;
  bars: readonly Bar[];
  quote: Quote | undefined;
  /** Benchmark series for the market-relative challenger, when one was fetched. */
  benchmark?: { symbol: string; bars: readonly Bar[] } | null;
  settings: Pick<Settings, 'horizon' | 'preClose' | 'predictor'>;
  now: Date;
}

export interface Analysis {
  /** The bars the prediction was computed from. */
  bars: Bar[];
  indicators: IndicatorSet | null;
  prediction: Prediction | null;
  /** The predictor that produced `prediction` (the challenger falls back to the rule engine). */
  predictor: PredictorId;
  /** Benchmark behind a market-relative prediction; null when the rule engine produced it. */
  benchmarkSymbol: string | null;
  horizon: number;
  targetKind: TargetKind;
  preClose: {
    /** False for markets other than Shanghai/Shenzhen/Beijing. */
    supported: boolean;
    /** Realtime mode is switched on and supported for this security. */
    enabled: boolean;
    /** China-time trading hours right now (weekday, 09:30–11:30 and 13:00–15:00). */
    inTradingHours: boolean;
    /** Null when pre-close mode is off. */
    merge: LiveMerge | null;
  };
}

/**
 * Standard mode: completed sessions only, configured horizon, closing-price target.
 * Realtime mode: the latest quote stands in for today's close and the
 * prediction is for the next session (horizon 1) with the configured target.
 */
export function analyse(input: AnalysisInput): Analysis {
  const { settings } = input;
  const now = toChinaTime(input.now);
  const completed = completedBars(input.bars, liveCutoffDate(input.symbol, input.now));
  // The trading-hours notice and volume scaling are defined on the A-share session.
  const supported = isAShare(input.symbol);
  const enabled = settings.preClose.enabled && supported;
  const merge = enabled ? mergeLiveBar(completed, input.quote, input.now) : null;
  const bars = merge ? merge.bars : completed;
  const horizon = enabled ? 1 : settings.horizon;
  const targetKind: TargetKind = enabled && settings.preClose.target === 'nextRange' ? 'range' : 'close';

  const indicators = bars.length > 0 ? computeIndicators(bars) : null;
  const limit = priceLimit(input.symbol, input.name);
  // The challenger runs in standard mode only: realtime mode merges a
  // provisional quote bar that has no same-date benchmark bar to align to.
  const challenger =
    settings.predictor === 'marketRelative' && !merge && input.benchmark && input.benchmark.bars.length >= MIN_BARS
      ? predictMarketRelative(bars, input.benchmark.bars, { horizon, targetKind, priceLimit: limit, benchmarkSymbol: input.benchmark.symbol })
      : null;
  const prediction =
    challenger ??
    (indicators && bars.length >= MIN_BARS ? evaluateAt(bars, indicators, bars.length - 1, { horizon, targetKind, priceLimit: limit }) : null);

  return {
    bars,
    indicators,
    prediction,
    predictor: challenger ? 'marketRelative' : 'rules',
    benchmarkSymbol: challenger ? input.benchmark!.symbol : null,
    horizon,
    targetKind,
    preClose: { supported, enabled, inTradingHours: isInTradingHours(now), merge },
  };
}
