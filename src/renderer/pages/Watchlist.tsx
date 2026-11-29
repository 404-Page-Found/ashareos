import { useState } from 'react';
import type { FormEvent } from 'react';
import { t, tDynamic } from '../../shared/i18n';
import { MAX_WATCHLIST, WATCHLIST_FULL_ERROR } from '../../shared/ipc';
import { priceDigits } from '../../shared/symbols';
import type { SearchResult } from '../../shared/types';
import { api } from '../api';
import type { AppContext } from '../App';
import { BarsGate, DataStatus, describeErrors, errorMessage, hasBars } from '../components/common';
import { KlineChart } from '../components/KlineChart';
import { changeClass, fmtPct, fmtPrice, fmtTime } from '../format';

type Message = { tone: 'ok' | 'error'; text: string };

export function WatchlistPage({ ctx }: { ctx: AppContext }) {
  const { watchlist, selected, quotes, bars } = ctx;
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<SearchResult | null>(null);
  const [message, setMessage] = useState<Message | null>(null);

  const inList = (symbol: string) => watchlist.some((item) => item.symbol === symbol);

  const onSearch = async (event: FormEvent) => {
    event.preventDefault();
    if (query.trim() === '') return;
    setSearching(true);
    try {
      setResults(await api.invoke('data:search', query));
    } catch {
      setResults({ items: [], errors: [{ provider: 'tencent', kind: 'offline', message: '' }] });
    } finally {
      setSearching(false);
    }
  };

  const add = async (symbol: string, name: string) => {
    try {
      const list = await api.invoke('watchlist:add', symbol, name);
      ctx.setWatchlist(list);
      if (list.some((item) => item.symbol === symbol)) ctx.select(symbol);
    } catch (error) {
      const text = errorMessage(error).includes(WATCHLIST_FULL_ERROR)
        ? t('watchlist.full', { max: MAX_WATCHLIST })
        : t('watchlist.actionFailed', { message: errorMessage(error) });
      setMessage({ tone: 'error', text });
    }
  };

  const remove = async (symbol: string) => {
    try {
      ctx.setWatchlist(await api.invoke('watchlist:remove', symbol));
    } catch (error) {
      setMessage({ tone: 'error', text: t('watchlist.actionFailed', { message: errorMessage(error) }) });
    }
  };

  const importCsv = async () => {
    if (!selected) return;
    try {
      const result = await api.invoke('csv:import', selected.symbol);
      if (result.status === 'cancelled') return;
      if (result.status === 'imported') {
        setMessage({
          tone: 'ok',
          text: t('watchlist.csvImported', { symbol: result.symbol, count: result.imported, skipped: result.skippedCount }),
        });
        ctx.reloadBars();
      } else {
        setMessage({ tone: 'error', text: t('watchlist.csvFailed', { message: result.message ?? t('watchlist.csvNoRows') }) });
      }
    } catch (error) {
      setMessage({ tone: 'error', text: t('watchlist.csvFailed', { message: errorMessage(error) }) });
    }
  };

  return (
    <div className="page two-column">
      <section className="panel" aria-labelledby="watchlist-title">
        <h1 id="watchlist-title">{t('watchlist.title')}</h1>

        <form className="search" role="search" onSubmit={(event) => void onSearch(event)}>
          <input
            type="search"
            value={query}
            aria-label={t('watchlist.searchLabel')}
            placeholder={t('watchlist.searchPlaceholder')}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button type="submit" disabled={searching}>
            {searching ? t('watchlist.searching') : t('watchlist.search')}
          </button>
        </form>

        {results && (
          <div className="search-results">
            {results.errors.length > 0 && (
              <p className="notice warn" role="status">
                {t('watchlist.searchFailed')}
              </p>
            )}
            {results.items.length === 0 && results.errors.length === 0 && <p className="muted">{t('watchlist.noResults')}</p>}
            <ul>
              {results.items.map((item) => (
                <li key={item.symbol}>
                  <span>
                    {item.name} <span className="muted">{item.symbol}</span> <span className="badge">{t(`kind.${item.kind}`)}</span>
                  </span>
                  <button disabled={inList(item.symbol)} onClick={() => void add(item.symbol, item.name)}>
                    {inList(item.symbol) ? t('watchlist.added') : t('watchlist.add')}
                  </button>
                </li>
              ))}
            </ul>
            <button className="link" onClick={() => setResults(null)}>
              {t('app.close')}
            </button>
          </div>
        )}

        {watchlist.length === 0 ? (
          <p className="empty">{t('watchlist.empty')}</p>
        ) : (
          <table className="quotes" data-testid="watchlist-table">
            <thead>
              <tr>
                <th scope="col">{t('watchlist.colName')}</th>
                <th scope="col" className="num">
                  {t('watchlist.colPrice')}
                </th>
                <th scope="col" className="num">
                  {t('watchlist.colChange')}
                </th>
                <th scope="col">{t('watchlist.colSource')}</th>
                <th scope="col">
                  <span className="sr-only">{t('watchlist.remove')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {watchlist.map((item) => {
                const quote = ctx.quoteOf(item.symbol);
                const tone = changeClass(quote?.changePct);
                return (
                  <tr key={item.symbol} className={selected?.symbol === item.symbol ? 'selected' : undefined}>
                    <th scope="row">
                      <button className="row-select" aria-pressed={selected?.symbol === item.symbol} onClick={() => ctx.select(item.symbol)}>
                        <span>{item.name}</span>
                        <span className="muted small">{item.symbol}</span>
                      </button>
                    </th>
                    <td className={`num ${tone}`}>{fmtPrice(quote?.price, priceDigits(item.symbol))}</td>
                    <td className={`num ${tone}`}>{quote && quote.price > 0 ? fmtPct(quote.changePct) : '--'}</td>
                    <td className="small">
                      {quote ? (
                        <>
                          {tDynamic(`provider.${quote.source}`)}
                          {quote.stale && <span className="badge warn">{t('data.stale')}</span>}
                        </>
                      ) : (
                        <span className="muted">{quotes?.missing.includes(item.symbol) ? t('data.quoteMissing') : t('app.loading')}</span>
                      )}
                    </td>
                    <td>
                      <button className="link" aria-label={t('watchlist.removeLabel', { name: item.name })} onClick={() => void remove(item.symbol)}>
                        {t('watchlist.remove')}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {quotes && (
          <p className="muted small">
            {t('watchlist.lastRefresh', { time: fmtTime(quotes.fetchedAt) })} · {t('data.delayedNote')}
          </p>
        )}
        {quotes && quotes.errors.length > 0 && (
          <p className="notice warn" role="status">
            {t('data.sourceErrors', { details: describeErrors(quotes.errors) })}
          </p>
        )}
      </section>

      <section className="panel" aria-labelledby="chart-title">
        <div className="panel-head">
          <h2 id="chart-title">{selected ? t('chart.title', { name: selected.name }) : t('chart.empty')}</h2>
          {selected && <button onClick={() => void importCsv()}>{t('watchlist.importCsv')}</button>}
        </div>
        {message && (
          <p className={`notice ${message.tone === 'ok' ? 'ok' : 'error'}`} role={message.tone === 'ok' ? 'status' : 'alert'}>
            {message.text}
          </p>
        )}
        {hasBars(bars) && selected ? (
          <>
            <KlineChart name={selected.name} bars={bars.result.bars} digits={priceDigits(selected.symbol)} />
            <DataStatus result={bars.result} error={bars.error} />
          </>
        ) : (
          <BarsGate selected={selected} bars={bars} />
        )}
        <p className="muted small">{t('watchlist.csvHint')}</p>
      </section>
    </div>
  );
}
