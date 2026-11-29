import { useEffect, useState } from 'react';
import type { BarsResult, QuotesResult, UpdateStatus } from '../shared/types';
import { api } from './api';

const BARS_REFRESH_MS = 5 * 60_000;
const CLOCK_TICK_MS = 20_000;

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Poll quotes for `symbols`. `refreshKey` forces a refetch when it changes. */
export function useQuotes(symbols: readonly string[], refreshSeconds: number, refreshKey: string): QuotesResult | null {
  const key = symbols.join(',');
  const [state, setState] = useState<{ key: string; result: QuotesResult } | null>(null);

  useEffect(() => {
    if (key === '') return;
    let cancelled = false;
    let pending = false;
    const load = () => {
      if (pending) return;
      pending = true;
      api
        .invoke('data:quotes', key.split(','))
        .then((result) => {
          if (!cancelled) setState({ key, result });
        })
        .catch(() => {
          // Keep the previous quotes; the main process reports source failures inside the result.
        })
        .finally(() => {
          pending = false;
        });
    };
    load();
    const timer = setInterval(load, refreshSeconds * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [key, refreshSeconds, refreshKey]);

  return key === '' || state?.key !== key ? null : state.result;
}

export interface BarsState {
  result: BarsResult | null;
  loading: boolean;
  error: string | null;
}

export function useBars(symbol: string | null, refreshKey: string): BarsState {
  const [state, setState] = useState<{ symbol: string; result: BarsResult | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!symbol) return;
    let cancelled = false;
    const load = () => {
      api
        .invoke('data:bars', symbol)
        .then((result) => {
          if (!cancelled) setState({ symbol, result, error: null });
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setState((previous) => ({
              symbol,
              result: previous?.symbol === symbol ? previous.result : null,
              error: errorMessage(error),
            }));
          }
        });
    };
    load();
    const timer = setInterval(load, BARS_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [symbol, refreshKey]);

  const current = symbol !== null && state?.symbol === symbol ? state : null;
  return { result: current?.result ?? null, error: current?.error ?? null, loading: symbol !== null && current === null };
}

/** Current time, refreshed often enough to track the pre-close window. */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function useUpdateStatus(): UpdateStatus {
  const [status, setStatus] = useState<UpdateStatus>({ state: 'idle' });
  useEffect(() => {
    let cancelled = false;
    const unsubscribe = api.on('update:status', setStatus);
    api
      .invoke('update:status')
      .then((initial) => {
        if (!cancelled) setStatus((current) => (current.state === 'idle' ? initial : current));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);
  return status;
}
