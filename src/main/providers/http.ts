import { ProviderError } from './types';
import type { HttpClient } from './types';

/** Hosts the app is allowed to contact for market data (including redirects). */
export const ALLOWED_HOST_SUFFIXES = ['.eastmoney.com', '.gtimg.cn'] as const;

const isAllowed = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && ALLOWED_HOST_SUFFIXES.some((suffix) => parsed.hostname.endsWith(suffix));
  } catch {
    return false;
  }
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

export interface HttpClientOptions {
  /** When true every request fails immediately with an `offline` error. */
  offline?: boolean;
  timeoutMs?: number;
  userAgent: string;
  fetchImpl?: typeof fetch;
}

/**
 * Minimal GET client for the data providers. It identifies the app honestly
 * in the User-Agent, sends no cookies or spoofed browser headers, and refuses
 * hosts outside the allowlist.
 */
export function createHttpClient(options: HttpClientOptions): HttpClient {
  const { offline = false, timeoutMs = 8000, userAgent, fetchImpl = fetch } = options;
  return {
    async getText(url, { encoding = 'utf-8' } = {}) {
      if (offline) throw new ProviderError('offline', 'offline mode');
      if (!isAllowed(url)) throw new ProviderError('unsupported', `host not allowed: ${url}`);
      const signal = AbortSignal.timeout(timeoutMs);
      const headers = { 'User-Agent': userAgent, Accept: '*/*' };
      try {
        // Redirects are followed by hand so every destination is checked before it is requested.
        let current = url;
        let response = await fetchImpl(current, { headers, signal, credentials: 'omit', redirect: 'manual' });
        for (let hops = 0; REDIRECT_STATUSES.has(response.status) && response.headers.get('location'); hops++) {
          const location = response.headers.get('location')!;
          await response.body?.cancel().catch(() => {});
          if (hops >= MAX_REDIRECTS) throw new ProviderError('http', 'too many redirects');
          current = resolveLocation(location, current);
          if (!isAllowed(current)) throw new ProviderError('http', 'redirected to a host outside the allowlist');
          response = await fetchImpl(current, { headers, signal, credentials: 'omit', redirect: 'manual' });
        }
        if (!response.ok) throw new ProviderError('http', `HTTP ${response.status}`);
        return new TextDecoder(encoding).decode(await response.arrayBuffer());
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        const name = error instanceof Error ? error.name : '';
        if (name === 'TimeoutError' || name === 'AbortError') throw new ProviderError('timeout', `timed out after ${timeoutMs} ms`);
        throw new ProviderError('offline', error instanceof Error ? error.message : 'network error');
      }
    },
  };
}

function resolveLocation(location: string, base: string): string {
  try {
    return new URL(location, base).toString();
  } catch {
    throw new ProviderError('http', 'invalid redirect location');
  }
}
