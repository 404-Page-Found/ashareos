import { useEffect, useMemo, useState } from 'react';
import { analyse } from '../shared/analysis';
import type { Analysis } from '../shared/analysis';
import { t } from '../shared/i18n';
import type { MessageKey } from '../shared/i18n';
import { sanitizeSettings } from '../shared/settings';
import type { AppInfo, DeepPartial, Quote, QuotesResult, Security, Settings } from '../shared/types';
import { api } from './api';
import { priceDigits } from '../shared/symbols';
import { changeClass, fmtPct, fmtPrice } from './format';
import { UpdateBanner } from './components/UpdateBanner';
import { Sparkline, errorMessage } from './components/common';
import { useBars, useBenchmarkBars, useNow, useQuotes, useSparklines, useUpdateStatus } from './hooks';
import type { BarsState } from './hooks';
import { BacktestPage } from './pages/Backtest';
import { DashboardPage } from './pages/Dashboard';
import { IndicatorsPage } from './pages/Indicators';
import { SettingsPage } from './pages/Settings';
import { WatchlistPage } from './pages/Watchlist';

export type PageId = 'watchlist' | 'dashboard' | 'indicators' | 'backtest' | 'settings';

const PAGES: { id: PageId; label: MessageKey }[] = [
  { id: 'watchlist', label: 'nav.watchlist' },
  { id: 'dashboard', label: 'nav.dashboard' },
  { id: 'indicators', label: 'nav.indicators' },
  { id: 'backtest', label: 'nav.backtest' },
  { id: 'settings', label: 'nav.settings' },
];

/** Everything pages need; owned by App so all pages show the same security and data. */
export interface AppContext {
  appInfo: AppInfo;
  settings: Settings;
  updateSettings: (patch: DeepPartial<Settings>) => Promise<void>;
  watchlist: Security[];
  setWatchlist: (list: Security[]) => void;
  selected: Security | null;
  select: (symbol: string) => void;
  quotes: QuotesResult | null;
  quoteOf: (symbol: string) => Quote | undefined;
  bars: BarsState;
  reloadBars: () => void;
  analysis: Analysis | null;
  now: Date;
  navigate: (page: PageId) => void;
}

interface Boot {
  appInfo: AppInfo;
  settings: Settings;
  watchlist: Security[];
}

export function App() {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.invoke('app:info'), api.invoke('settings:get'), api.invoke('watchlist:get')])
      .then(([appInfo, settings, watchlist]) => {
        if (!cancelled) setBoot({ appInfo, settings, watchlist });
      })
      .catch((error: unknown) => {
        if (!cancelled) setBootError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (!boot) {
    return (
      <main className="boot">
        {bootError ? (
          <>
            <p className="notice error" role="alert">
              {t('app.loadFailed', { message: bootError })}
            </p>
            <button
              onClick={() => {
                setBootError(null);
                setAttempt((n) => n + 1);
              }}
            >
              {t('app.retry')}
            </button>
          </>
        ) : (
          <p>{t('app.loading')}</p>
        )}
      </main>
    );
  }
  return <Shell boot={boot} />;
}

function Shell({ boot }: { boot: Boot }) {
  const [page, setPage] = useState<PageId>('watchlist');
  const [settings, setSettings] = useState(boot.settings);
  const [watchlist, setWatchlist] = useState(boot.watchlist);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(boot.watchlist[0]?.symbol ?? null);
  const [barsVersion, setBarsVersion] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const now = useNow();
  const updateStatus = useUpdateStatus();

  const selected = watchlist.find((item) => item.symbol === selectedSymbol) ?? watchlist[0] ?? null;
  const priorityKey = `${settings.providerPriority.join(',')}|${settings.disabledProviders.join(',')}`;
  const symbols = useMemo(() => watchlist.map((item) => item.symbol), [watchlist]);
  const quotes = useQuotes(symbols, settings.refreshSeconds, priorityKey);
  const sparks = useSparklines(symbols, priorityKey);
  const bars = useBars(selected?.symbol ?? null, `${priorityKey}:${barsVersion}`);
  const benchmark = useBenchmarkBars(selected?.symbol ?? null, settings.predictor === 'marketRelative', priorityKey);

  const quoteMap = useMemo(() => new Map((quotes?.quotes ?? []).map((quote) => [quote.symbol, quote])), [quotes]);
  const selectedQuote = selected ? quoteMap.get(selected.symbol) : undefined;

  const analysis = useMemo(() => {
    if (!selected || !bars.result || bars.result.bars.length === 0) return null;
    return analyse({
      symbol: selected.symbol,
      name: selected.name,
      bars: bars.result.bars,
      quote: selectedQuote,
      benchmark: benchmark.symbol && benchmark.bars ? { symbol: benchmark.symbol, bars: benchmark.bars } : null,
      settings,
      now,
    });
  }, [selected, bars.result, selectedQuote, benchmark, settings, now]);

  const context: AppContext = {
    appInfo: boot.appInfo,
    settings,
    // Apply locally first so controls respond immediately, then adopt what the main process saved.
    updateSettings: async (patch) => {
      const previous = settings;
      setSettings((current) => sanitizeSettings(patch, current));
      try {
        setSettings(await api.invoke('settings:update', patch));
        setSaveError(null);
      } catch (error) {
        setSaveError(errorMessage(error));
        setSettings(await api.invoke('settings:get').catch(() => previous));
      }
    },
    watchlist,
    setWatchlist,
    selected,
    select: setSelectedSymbol,
    quotes,
    quoteOf: (symbol) => quoteMap.get(symbol),
    bars,
    reloadBars: () => setBarsVersion((n) => n + 1),
    analysis,
    now,
    navigate: setPage,
  };

  const showRail = page === 'dashboard' || page === 'indicators' || page === 'backtest';
  const digitsOf = (symbol: string) => priceDigits(symbol);

  return (
    <div className="shell">
      <header className="topbar">
        <img className="brand-icon" src="./icon.png" alt="" width={22} height={22} />
        <span className="brand-name">{t('app.name')}</span>
        <nav className="topnav" aria-label={t('nav.label')}>
          {PAGES.map(({ id, label }) => (
            <button
              key={id}
              className={page === id ? 'nav-item active' : 'nav-item'}
              aria-current={page === id ? 'page' : undefined}
              data-testid={`nav-${id}`}
              onClick={() => setPage(id)}
            >
              {t(label)}
            </button>
          ))}
        </nav>
        <span className="brand-tagline">{t('app.tagline')}</span>
      </header>
      <div className={showRail ? 'workspace with-rail' : 'workspace'}>
        {showRail && (
          <aside className="rail" aria-label={t('nav.watchlist')} data-testid="watch-rail">
            <h2 className="rail-title">{t('nav.watchlist')}</h2>
            <ul>
              {watchlist.map((item) => {
                const quote = quoteMap.get(item.symbol);
                const tone = changeClass(quote?.changePct);
                return (
                  <li key={item.symbol}>
                    <button
                      className={selected?.symbol === item.symbol ? 'rail-item active' : 'rail-item'}
                      aria-pressed={selected?.symbol === item.symbol}
                      onClick={() => setSelectedSymbol(item.symbol)}
                    >
                      <span className="rail-name">{item.name}</span>
                      <Sparkline values={sparks.get(item.symbol)} tone={tone} />
                      <span className={`num ${tone}`}>{quote && quote.price > 0 ? fmtPct(quote.changePct) : '--'}</span>
                      <span className="muted small num rail-price">{fmtPrice(quote?.price, digitsOf(item.symbol))}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>
        )}
        <div className="content">
          <UpdateBanner status={updateStatus} />
          {saveError && (
            <p className="notice error" role="alert">
              {t('app.saveFailed', { message: saveError })}
            </p>
          )}
          <main>
            {page === 'watchlist' && <WatchlistPage ctx={context} />}
            {page === 'dashboard' && <DashboardPage ctx={context} />}
            {page === 'indicators' && <IndicatorsPage ctx={context} />}
            {page === 'backtest' && <BacktestPage ctx={context} />}
            {page === 'settings' && <SettingsPage ctx={context} updateStatus={updateStatus} />}
          </main>
        </div>
      </div>
      <footer className="statusbar">
        {boot.appInfo.offlineMode && <span className="badge warn">{t('app.offlineMode')}</span>}
        <span>{t('app.disclaimerShort')}</span>
        {page !== 'dashboard' && (
          <button className="link" onClick={() => setPage('dashboard')}>
            {t('disclaimer.title')}
          </button>
        )}
        <span className="statusbar-end">v{boot.appInfo.version}</span>
      </footer>
    </div>
  );
}
