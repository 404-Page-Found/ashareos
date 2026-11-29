/**
 * Turns raw data (daily bars + latest quote) and settings into the inputs and
 * outputs shown on the prediction and indicator screens.
 */
import { completedBars, isInPreCloseWindow, mergeLiveBar, toChinaTime } from './preclose';
import type { LiveMerge } from './preclose';
import { MIN_BARS, computeIndicators, evaluateAt } from './rules/engine';
import type { IndicatorSet, Prediction, TargetKind } from './rules/engine';
import { priceLimit } from './symbols';
import type { Bar, Quote, Settings } from './types';

export interface AnalysisInput {
  symbol: string;
  name: string;
  bars: readonly Bar[];
  quote: Quote | undefined;
  settings: Pick<Settings, 'horizon' | 'preClose'>;
  now: Date;
}

export interface Analysis {
  /** The bars the prediction was computed from. */
  bars: Bar[];
  indicators: IndicatorSet | null;
  prediction: Prediction | null;
  horizon: number;
  targetKind: TargetKind;
  preClose: {
    enabled: boolean;
    inWindow: boolean;
    /** Null when pre-close mode is off. */
    merge: LiveMerge | null;
  };
}

/**
 * Standard mode: completed sessions only, configured horizon, closing-price target.
 * Pre-close mode: the latest quote stands in for today's close and the
 * prediction is for the next session (horizon 1) with the configured target.
 */
export function analyse(input: AnalysisInput): Analysis {
  const { settings } = input;
  const now = toChinaTime(input.now);
  const completed = completedBars(input.bars, now);
  const enabled = settings.preClose.enabled;
  const merge = enabled ? mergeLiveBar(completed, input.quote) : null;
  const bars = merge ? merge.bars : completed;
  const horizon = enabled ? 1 : settings.horizon;
  const targetKind: TargetKind = enabled && settings.preClose.target === 'nextRange' ? 'range' : 'close';

  const indicators = bars.length > 0 ? computeIndicators(bars) : null;
  const prediction =
    indicators && bars.length >= MIN_BARS
      ? evaluateAt(bars, indicators, bars.length - 1, { horizon, targetKind, priceLimit: priceLimit(input.symbol, input.name) })
      : null;

  return {
    bars,
    indicators,
    prediction,
    horizon,
    targetKind,
    preClose: { enabled, inWindow: isInPreCloseWindow(now, settings.preClose.start, settings.preClose.end), merge },
  };
}
