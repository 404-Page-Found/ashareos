import { describe, expect, it } from 'vitest';
import { isCnMarketHoliday, isCnTradingDay } from '../../src/shared/calendar';
import { parseCsvBars } from '../../src/shared/csv';
import { completedBars, isInTradingHours, liveCutoffDate, mergeLiveBar, toChinaTime, tradingMinutesElapsed, wallTimeToInstant } from '../../src/shared/preclose';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../src/shared/settings';
import { isAShare, isValidSymbol, kindOf, normalizeSymbol, priceDigits, priceLimit } from '../../src/shared/symbols';
import type { Bar, Quote } from '../../src/shared/types';

describe('China time and realtime mode', () => {
  // 2026-11-27 is a Friday; 06:45 UTC is 14:45 in China.
  const friday = toChinaTime(new Date('2026-11-27T06:45:00Z'));

  it('converts instants to China date, minutes and weekday', () => {
    expect(friday).toEqual({ date: '2026-11-27', minutes: 14 * 60 + 45, weekday: 5 });
    expect(toChinaTime(new Date('2026-11-27T17:00:00Z'))).toMatchObject({ date: '2026-11-28', minutes: 60, weekday: 6 });
  });

  it('is inside trading hours on weekday mornings and afternoons, not at lunch or on weekends', () => {
    expect(isInTradingHours(friday)).toBe(true);
    expect(isInTradingHours({ ...friday, minutes: 570 })).toBe(true);
    expect(isInTradingHours({ ...friday, minutes: 689 })).toBe(true);
    expect(isInTradingHours({ ...friday, minutes: 690 })).toBe(false);
    expect(isInTradingHours({ ...friday, minutes: 720 })).toBe(false);
    expect(isInTradingHours({ ...friday, minutes: 780 })).toBe(true);
    expect(isInTradingHours({ ...friday, minutes: 899 })).toBe(true);
    expect(isInTradingHours({ ...friday, minutes: 900 })).toBe(false);
    expect(isInTradingHours({ ...friday, minutes: 569 })).toBe(false);
    expect(isInTradingHours({ ...friday, weekday: 6 })).toBe(false);
    expect(isInTradingHours({ ...friday, weekday: 0 })).toBe(false);
  });
  it('counts trading minutes across the lunch break', () => {
    const at = (h: number, m: number) => tradingMinutesElapsed(h * 60 + m);
    expect([at(9, 0), at(9, 30), at(10, 30), at(11, 30), at(12, 15), at(13, 0), at(14, 30), at(15, 0), at(18, 0)]).toEqual([
      0, 0, 60, 120, 120, 120, 210, 240, 240,
    ]);
  });

  it('converts wall times to instants, using the offset in force at that instant', () => {
    expect(wallTimeToInstant({ year: 2026, month: 11, day: 27, hour: 14, minute: 30, second: 0 }, 'Asia/Shanghai').toISOString()).toBe(
      '2026-11-27T06:30:00.000Z',
    );
    // 03:30 on the spring-forward day in New York is already EDT (UTC−4).
    expect(wallTimeToInstant({ year: 2026, month: 3, day: 8, hour: 3, minute: 30, second: 0 }, 'America/New_York').toISOString()).toBe(
      '2026-03-08T07:30:00.000Z',
    );
  });

  it('rejects impossible wall times instead of rolling them over', () => {
    expect(Number.isNaN(wallTimeToInstant({ year: 2026, month: 2, day: 30, hour: 14, minute: 30, second: 0 }, 'Asia/Shanghai').getTime())).toBe(true);
  });
});

describe('mergeLiveBar', () => {
  const bars: Bar[] = [
    { date: '2026-11-25', open: 10, high: 11, low: 9, close: 10, volume: 1000 },
    { date: '2026-11-26', open: 10, high: 12, low: 10, close: 11, volume: 1200 },
  ];
  const quote = (time: string, patch: Partial<Quote> = {}): Quote => ({
    symbol: 'SH600000', name: 'x', price: 11.5, prevClose: 11, open: 11.1, high: 11.8, low: 11, volume: 700, amount: 7000,
    change: 0.5, changePct: 4.55, time, source: 'eastmoney', stale: false, ...patch,
  });
  const duringFriday = new Date('2026-11-27T14:50:00+08:00');

  it('appends a provisional bar with volume scaled to a full session', () => {
    const merged = mergeLiveBar(bars, quote('2026-11-27T14:30:00+08:00'), duringFriday);
    expect(merged.provisional).toBe(true);
    expect(merged.volumeScale).toBeCloseTo(240 / 210, 12);
    expect(merged.bars).toHaveLength(3);
    expect(merged.bars[2]).toMatchObject({ date: '2026-11-27', open: 11.1, high: 11.8, low: 11, close: 11.5 });
    expect(merged.bars[2]!.volume).toBeCloseTo(800, 9);
    expect(bars).toHaveLength(2);
  });

  it('never replaces a completed bar, even one for the same date', () => {
    const merged = mergeLiveBar(bars, quote('2026-11-26T14:45:00+08:00'), new Date('2026-11-26T14:50:00+08:00'));
    expect(merged.bars).toEqual(bars);
    expect(merged.provisional).toBe(false);
  });

  it('uses a quote from the opening minute unscaled, without dividing by zero', () => {
    const merged = mergeLiveBar(bars, quote('2026-11-27T09:30:20+08:00'), new Date('2026-11-27T09:31:00+08:00'));
    expect(merged.provisional).toBe(true);
    expect(merged.volumeScale).toBe(1);
    expect(merged.bars[2]!.volume).toBe(700);
  });

  it('keeps historical OHLC when a closing quote lacks open, high and low', () => {
    const merged = mergeLiveBar(bars, quote('2026-11-26T15:00:03+08:00', { price: 11.9, open: 0, high: 0, low: 0 }), new Date('2026-11-26T15:01:00+08:00'));
    expect(merged.bars[1]).toMatchObject({ date: '2026-11-26', open: 10, high: 12, low: 10, close: 11.9 });
  });

  it('replaces a same-day bar fetched before the close with the closing quote', () => {
    const merged = mergeLiveBar(bars, quote('2026-11-26T15:00:03+08:00', { price: 11.9 }), new Date('2026-11-26T15:01:00+08:00'));
    expect(merged).toMatchObject({ provisional: true, volumeScale: 1 });
    expect(merged.bars).toHaveLength(2);
    expect(merged.bars[1]).toMatchObject({ date: '2026-11-26', close: 11.9 });
    expect(bars[1]!.close).toBe(11);
  });

  it('ignores quotes that are older, pre-open, missing, priceless or stale', () => {
    for (const q of [
      quote('2026-11-25T14:45:00+08:00'),
      quote('2026-11-27T09:15:00+08:00'),
      quote('2026-11-27T14:45:00+08:00', { price: 0 }),
      quote('2026-11-27T14:45:00+08:00', { stale: true }),
      quote('not a date'),
      undefined,
    ]) {
      expect(mergeLiveBar(bars, q, duringFriday).bars).toEqual(bars);
    }
  });

  it('ignores a Friday quote on Saturday, since it is not today’s session', () => {
    const saturday = new Date('2026-11-28T10:00:00+08:00');
    expect(mergeLiveBar(bars, quote('2026-11-27T14:45:00+08:00'), saturday).bars).toEqual(bars);
  });

  it('leaves the series unchanged for a quote dated on a market holiday', () => {
    // 2026-10-01 (Thursday) is a published 国庆节 closure.
    const holidayNow = new Date('2026-10-01T14:30:00+08:00');
    expect(isCnTradingDay('2026-10-01')).toBe(false);
    expect(mergeLiveBar(bars, quote('2026-10-01T14:30:00+08:00'), holidayNow).bars).toEqual(bars);
  });

  it('does not append a live bar to history that is long out of date', () => {
    const december = new Date('2026-12-11T14:50:00+08:00');
    expect(mergeLiveBar(bars, quote('2026-12-11T14:45:00+08:00'), december).bars).toHaveLength(3);
    expect(mergeLiveBar(bars, quote('2026-12-12T14:45:00+08:00'), new Date('2026-12-12T14:50:00+08:00')).bars).toEqual(bars);
  });
});

describe('completedBars', () => {
  const bars: Bar[] = [
    { date: '2026-11-26', open: 10, high: 12, low: 10, close: 11, volume: 1200 },
    { date: '2026-11-27', open: 11, high: 12, low: 11, close: 12, volume: 300 },
  ];

  const at = (symbol: string, iso: string) => completedBars(bars, liveCutoffDate(symbol, new Date(iso)));

  it('drops today’s bar while the session is still open', () => {
    expect(at('SH600519', '2026-11-27T14:59:00+08:00')).toEqual(bars.slice(0, 1));
  });

  it('keeps it from the close onwards and on later days', () => {
    expect(at('SH600519', '2026-11-27T15:00:00+08:00')).toEqual(bars);
    expect(at('SH600519', '2026-11-28T10:00:00+08:00')).toEqual(bars);
  });

  it('uses each market’s own clock and closing time', () => {
    // 15:30 in China: Shanghai has closed, Hong Kong (16:00) has not.
    expect(at('HK00700', '2026-11-27T15:30:00+08:00')).toEqual(bars.slice(0, 1));
    expect(at('HK00700', '2026-11-27T16:00:00+08:00')).toEqual(bars);
    // New York: 15:59 on the 27th is already the 28th in China.
    expect(liveCutoffDate('USAAPL.OQ', new Date('2026-11-27T15:59:00-05:00'))).toBe('2026-11-27');
    expect(at('USAAPL.OQ', '2026-11-27T16:00:00-05:00')).toEqual(bars);
  });

  it('treats today and later as unfinished for markets with unknown hours', () => {
    const withNight = [...bars, { ...bars[1]!, date: '2026-11-30' }];
    const sunday = liveCutoffDate('EM118.AU9999', new Date('2026-11-29T12:00:00+08:00'));
    expect(sunday).toBe('2026-11-29');
    expect(completedBars(withNight, sunday)).toEqual(bars);
    expect(completedBars(bars, liveCutoffDate('EM118.AU9999', new Date('2026-11-27T23:00:00+08:00')))).toEqual(bars.slice(0, 1));
  });
});

describe('parseCsvBars', () => {
  it('reads a headerless file in the default column order', () => {
    const { bars, skipped } = parseCsvBars('2024-01-03,10,11,9,10.5,1000\n2024-01-02,9,10,8,10,900,12345\n');
    expect(skipped).toEqual([]);
    expect(bars.map((b) => b.date)).toEqual(['2024-01-02', '2024-01-03']);
    expect(bars[0]).toEqual({ date: '2024-01-02', open: 9, high: 10, low: 8, close: 10, volume: 900, amount: 12345 });
    expect(bars[1]).not.toHaveProperty('amount');
  });

  it('maps Chinese headers in any order and accepts a BOM and compact dates', () => {
    const { bars } = parseCsvBars('\uFEFF日期,收盘,开盘,最高,最低,成交量\r\n20240102,10,9,10,8,900\r\n2024/1/3,10.5,10,11,9,1000\r\n');
    expect(bars).toEqual([
      { date: '2024-01-02', open: 9, high: 10, low: 8, close: 10, volume: 900 },
      { date: '2024-01-03', open: 10, high: 11, low: 9, close: 10.5, volume: 1000 },
    ]);
  });

  it('skips and reports bad rows', () => {
    const { bars, skipped } = parseCsvBars(
      ['date,open,high,low,close,volume', '2024-02-30,1,1,1,1,1', '2024-01-02,a,1,1,1,1', '2024-01-03,10,9,8,10,5', '2024-01-04,10,11,9,10,5'].join('\n'),
    );
    expect(bars).toHaveLength(1);
    expect(skipped).toEqual([
      { line: 2, reason: 'invalid date' },
      { line: 3, reason: 'non-numeric value' },
      { line: 4, reason: 'inconsistent OHLCV values' },
    ]);
  });

  it('rejects a header that lacks required columns', () => {
    const { bars, skipped } = parseCsvBars('date,close\n2024-01-02,10\n');
    expect(bars).toEqual([]);
    expect(skipped[0]!.reason).toContain('open');
  });

  it('lets the last duplicate of a date win', () => {
    const { bars } = parseCsvBars('2024-01-02,9,10,8,10,900\n2024-01-02,9,10,8,9.5,950\n');
    expect(bars).toHaveLength(1);
    expect(bars[0]!.close).toBe(9.5);
  });

  it('keeps the header mapping when a non-header line comes before it', () => {
    const { bars, skipped } = parseCsvBars('note: exported today\nclose,date,open,high,low,volume\n10,2024-01-02,9,10,8,900\n');
    expect(bars).toEqual([{ date: '2024-01-02', open: 9, high: 10, low: 8, close: 10, volume: 900 }]);
    expect(skipped).toEqual([{ line: 1, reason: 'before header' }]);
  });

  it('takes the delimiter from the header when a preamble line has none', () => {
    const { bars, skipped } = parseCsvBars('note: exported today\nclose;date;open;high;low;volume\n10;2024-01-02;9;10;8;900\n');
    expect(bars).toEqual([{ date: '2024-01-02', open: 9, high: 10, low: 8, close: 10, volume: 900 }]);
    expect(skipped).toEqual([{ line: 1, reason: 'before header' }]);
  });

  it('splits quoted fields that contain thousands separators', () => {
    const { bars, skipped } = parseCsvBars('date,open,high,low,close,volume,amount\n2024-01-02,"1,000.5","1,010","990","1,005","12,000","1,234,567"\n');
    expect(skipped).toEqual([]);
    expect(bars[0]).toEqual({ date: '2024-01-02', open: 1000.5, high: 1010, low: 990, close: 1005, volume: 12000, amount: 1234567 });
  });

  it('keeps quoted thousands separators intact when the file is semicolon-delimited', () => {
    const { bars, skipped } = parseCsvBars('date;open;high;low;close;volume\n2024-01-02;"1,000";1010;990;1005;12000\n');
    expect(skipped).toEqual([]);
    expect(bars[0]).toMatchObject({ date: '2024-01-02', open: 1000, high: 1010, low: 990, close: 1005, volume: 12000 });
  });

  it('keeps the first data row when a later malformed row contains a column alias', () => {
    const { bars, skipped } = parseCsvBars('2024-01-02,9,10,8,10,900\n2024-01-03,open,11,9,10,1000\n');
    expect(bars).toEqual([{ date: '2024-01-02', open: 9, high: 10, low: 8, close: 10, volume: 900 }]);
    expect(skipped).toEqual([{ line: 2, reason: 'non-numeric value' }]);
  });
});

describe('sanitizeSettings', () => {
  it('returns defaults for junk input, with Eastmoney switched off until the user opts in', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('nope')).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.disabledProviders).toEqual(['eastmoney']);
    expect(sanitizeSettings({ disabledProviders: [] }).disabledProviders).toEqual([]);
  });

  it('applies a partial patch on top of the current settings', () => {
    const current = { ...DEFAULT_SETTINGS, horizon: 10, theme: 'dark' as const };
    const next = sanitizeSettings({ preClose: { enabled: true, target: 'nextRange' } }, current);
    expect(next.horizon).toBe(10);
    expect(next.theme).toBe('dark');
    expect(next.preClose).toEqual({ enabled: true, target: 'nextRange' });
  });

  it('drops the retired pre-close window fields from saved settings', () => {
    const next = sanitizeSettings({ preClose: { enabled: true, start: '14:40', end: '15:00' } });
    expect(next.preClose).toEqual({ enabled: true, target: 'nextClose' });
  });

  it('rejects invalid values', () => {
    const next = sanitizeSettings({
      horizon: 7,
      theme: 'neon',
      refreshSeconds: 1,
      update: { channel: 'nightly' },
      preClose: { target: 'x' },
      providerPriority: ['tencent', 'evil', 'tencent'],
      disabledProviders: ['csv', 'evil', 'csv'],
    });
    expect(next.disabledProviders).toEqual(['csv']);
    expect(next.horizon).toBe(DEFAULT_SETTINGS.horizon);
    expect(next.theme).toBe('system');
    expect(next.refreshSeconds).toBe(5);
    expect(next.update.channel).toBe('latest');
    expect(next.preClose).toEqual(DEFAULT_SETTINGS.preClose);
    expect(next.providerPriority).toEqual(['tencent', 'eastmoney', 'csv']);
  });
});

describe('symbols', () => {
  it('normalises common input formats', () => {
    expect(normalizeSymbol('600519')).toBe('SH600519');
    expect(normalizeSymbol('sz000001')).toBe('SZ000001');
    expect(normalizeSymbol('300750.SZ')).toBe('SZ300750');
    expect(normalizeSymbol('sh.000001')).toBe('SH000001');
    expect(normalizeSymbol('1234')).toBeNull();
    expect(normalizeSymbol('AAPL')).toBeNull();
  });

  it('accepts symbols of other markets and rejects malformed ones', () => {
    for (const ok of ['SH510300', 'HK00700', 'HKHSI', 'USAAPL.OQ', 'USBRK.B.N', 'US.DJI', 'EM118.AU9999', 'EM113.aum', 'EM106.BRK_B']) {
      expect(isValidSymbol(ok)).toBe(true);
    }
    for (const bad of ['AU9999', 'SH60051', 'hk00700', 'US', 'USAAPL.', 'US..DJI', 'EM118.', 'EM118./x', 'EM118.AU9999/../x', 'US' + 'A'.repeat(30), 42, null]) {
      expect(isValidSymbol(bad)).toBe(false);
    }
    expect([isAShare('BJ920002'), isAShare('HK00700'), isAShare('EM118.AU9999')]).toEqual([true, false, false]);
    expect([isAShare('SH600519'), isAShare('SZ000001'), isAShare('SH900901'), isAShare('SZ200011')]).toEqual([true, true, false, false]);
  });

  it('normalises codes of other markets', () => {
    expect(normalizeSymbol('510300')).toBe('SH510300');
    expect(normalizeSymbol('159915')).toBe('SZ159915');
    expect(normalizeSymbol('00700')).toBe('HK00700');
    expect(normalizeSymbol('700.hk')).toBe('HK00700');
    expect(normalizeSymbol('0700.hk')).toBe('HK00700');
    expect(normalizeSymbol('usaapl.oq')).toBe('USAAPL.OQ');
    expect(normalizeSymbol('118.AU9999')).toBe('EM118.AU9999');
    expect(normalizeSymbol('em113.aum')).toBe('EM113.aum');
    expect(normalizeSymbol('AU9999')).toBeNull();
  });

  it('classifies and formats by market', () => {
    expect(['SH510300', 'SZ159915', 'SH113050', 'HK00700', 'HKHSI', 'USAAPL.OQ', 'US.DJI', 'EM118.AU9999', 'EM100.HSI'].map(kindOf)).toEqual([
      'fund', 'fund', 'other', 'stock', 'index', 'stock', 'index', 'other', 'index',
    ]);
    expect(['SH600519', 'SH000001', 'SH510300', 'HK00700', 'EM118.AU9999'].map(priceDigits)).toEqual([2, 2, 3, 3, 3]);
    expect(['SH510300', 'HK00700', 'USAAPL.OQ', 'EM118.AU9999'].map((s) => priceLimit(s))).toEqual([null, null, null, null]);
  });

  it('tells indices from stocks by market prefix', () => {
    expect(kindOf('SH000001')).toBe('index');
    expect(kindOf('SZ000001')).toBe('stock');
    expect(kindOf('SZ399006')).toBe('index');
  });

  it('knows board price limits', () => {
    expect(priceLimit('SH600519')).toBe(0.1);
    expect(priceLimit('SH688981')).toBe(0.2);
    expect(priceLimit('SZ300750')).toBe(0.2);
    expect(priceLimit('SZ000004', '*ST国华')).toBe(0.05);
    expect(priceLimit('SH000300')).toBeNull();
  });
});

describe('trading calendar', () => {
  it('knows the published 2026 exchange holidays', () => {
    expect(isCnTradingDay('2026-02-17')).toBe(false); // 春节
    expect(isCnTradingDay('2026-10-01')).toBe(false); // 国庆节
    expect(isCnTradingDay('2026-05-04')).toBe(false); // 劳动节
    expect(isCnTradingDay('2026-03-02')).toBe(true); // ordinary Monday
    expect(isCnTradingDay('2026-03-07')).toBe(false); // Saturday
    expect(isCnMarketHoliday('2026-02-17')).toBe(true);
    expect(isCnMarketHoliday('2026-03-02')).toBe(false);
  });

  it('rejects malformed and normalized dates', () => {
    expect(isCnTradingDay('not-a-date')).toBe(false);
    expect(isCnTradingDay('2026-02-30')).toBe(false); // normalizes to March, not a valid input
    expect(isCnTradingDay('2026-3-2')).toBe(false); // not zero-padded
  });

  it('keeps the market closed on holidays even inside auction hours', () => {
    // 2026-10-01 is a Thursday in the National Day closure.
    const holiday = toChinaTime(new Date('2026-10-01T02:00:00Z'));
    expect(holiday.weekday).toBe(4);
    expect(isInTradingHours({ ...holiday, minutes: 600 })).toBe(false);
  });
});
