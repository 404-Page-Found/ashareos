import { DEFAULT_PRE_CLOSE_END, DEFAULT_PRE_CLOSE_START, parseHHmm } from './preclose';
import type { ProviderId, Settings } from './types';

export const HORIZON_OPTIONS = [1, 3, 5, 10, 20] as const;
export const ALL_PROVIDERS: readonly ProviderId[] = ['eastmoney', 'tencent', 'csv'];
export const MIN_REFRESH_SECONDS = 5;
export const MAX_REFRESH_SECONDS = 300;

/**
 * Eastmoney is off by default: its data hosts publish a robots.txt that disallows all automated
 * access, so using it is an explicit opt-in by the user (see README, 数据来源).
 */
export const DEFAULT_SETTINGS: Settings = {
  providerPriority: ['tencent', 'eastmoney', 'csv'],
  disabledProviders: ['eastmoney'],
  horizon: 5,
  preClose: {
    enabled: false,
    start: DEFAULT_PRE_CLOSE_START,
    end: DEFAULT_PRE_CLOSE_END,
    target: 'nextClose',
  },
  theme: 'system',
  update: { channel: 'latest', autoCheck: true },
  refreshSeconds: 15,
};

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

/**
 * Build valid settings from untrusted input (a settings file or an IPC
 * payload), falling back to `base` for anything missing or malformed.
 */
export function sanitizeSettings(input: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const raw = isObject(input) ? input : {};

  // Keep the user's order, drop unknown/duplicate ids, then append any provider not mentioned.
  const listed = Array.isArray(raw.providerPriority) ? raw.providerPriority : base.providerPriority;
  const priority: ProviderId[] = [];
  for (const id of [...listed, ...ALL_PROVIDERS]) {
    if (ALL_PROVIDERS.includes(id as ProviderId) && !priority.includes(id as ProviderId)) priority.push(id as ProviderId);
  }

  const disabledRaw = Array.isArray(raw.disabledProviders) ? raw.disabledProviders : base.disabledProviders;
  const disabled = ALL_PROVIDERS.filter((id) => disabledRaw.includes(id));

  const pre = isObject(raw.preClose) ? raw.preClose : {};
  let start = typeof pre.start === 'string' && parseHHmm(pre.start) !== null ? pre.start : base.preClose.start;
  let end = typeof pre.end === 'string' && parseHHmm(pre.end) !== null ? pre.end : base.preClose.end;
  if (parseHHmm(start)! > parseHHmm(end)!) {
    start = base.preClose.start;
    end = base.preClose.end;
  }

  const update = isObject(raw.update) ? raw.update : {};
  const refresh = typeof raw.refreshSeconds === 'number' && Number.isFinite(raw.refreshSeconds) ? raw.refreshSeconds : base.refreshSeconds;

  return {
    providerPriority: priority,
    disabledProviders: disabled,
    horizon: oneOf(raw.horizon, HORIZON_OPTIONS, base.horizon),
    preClose: {
      enabled: typeof pre.enabled === 'boolean' ? pre.enabled : base.preClose.enabled,
      start,
      end,
      target: oneOf(pre.target, ['nextClose', 'nextRange'] as const, base.preClose.target),
    },
    theme: oneOf(raw.theme, ['system', 'light', 'dark'] as const, base.theme),
    update: {
      channel: oneOf(update.channel, ['latest', 'beta'] as const, base.update.channel),
      autoCheck: typeof update.autoCheck === 'boolean' ? update.autoCheck : base.update.autoCheck,
    },
    refreshSeconds: Math.round(Math.min(MAX_REFRESH_SECONDS, Math.max(MIN_REFRESH_SECONDS, refresh))),
  };
}
