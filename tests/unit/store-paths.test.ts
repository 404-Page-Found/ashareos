import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JsonStore } from '../../src/main/store';

describe('JsonStore path handling', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'store-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('rejects symbols that are not plain file-name tokens', () => {
    const store = new JsonStore(root);
    expect(() => store.removeCsvBars('../../evil')).not.toThrow();
    expect(store.loadBars('../../evil')).toBeNull();
    expect(readdirSync(root)).toEqual([]);
  });

  it('round-trips bars for a valid symbol inside the root', () => {
    const store = new JsonStore(root);
    const bar = { date: '2026-01-02', open: 1, high: 2, low: 1, close: 2, volume: 10 };
    store.saveCsvBars('SH600000', [bar] as never);
    expect(store.listCsvSymbols()).toContain('SH600000');
    store.removeCsvBars('SH600000');
    expect(store.listCsvSymbols()).not.toContain('SH600000');
  });
});
