import { t, tDynamic } from '../../shared/i18n';
import { MIN_BARS } from '../../shared/rules/engine';
import type { BarsResult, ProviderFailure, Security } from '../../shared/types';
import { fmtTime } from '../format';
import type { BarsState } from '../hooks';

export function Disclaimer() {
  return (
    <aside className="disclaimer" role="note" data-testid="disclaimer">
      <strong>{t('disclaimer.title')}</strong>
      <p>{t('disclaimer.body')}</p>
    </aside>
  );
}

export function describeErrors(errors: ProviderFailure[]): string {
  return errors
    .map((e) =>
      t('data.errorItem', {
        provider: tDynamic(`provider.${e.provider}`),
        kind: tDynamic(`providerError.${e.kind}`),
      }),
    )
    .join('、');
}

/** Where the bars came from, how old they are, and what went wrong. */
export function DataStatus({ result, error }: { result: BarsResult; error?: string | null }) {
  return (
    <div className="data-status">
      {error && (
        <p className="notice error" role="alert">
          {t('app.loadFailed', { message: error })}
        </p>
      )}
      {result.source && (
        <span>
          {t('data.source', { name: tDynamic(`provider.${result.source}`) })} · {t('data.updatedAt', { time: fmtTime(result.fetchedAt) })}
        </span>
      )}
      {result.stale && (
        <p className="notice warn" role="status">
          {t('data.staleNotice', { time: fmtTime(result.fetchedAt) })}
        </p>
      )}
      {result.errors.length > 0 && <p className="muted small">{t('data.sourceErrors', { details: describeErrors(result.errors) })}</p>}
    </div>
  );
}

/**
 * Shared loading / error / empty handling for pages that need daily bars.
 * Always renders a notice, so pages that get usable bars but no analysis (e.g. all bars are today's unfinished session) are never blank.
 */
export function BarsGate({ selected, bars }: { selected: Security | null; bars: BarsState }) {
  if (!selected) return <p className="empty">{t('data.noSymbol')}</p>;
  if (bars.loading) return <p className="empty">{t('app.loading')}</p>;
  if (bars.error) {
    return (
      <p className="notice error" role="alert">
        {t('app.loadFailed', { message: bars.error })}
      </p>
    );
  }
  if (!bars.result || bars.result.bars.length === 0) {
    return (
      <div>
        <p className="empty">{t(bars.result && bars.result.errors.length === 0 ? 'data.noProvider' : 'data.noData')}</p>
        {bars.result && bars.result.errors.length > 0 && (
          <p className="notice error" role="alert">
            {t('data.sourceErrors', { details: describeErrors(bars.result.errors) })}
          </p>
        )}
      </div>
    );
  }
  return (
    <p className="notice warn" role="status">
      {t('dashboard.notEnoughBars', { min: MIN_BARS, count: bars.result.bars.length })}
    </p>
  );
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function hasBars(bars: BarsState): bars is BarsState & { result: BarsResult } {
  return !bars.loading && bars.result !== null && bars.result.bars.length > 0;
}

interface PickerProps {
  watchlist: Security[];
  selected: Security | null;
  onSelect: (symbol: string) => void;
}

export function SecurityPicker({ watchlist, selected, onSelect }: PickerProps) {
  return (
    <label className="field">
      <span>{t('dashboard.security')}</span>
      <select value={selected?.symbol ?? ''} onChange={(event) => onSelect(event.target.value)} disabled={watchlist.length === 0}>
        {watchlist.map((item) => (
          <option key={item.symbol} value={item.symbol}>
            {item.name}（{item.symbol}）
          </option>
        ))}
      </select>
    </label>
  );
}

/** Tiny close-price line. Red when the last close is at or above the first, green otherwise (A-share convention). */
export function Sparkline({ values }: { values: readonly number[] | undefined }) {
  if (!values || values.length < 2) return <span className="spark" aria-hidden="true" />;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const points = values.map((v, i) => `${((i / (values.length - 1)) * 70).toFixed(1)},${(22 - ((v - lo) / span) * 20).toFixed(1)}`).join(' ');
  const rising = values[values.length - 1]! >= values[0]!;
  return (
    <svg className={rising ? 'spark up' : 'spark down'} viewBox="0 0 70 24" aria-hidden="true">
      <polyline points={points} />
    </svg>
  );
}
