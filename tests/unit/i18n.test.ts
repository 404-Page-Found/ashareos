import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hasMessage, t, tDynamic } from '../../src/shared/i18n';
import { RULE_WEIGHTS } from '../../src/shared/rules/engine';

describe('i18n', () => {
  it('interpolates parameters and leaves unknown placeholders intact', () => {
    expect(t('dashboard.horizonOption', { n: 5 })).toBe('5 日');
    expect(t('dashboard.horizonOption')).toBe('{n} 日');
  });

  it('falls back for unknown dynamic keys', () => {
    expect(tDynamic('rule.reason.nope.nope', {}, 'rule.reason.insufficient')).toBe(t('rule.reason.insufficient'));
    expect(tDynamic('nope')).toBe('nope');
  });

  it('has a Chinese explanation for every reason the rule engine can emit', () => {
    const source = readFileSync('src/shared/rules/engine.ts', 'utf8');
    const reasons = [...source.matchAll(/result\([^;]*?'([a-zA-Z]+\.[a-zA-Z0-9]+)'/g)].map((m) => m[1]!);
    expect(reasons.length).toBeGreaterThan(30);
    expect(reasons.filter((reason) => !hasMessage(`rule.reason.${reason}`))).toEqual([]);
    expect(hasMessage('rule.reason.insufficient')).toBe(true);
  });

  it('names every rule', () => {
    expect(Object.keys(RULE_WEIGHTS).filter((id) => !hasMessage(`rule.name.${id}`))).toEqual([]);
  });
});
