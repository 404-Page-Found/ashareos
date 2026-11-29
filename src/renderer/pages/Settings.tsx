import { useEffect, useState } from 'react';
import { t, tDynamic } from '../../shared/i18n';
import type { ExternalLink } from '../../shared/ipc';
import { parseHHmm } from '../../shared/preclose';
import { HORIZON_OPTIONS, MAX_REFRESH_SECONDS, MIN_REFRESH_SECONDS } from '../../shared/settings';
import type { PreCloseTarget, ProviderId, ThemeSetting, UpdateChannel, UpdateStatus } from '../../shared/types';
import { api } from '../api';
import type { AppContext } from '../App';
import { updateStatusText } from '../components/UpdateBanner';

const LINKS: { id: ExternalLink; label: 'settings.repo' | 'settings.releases' | 'settings.issues' | 'settings.site' }[] = [
  { id: 'site', label: 'settings.site' },
  { id: 'repo', label: 'settings.repo' },
  { id: 'releases', label: 'settings.releases' },
  { id: 'issues', label: 'settings.issues' },
];

export function SettingsPage({ ctx, updateStatus }: { ctx: AppContext; updateStatus: UpdateStatus }) {
  const { settings, updateSettings } = ctx;
  const [csvSymbols, setCsvSymbols] = useState<string[]>([]);
  const [csvError, setCsvError] = useState<string | null>(null);
  // Time and number inputs are edited as drafts and saved only when valid.
  const [start, setStart] = useState(settings.preClose.start);
  const [end, setEnd] = useState(settings.preClose.end);
  const [refresh, setRefresh] = useState(String(settings.refreshSeconds));
  const windowValid = (parseHHmm(start) ?? Infinity) <= (parseHHmm(end) ?? -Infinity);

  useEffect(() => {
    let cancelled = false;
    api
      .invoke('csv:list')
      .then((list) => {
        if (!cancelled) setCsvSymbols(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const move = (index: number, delta: -1 | 1) => {
    const order = settings.providerPriority.slice();
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target] as ProviderId, order[index] as ProviderId];
    void updateSettings({ providerPriority: order });
  };

  const toggleProvider = (id: ProviderId, enabled: boolean) => {
    const disabled = settings.disabledProviders.filter((item) => item !== id);
    if (!enabled) disabled.push(id);
    void updateSettings({ disabledProviders: disabled });
  };

  const saveWindow = (nextStart: string, nextEnd: string) => {
    setStart(nextStart);
    setEnd(nextEnd);
    const from = parseHHmm(nextStart);
    const to = parseHHmm(nextEnd);
    if (from !== null && to !== null && from <= to) void updateSettings({ preClose: { start: nextStart, end: nextEnd } });
  };

  const saveRefresh = () => {
    const value = refresh.trim() === '' ? NaN : Number(refresh);
    if (!Number.isFinite(value)) {
      setRefresh(String(settings.refreshSeconds));
      return;
    }
    const clamped = Math.round(Math.min(MAX_REFRESH_SECONDS, Math.max(MIN_REFRESH_SECONDS, value)));
    setRefresh(String(clamped));
    void updateSettings({ refreshSeconds: clamped });
  };

  const removeCsv = async (symbol: string) => {
    setCsvError(null);
    try {
      setCsvSymbols(await api.invoke('csv:remove', symbol));
      ctx.reloadBars();
    } catch {
      // The list is kept so the user still sees the symbol and can retry.
      setCsvError(symbol);
    }
  };

  const updateBusy = updateStatus.state === 'checking' || updateStatus.state === 'downloading' || updateStatus.state === 'disabled';

  return (
    <div className="page narrow">
      <h1>{t('settings.title')}</h1>

      <section className="panel" aria-labelledby="set-providers">
        <h2 id="set-providers">{t('settings.providers')}</h2>
        <p className="muted small">{t('settings.providersHint')}</p>
        <ol className="provider-order" data-testid="provider-order">
          {settings.providerPriority.map((id, index) => {
            const name = tDynamic(`provider.${id}`);
            return (
              <li key={id}>
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={!settings.disabledProviders.includes(id)}
                    aria-label={t('settings.providerEnable', { name })}
                    onChange={(event) => toggleProvider(id, event.target.checked)}
                  />
                  <span>{name}</span>
                </label>
                <span className="row-actions">
                  <button disabled={index === 0} aria-label={t('settings.moveUp', { name })} onClick={() => move(index, -1)}>
                    ↑
                  </button>
                  <button
                    disabled={index === settings.providerPriority.length - 1}
                    aria-label={t('settings.moveDown', { name })}
                    onClick={() => move(index, 1)}
                  >
                    ↓
                  </button>
                </span>
              </li>
            );
          })}
        </ol>
        <p className="notice warn" role="note">
          {t('settings.eastmoneyNote')}
        </p>
        <label className="field inline">
          <span>{t('settings.refresh')}</span>
          <input
            type="number"
            min={MIN_REFRESH_SECONDS}
            max={MAX_REFRESH_SECONDS}
            value={refresh}
            onChange={(event) => setRefresh(event.target.value)}
            onBlur={saveRefresh}
          />
        </label>
        <p className="muted small">{t('settings.refreshHint', { min: MIN_REFRESH_SECONDS, max: MAX_REFRESH_SECONDS })}</p>
      </section>

      <section className="panel" aria-labelledby="set-horizon">
        <h2 id="set-horizon">{t('settings.horizon')}</h2>
        <div className="segmented">
          {HORIZON_OPTIONS.map((n) => (
            <button
              key={n}
              className={settings.horizon === n ? 'active' : undefined}
              aria-pressed={settings.horizon === n}
              onClick={() => void updateSettings({ horizon: n })}
            >
              {t('dashboard.horizonOption', { n })}
            </button>
          ))}
        </div>
      </section>

      <section className="panel" aria-labelledby="set-preclose">
        <h2 id="set-preclose">{t('settings.preClose')}</h2>
        <p className="muted small">{t('settings.preCloseHint')}</p>
        <label className="toggle">
          <input
            type="checkbox"
            checked={settings.preClose.enabled}
            onChange={(event) => void updateSettings({ preClose: { enabled: event.target.checked } })}
          />
          <span>{t('settings.preCloseEnable')}</span>
        </label>
        <div className="field-row">
          <label className="field inline">
            <span>{t('settings.preCloseStart')}</span>
            <input type="time" value={start} aria-invalid={!windowValid} onChange={(event) => saveWindow(event.target.value, end)} />
          </label>
          <label className="field inline">
            <span>{t('settings.preCloseEnd')}</span>
            <input type="time" value={end} aria-invalid={!windowValid} onChange={(event) => saveWindow(start, event.target.value)} />
          </label>
        </div>
        {!windowValid && (
          <p className="notice error" role="alert">
            {t('settings.preCloseInvalid')}
          </p>
        )}
        <label className="field inline">
          <span>{t('settings.preCloseTarget')}</span>
          <select
            value={settings.preClose.target}
            onChange={(event) => void updateSettings({ preClose: { target: event.target.value as PreCloseTarget } })}
          >
            <option value="nextClose">{t('settings.targetNextClose')}</option>
            <option value="nextRange">{t('settings.targetNextRange')}</option>
          </select>
        </label>
      </section>

      <section className="panel" aria-labelledby="set-theme">
        <h2 id="set-theme">{t('settings.theme')}</h2>
        <select
          aria-labelledby="set-theme"
          value={settings.theme}
          data-testid="theme-select"
          onChange={(event) => void updateSettings({ theme: event.target.value as ThemeSetting })}
        >
          <option value="system">{t('settings.themeSystem')}</option>
          <option value="light">{t('settings.themeLight')}</option>
          <option value="dark">{t('settings.themeDark')}</option>
        </select>
      </section>

      <section className="panel" aria-labelledby="set-update">
        <h2 id="set-update">{t('settings.update')}</h2>
        <label className="field inline">
          <span>{t('settings.updateChannel')}</span>
          <select
            value={settings.update.channel}
            data-testid="channel-select"
            onChange={(event) => void updateSettings({ update: { channel: event.target.value as UpdateChannel } })}
          >
            <option value="latest">{t('settings.channelLatest')}</option>
            <option value="beta">{t('settings.channelBeta')}</option>
          </select>
        </label>
        <label className="toggle">
          <input
            type="checkbox"
            checked={settings.update.autoCheck}
            onChange={(event) => void updateSettings({ update: { autoCheck: event.target.checked } })}
          />
          <span>{t('settings.autoCheck')}</span>
        </label>
        <div className="field-row">
          <button disabled={updateBusy} onClick={() => void api.invoke('update:check')}>
            {t('settings.checkNow')}
          </button>
          <span className="muted" role="status">
            {updateStatusText(updateStatus)}
          </span>
        </div>
      </section>

      <section className="panel" aria-labelledby="set-csv">
        <h2 id="set-csv">{t('settings.csv')}</h2>
        {csvError && (
          <p className="notice error" role="alert">
            {t('settings.csvRemoveFailed', { symbol: csvError })}{' '}
            <button onClick={() => void removeCsv(csvError)}>{t('settings.csvRetry')}</button>
          </p>
        )}
        {csvSymbols.length === 0 ? (
          <p className="muted">{t('settings.csvEmpty')}</p>
        ) : (
          <ul className="provider-order">
            {csvSymbols.map((symbol) => (
              <li key={symbol}>
                <span>{symbol}</span>
                <button aria-label={t('settings.csvRemoveLabel', { symbol })} onClick={() => void removeCsv(symbol)}>
                  {t('settings.csvRemove')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-labelledby="set-about">
        <h2 id="set-about">{t('settings.about')}</h2>
        <p>
          {t('app.name')} · {t('settings.version', { version: ctx.appInfo.version })} · {t('settings.license')}
        </p>
        <div className="field-row">
          {LINKS.map(({ id, label }) => (
            <button key={id} className="link" onClick={() => void api.invoke('app:openExternal', id)}>
              {t(label)}
            </button>
          ))}
        </div>
        <p className="muted small">{t('disclaimer.body')}</p>
      </section>
    </div>
  );
}
