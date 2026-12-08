import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Smoke test of the built app (run `npm run build` first; `npm run test:e2e` does).
 * The app runs in offline mode against a temporary profile seeded with cached
 * data, so the test needs no network and also covers the offline start-up path.
 */
let app: ElectronApplication;
let page: Page;
let userData: string;

function seedCache(root: string): void {
  const bars = [];
  let close = 3000;
  const day = Date.UTC(2026, 5, 1);
  for (let i = 0; i < 160; i++) {
    const open = close;
    close = open * (1 + 0.004 * Math.sin(i / 7) + 0.001);
    const date = new Date(day + i * 86_400_000).toISOString().slice(0, 10);
    bars.push({ date, open, high: Math.max(open, close) * 1.004, low: Math.min(open, close) * 0.996, close, volume: 1000 + (i % 9) * 80 });
  }
  const last = bars.at(-1)!;
  mkdirSync(join(root, 'cache', 'bars'), { recursive: true });
  writeFileSync(
    join(root, 'cache', 'bars', 'SH000001.json'),
    JSON.stringify({ bars, source: 'eastmoney', fetchedAt: `${last.date}T07:05:00.000Z` }),
  );
  writeFileSync(
    join(root, 'cache', 'quotes.json'),
    JSON.stringify({
      SH000001: {
        symbol: 'SH000001', name: '上证指数', price: last.close, prevClose: last.open, open: last.open, high: last.high, low: last.low,
        volume: last.volume, amount: 0, change: last.close - last.open, changePct: (last.close / last.open - 1) * 100,
        time: `${last.date}T07:00:00.000Z`, source: 'eastmoney', stale: false,
      },
    }),
  );
}

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'ashareos-e2e-'));
  seedCache(userData);
  const args = ['.'];
  // GitHub's Linux runners cannot use the Chromium sandbox without extra setup.
  if (process.env.CI && process.platform === 'linux') args.push('--no-sandbox');
  app = await electron.launch({
    args,
    env: { ...process.env, ASHAREOS_USER_DATA: userData, ASHAREOS_OFFLINE: '1', VITE_DEV_SERVER_URL: '' },
  });
  page = await app.firstWindow();
  await page.waitForSelector('[data-testid="nav-watchlist"]');
});

test.afterAll(async () => {
  await app?.close();
  rmSync(userData, { recursive: true, force: true });
});

test('starts offline with a Chinese UI and cached data', async () => {
  await expect(page).toHaveTitle('AShareOS');
  await expect(page.getByTestId('nav-dashboard')).toHaveText('预测');
  await expect(page.getByText('离线模式')).toBeVisible();

  const table = page.getByTestId('watchlist-table');
  for (const name of ['上证指数', '深证成指', '创业板指', '沪深300', '科创50']) {
    await expect(table.getByText(name, { exact: true })).toBeVisible();
  }
  // Cached quote and bars are shown and labelled as stale.
  await expect(table.getByText('缓存')).toBeVisible();
  await expect(page.locator('.chart svg')).toBeVisible();
  await expect(page.getByText('无法连接数据源')).toBeVisible();
});

test('renderer is isolated from Node and only sees the typed bridge', async () => {
  const exposure = await page.evaluate(() => ({
    require: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
    bridge: Object.keys(window.ashareos).sort(),
  }));
  expect(exposure).toEqual({ require: 'undefined', process: 'undefined', bridge: ['invoke', 'on'] });
  await expect(page.evaluate(() => (window.ashareos.invoke as (channel: string) => Promise<unknown>)('nope'))).rejects.toThrow(/unknown IPC channel/);
});

test('dashboard shows the disclaimer, a prediction, and the pre-close toggle', async () => {
  await page.getByTestId('nav-dashboard').click();
  await expect(page.getByTestId('disclaimer')).toContainText('不构成任何投资建议');
  await expect(page.getByTestId('direction')).toHaveText(/看涨|看跌|中性/);
  await expect(page.getByTestId('target-range')).toBeAttached();
  await expect(page.getByTestId('watch-rail')).toBeVisible();

  const horizon = page.getByTestId('horizon-selector');
  await horizon.getByRole('button', { name: '10 日' }).click();
  await expect(horizon.getByRole('button', { name: '10 日' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('预测未来 10 个交易日')).toBeVisible();

  await page.getByTestId('preclose-toggle').check();
  await expect(page.getByText('预测下一交易日', { exact: true })).toBeVisible();
  await expect(page.getByText(/当前(处于|不在)交易时段/)).toBeVisible();
  await page.getByTestId('preclose-toggle').uncheck();
});

test('search explains what is covered when nothing matches', async () => {
  await page.getByTestId('nav-watchlist').click();
  await page.getByRole('searchbox').fill('AU9999');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  // Offline, the search provider fails; the hint about direct codes is shown instead of a dead end.
  await expect(page.locator('.search-results')).toContainText('搜索服务暂不可用');
  await page.locator('.search-results').getByRole('button', { name: '关闭' }).click();
});

test('indicator details explain every rule', async () => {
  await page.getByTestId('nav-indicators').click();
  const rows = page.getByTestId('rules-table').locator('tbody tr');
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toContainText('均线趋势');
  await expect(rows.last()).toContainText('ATR');
  await expect(page.getByTestId('rules-table')).toContainText('主力资金流');
});

test('backtest reports hit rate, error and drawdown', async () => {
  await page.getByTestId('nav-backtest').click();
  const metrics = page.getByTestId('backtest-metrics');
  for (const label of ['命中率', '平均误差', '策略最大回撤']) {
    await expect(metrics.getByText(label, { exact: true })).toBeVisible();
  }
  await expect(page.getByTestId('disclaimer')).toBeVisible();
});

test('settings persist to disk', async () => {
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('channel-select').selectOption('beta');
  await page.getByRole('button', { name: '下移 腾讯证券' }).click();
  const order = page.getByTestId('provider-order').locator('li');
  await expect(order.first()).toContainText('东方财富');
  // Eastmoney is opt-in.
  const eastmoney = page.getByRole('checkbox', { name: '启用 东方财富' });
  await expect(eastmoney).not.toBeChecked();
  await eastmoney.check();
  await expect(page.getByText('离线模式下不检查更新。')).toBeVisible();

  await expect
    .poll(() => {
      const saved = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'));
      return [saved.update.channel, saved.providerPriority[0], saved.disabledProviders];
    })
    .toEqual(['beta', 'eastmoney', []]);
});
