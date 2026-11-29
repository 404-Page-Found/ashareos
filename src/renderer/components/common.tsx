import { t, tDynamic } from '../../shared/i18n';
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
export function DataStatus({ result }: { result: BarsResult }) {
  return (
    <div className="data-status">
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
 * Returns null when bars are available and the page should render normally.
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
  return null;
}

export function hasBars(bars: BarsState): bars is BarsState & { result: BarsResult } {
  return !bars.loading && !bars.error && bars.result !== null && bars.result.bars.length > 0;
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
