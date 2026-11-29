/**
 * Minimal i18n. All user-facing strings live in `locales/*.json`; to add a
 * language, add a JSON file with the same keys and register it in RESOURCES.
 */
import zhCN from './locales/zh-CN.json';

type Messages = typeof zhCN;

type Paths<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${Paths<T[K]>}`;
}[keyof T & string];

export type MessageKey = Paths<Messages>;
export type Locale = 'zh-CN';
export type MessageParams = Record<string, string | number>;

const RESOURCES: Record<Locale, Messages> = { 'zh-CN': zhCN };
export const DEFAULT_LOCALE: Locale = 'zh-CN';

let current: Locale = DEFAULT_LOCALE;

export function setLocale(locale: Locale): void {
  current = locale;
}

export function getLocale(): Locale {
  return current;
}

function lookup(key: string): string | undefined {
  let node: unknown = RESOURCES[current];
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

export function hasMessage(key: string): boolean {
  return lookup(key) !== undefined;
}

export function t(key: MessageKey, params?: MessageParams): string {
  return interpolate(lookup(key) ?? key, params);
}

/** For keys built at runtime (e.g. rule reasons); falls back to `fallback` or the key itself. */
export function tDynamic(key: string, params?: MessageParams, fallback?: MessageKey): string {
  const template = lookup(key) ?? (fallback ? lookup(fallback) : undefined);
  return interpolate(template ?? key, params);
}
