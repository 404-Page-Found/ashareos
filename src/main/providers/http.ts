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
      let response: Response;
      try {
        response = await fetchImpl(url, {
          headers: { 'User-Agent': userAgent, Accept: '*/*' },
          signal: AbortSignal.timeout(timeoutMs),
          credentials: 'omit',
        });
      } catch (error) {
        const name = error instanceof Error ? error.name : '';
        if (name === 'TimeoutError' || name === 'AbortError') throw new ProviderError('timeout', `timed out after ${timeoutMs} ms`);
        throw new ProviderError('offline', error instanceof Error ? error.message : 'network error');
      }
      if (response.url && !isAllowed(response.url)) throw new ProviderError('http', 'redirected to a host outside the allowlist');
      if (!response.ok) throw new ProviderError('http', `HTTP ${response.status}`);
      const buffer = await response.arrayBuffer();
      return new TextDecoder(encoding).decode(buffer);
    },
  };
}
