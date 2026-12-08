import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '../../src/main/store';
import { createCsvProvider } from '../../src/main/providers/csvProvider';
import { BARS_TTL_MS, DataService, QUOTE_TTL_MS } from '../../src/main/providers/dataService';
import type { DataCacheStore, StoredBars } from '../../src/main/providers/dataService';
import { fromSecId, parseEastmoneyBars, parseEastmoneyFlow, parseEastmoneyQuotes, parseEastmoneySearch, toSecId } from '../../src/main/providers/eastmoney';
import { createHttpClient } from '../../src/main/providers/http';
import { RateLimiter, TtlCache } from '../../src/main/providers/limits';
import { createTencentProvider, parseTencentBars, parseTencentQuotes, parseTencentSearch, toTencentQuoteCode } from '../../src/main/providers/tencent';
import { ProviderError } from '../../src/main/providers/types';
import type { DataProvider } from '../../src/main/providers/types';
import type { Bar, ProviderId, Quote } from '../../src/shared/types';

// Fixtures are trimmed copies of real responses.
const EM_QUOTES =
  '{"rc":0,"data":{"total":2,"diff":[{"f2":1472.36,"f3":0.23,"f4":3.36,"f5":39808,"f6":5849112431.0,"f12":"600519","f13":1,"f14":"贵州茅台","f15":1481.41,"f16":1452.99,"f17":1469.99,"f18":1469.0,"f124":1795767114},{"f2":12.23,"f3":-1.77,"f4":-0.22,"f5":2122408,"f6":2605535116.6,"f12":"000001","f13":0,"f14":"平安银行","f15":12.47,"f16":12.13,"f17":12.45,"f18":12.45,"f124":1795764852}]}}';
const EM_BARS =
  '{"rc":0,"data":{"code":"600519","klines":["2026-11-26,1470.00,1469.00,1473.00,1456.00,32408,4747727455.00","2026-11-27,1469.99,1472.36,1481.41,1452.99,39808,5849112431.00"]}}';
const TX_QUOTES =
  'v_sh600519="1~贵州茅台~600519~1472.36~1469.00~1469.99~39808~22287~17521~1472.32~1~1472.31~2~1472.30~2~1472.26~19~1472.25~7~1472.36~2~1473.00~6~1473.03~2~1473.60~3~1473.68~2~~20261127161454~3.36~0.23~1481.41~1452.99~1472.36/39808/5849112431~39808~584911~0.32~22.40~~";\nv_sz399006="51~创业板指~399006~2443.96~2189.82~2202.82~237230124~0~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~~20261127161427~254.14~11.61~2444.60~2199.23~2443.96/237230124/544049677156~237230124~54404968~4.37~42.60~~";\n';
const TX_BARS_STOCK =
  '{"code":0,"data":{"sh600519":{"qfqday":[["2026-11-26","1470.000","1469.000","1473.000","1456.000","32408.000"],["2026-11-27","1469.990","1472.360","1481.410","1452.990","39808.000"]]}}}';
const TX_BARS_INDEX = '{"code":0,"data":{"sh000001":{"day":[["2026-11-27","3482.380","3606.490","3610.720","3467.410","634626966.000"]]}}}';
const TX_SEARCH =
  'v_hint="sh~000001~\\u4e0a\\u8bc1\\u6307\\u6570~szzs~ZS^sz~000001~\\u5e73\\u5b89\\u94f6\\u884c~payh~GP-A^jj~000001~\\u534e\\u590f\\u6210\\u957f\\u6df7\\u5408~hxczhh~KJ^hk~01833~\\u5e73\\u5b89\\u597d\\u533b\\u751f~pahys~GP"';

describe('Eastmoney parsers', () => {
  it('maps markets to secids', () => {
    expect(toSecId('SH600519')).toBe('1.600519');
    expect(toSecId('SZ000001')).toBe('0.000001');
    expect(toSecId('BJ430047')).toBe('0.430047');
  });

  it('maps other markets to quote ids and back', () => {
    const pairs: [string, string][] = [
      ['HK00700', '116.00700'], ['USAAPL.OQ', '105.AAPL'], ['USBRK.B.N', '106.BRK_B'], ['USSPY.AM', '107.SPY'],
      ['EM118.AU9999', '118.AU9999'], ['EM113.aum', '113.aum'], ['SH510300', '1.510300'], ['BJ920002', '0.920002'],
    ];
    for (const [symbol, secId] of pairs) {
      expect(toSecId(symbol)).toBe(secId);
      expect(fromSecId(secId)).toBe(symbol);
    }
    expect(toSecId('HKHSI')).toBe('100.HSI');
    expect(toSecId('US.DJI')).toBeNull();
    expect(toSecId('USTCEHY.PS')).toBeNull();
    expect(fromSecId('nonsense')).toBeNull();
  });

  it('parses search results of any market', () => {
    const text =
      '{"QuotationCodeTable":{"Data":[{"Code":"AU9999","Name":"黄金9999","QuoteID":"118.AU9999","SecurityTypeName":"现货"},{"Code":"600519","Name":"贵州茅台","QuoteID":"1.600519"},{"Code":"x","Name":"无代码","QuoteID":""}],"Status":0}}';
    expect(parseEastmoneySearch(text)).toEqual([
      { symbol: 'EM118.AU9999', name: '黄金9999', kind: 'other' },
      { symbol: 'SH600519', name: '贵州茅台', kind: 'stock' },
    ]);
    expect(parseEastmoneySearch('{"QuotationCodeTable":{"Data":null}}')).toEqual([]);
  });

  it('parses quotes for non-numeric codes', () => {
    const text = '{"data":{"diff":[{"f2":782.0,"f3":-0.26,"f4":-2.0,"f5":3940,"f6":30688862.0,"f12":"AU9999","f13":118,"f14":"黄金9999","f15":787.5,"f16":775.0,"f17":785.0,"f18":784.0,"f124":1795804197}]}}';
    expect(parseEastmoneyQuotes(text, ['EM118.AU9999', 'US.DJI'])).toMatchObject([{ symbol: 'EM118.AU9999', name: '黄金9999', price: 782 }]);
  });

  it('parses quotes and maps them back to the requested symbols', () => {
    const quotes = parseEastmoneyQuotes(EM_QUOTES, ['SZ000001', 'SH600519']);
    expect(quotes.map((q) => q.symbol)).toEqual(['SH600519', 'SZ000001']);
    expect(quotes[0]).toEqual({
      symbol: 'SH600519', name: '贵州茅台', price: 1472.36, change: 3.36, changePct: 0.23, volume: 39808, amount: 5849112431,
      high: 1481.41, low: 1452.99, open: 1469.99, prevClose: 1469, time: '2026-11-27T08:11:54.000Z', source: 'eastmoney', stale: false,
    });
  });

  it('does not confuse the SH index 000001 with the SZ stock 000001', () => {
    expect(parseEastmoneyQuotes(EM_QUOTES, ['SH000001'])).toEqual([]);
    expect(parseEastmoneyQuotes('{"data":{"diff":[{"f12":"600519","f13":1,"f14":"x","f124":1700000000,"f2":0}]}}', ['SH600519'])).toEqual([]);
  });

  it('parses bars, reordering open/close/high/low', () => {
    expect(parseEastmoneyBars(EM_BARS)[1]).toEqual({
      date: '2026-11-27', open: 1469.99, close: 1472.36, high: 1481.41, low: 1452.99, volume: 39808, amount: 5849112431,
    });
  });

  it('throws typed errors on junk and empty payloads', () => {
    expect(() => parseEastmoneyQuotes('<html>', [])).toThrowError(expect.objectContaining({ kind: 'parse' }));
    expect(() => parseEastmoneyQuotes('{"data":null}', [])).toThrowError(expect.objectContaining({ kind: 'empty' }));
    expect(() => parseEastmoneyBars('{"data":null}')).toThrowError(expect.objectContaining({ kind: 'empty' }));
  });
});

describe('Tencent parsers', () => {
  it('parses quotes with China-time timestamps and exact amount', () => {
    const quotes = parseTencentQuotes(TX_QUOTES, ['SH600519', 'SZ399006']);
    expect(quotes).toHaveLength(2);
    expect(quotes[0]).toEqual({
      symbol: 'SH600519', name: '贵州茅台', price: 1472.36, prevClose: 1469, open: 1469.99, volume: 39808, change: 3.36, changePct: 0.23,
      high: 1481.41, low: 1452.99, amount: 5849112431, time: '2026-11-27T08:14:54.000Z', source: 'tencent', stale: false,
    });
    expect(quotes[1]).toMatchObject({ symbol: 'SZ399006', name: '创业板指', changePct: 11.61 });
  });

  it('ignores symbols that were not requested and malformed lines', () => {
    expect(parseTencentQuotes(TX_QUOTES, ['SH600000'])).toEqual([]);
    expect(parseTencentQuotes('v_sh600519="1~x~600519";', ['SH600519'])).toEqual([]);
  });

  it('emits one quote per requested symbol sharing a quote code, and skips non-positive prices', () => {
    const fields = new Array<string>(38).fill('0');
    fields[1] = '苹果';
    fields[3] = '358.54';
    fields[30] = '2026-11-27 13:00:01';
    const text = `v_usAAPL="${fields.join('~')}";`;
    expect(parseTencentQuotes(text, ['USAAPL.OQ', 'USAAPL.N']).map((q) => [q.symbol, q.price])).toEqual([
      ['USAAPL.OQ', 358.54],
      ['USAAPL.N', 358.54],
    ]);
    fields[3] = '0';
    expect(parseTencentQuotes(`v_usAAPL="${fields.join('~')}";`, ['USAAPL.OQ'])).toEqual([]);
  });

  it('uses the exact yuan turnover for B-shares as well as A-shares', () => {
    const fields = new Array<string>(38).fill('0');
    fields[1] = 'B股';
    fields[3] = '1.5';
    fields[30] = '20261127150003';
    fields[35] = '1.5/1000/150000';
    fields[37] = '15';
    const [quote] = parseTencentQuotes(`v_sz200011="${fields.join('~')}";`, ['SZ200011']);
    expect(quote?.amount).toBe(150000);
  });

  it('parses stock (qfqday) and index (day) bars', () => {
    expect(parseTencentBars(TX_BARS_STOCK, 'SH600519')[0]).toEqual({
      date: '2026-11-26', open: 1470, close: 1469, high: 1473, low: 1456, volume: 32408,
    });
    expect(parseTencentBars(TX_BARS_INDEX, 'SH000001')).toHaveLength(1);
    expect(() => parseTencentBars(TX_BARS_INDEX, 'SH600519')).toThrowError(expect.objectContaining({ kind: 'empty' }));
  });

  it('parses Hong Kong and US quotes with their own clocks and amount field', () => {
    // Head and fields 30–37 are from real responses; the order-book fields in between are zeroed.
    const line = (head: string, tail: string) => `${head}~${new Array(23).fill('0').join('~')}~${tail}`;
    const text = [
      `v_hk00700="${line('100~腾讯控股~00700~352.000~341.000~340.000~35593034.0', '2026/11/27 16:09:04~11.000~3.23~353.400~339.600~352.000~35593034.0~12403560872.650')}";`,
      `v_usAAPL="${line('200~苹果~AAPL.OQ~358.54~355.58~358.21~22683910', '2026-11-27 13:00:01~2.96~0.83~359.50~355.64~USD~22683910~8121644199')}";`,
      `v_us.DJI="${line('200~道琼斯~.DJI~50774.94~50182.95~50458.86~365405114', '2026-11-27 13:38:45~591.99~1.18~50830.19~50398.29~USD~365405114~18511153086536')}";`,
    ].join('\n');
    expect(['USAAPL.OQ', 'USBRK.B.N', 'US.DJI', 'HK00700', 'EM118.AU9999'].map(toTencentQuoteCode)).toEqual(['usAAPL', 'usBRK.B', 'us.DJI', 'hk00700', null]);
    const quotes = parseTencentQuotes(text, ['HK00700', 'USAAPL.OQ', 'US.DJI']);
    expect(quotes.map((q) => [q.symbol, q.price, q.changePct, q.amount, q.time])).toEqual([
      ['HK00700', 352, 3.23, 12403560872.65, '2026-11-27T08:09:04.000Z'],
      ['USAAPL.OQ', 358.54, 0.83, 8121644199, '2026-11-27T18:00:01.000Z'],
      ['US.DJI', 50774.94, 1.18, 18511153086536, '2026-11-27T18:38:45.000Z'],
    ]);
  });

  it('reads US bars under the suffixed key and ignores extra row fields', () => {
    const text = '{"code":0,"data":{"usAAPL.OQ":{"qfqday":[["2026-11-27","358.21","358.54","359.50","355.64","22683910.00",{},"0.39"]]}}}';
    expect(parseTencentBars(text, 'USAAPL.OQ')).toEqual([{ date: '2026-11-27', open: 358.21, close: 358.54, high: 359.5, low: 355.64, volume: 22683910 }]);
  });

  it('keeps exchange-listed results of every market and drops open-end funds', () => {
    expect(parseTencentSearch(TX_SEARCH)).toEqual([
      { symbol: 'SH000001', name: '上证指数', kind: 'index' },
      { symbol: 'SZ000001', name: '平安银行', kind: 'stock' },
      { symbol: 'HK01833', name: '平安好医生', kind: 'stock' },
    ]);
    expect(parseTencentSearch('v_hint="us~aapl.oq~\\u82f9\\u679c~pg~GP^sh~510300~ETF~x~ETF"')).toEqual([
      { symbol: 'USAAPL.OQ', name: '苹果', kind: 'stock' },
      { symbol: 'SH510300', name: 'ETF', kind: 'fund' },
    ]);
    expect(parseTencentSearch('v_hint="N";')).toEqual([]);
  });
});

describe('RateLimiter', () => {
  it('spaces task starts by the minimum interval in order', async () => {
    let time = 1000;
    const sleeps: number[] = [];
    const limiter = new RateLimiter(200, {
      now: () => time,
      sleep: async (ms) => {
        sleeps.push(ms);
        time += ms;
      },
    });
    const starts: number[] = [];
    const results = await Promise.all([1, 2, 3].map((n) => limiter.schedule(async () => (starts.push(time), n))));
    expect(results).toEqual([1, 2, 3]);
    expect(starts).toEqual([1000, 1200, 1400]);
    expect(sleeps).toEqual([200, 200]);
  });

  it('keeps going after a failed task', async () => {
    const limiter = new RateLimiter(0);
    await expect(limiter.schedule(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(limiter.schedule(async () => 'ok')).resolves.toBe('ok');
  });
});

describe('TtlCache', () => {
  it('expires entries after the TTL', () => {
    let time = 0;
    const cache = new TtlCache<string>(100, () => time);
    cache.set('a', 'x');
    time = 99;
    expect(cache.get('a')).toBe('x');
    time = 100;
    expect(cache.get('a')).toBeUndefined();
  });

  it('drops expired entries when new ones are set, so the map stays bounded', () => {
    let time = 0;
    const cache = new TtlCache<string>(100, () => time);
    cache.set('a', 'x');
    time = 100;
    cache.set('b', 'y');
    expect(cache['entries'].size).toBe(1);
    expect(cache.get('b')).toBe('y');
  });
});

describe('CSV provider', () => {
  const bar = (date: string, close: number) => ({ date, open: 1, high: 2, low: 0.5, close, volume: 100 });

  it('marks imported quotes stale and reports no change when there is no previous bar', async () => {
    const single = createCsvProvider(() => [bar('2020-01-02', 1.5)]);
    expect((await single.fetchQuotes(['SH600519']))[0]).toMatchObject({ price: 1.5, prevClose: 0, change: 0, changePct: 0, stale: true });
    const pair = createCsvProvider(() => [bar('2020-01-02', 1), bar('2020-01-03', 2)]);
    expect((await pair.fetchQuotes(['SH600519']))[0]).toMatchObject({ change: 1, changePct: 100, stale: true });
  });
});

describe('JsonStore CSV bars', () => {
  const symbol = 'SH600519';
  const row = (date: string, close = 10) => ({ date, open: 9, high: Math.max(10, close), low: 8, close, volume: 900 });

  const withStore = (test: (store: JsonStore, dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'ashareos-csv-'));
    try {
      test(new JsonStore(dir), dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  const writeCsv = (dir: string, content: unknown) => {
    mkdirSync(join(dir, 'csv'), { recursive: true });
    writeFileSync(join(dir, 'csv', `${symbol}.json`), JSON.stringify(content), 'utf8');
  };

  it('keeps valid bars from a mixed file, sorted with the last duplicate date winning', () => {
    withStore((store, dir) => {
      writeCsv(dir, [row('2024-01-03'), { ...row('2024-01-02'), close: 1, high: 1 }, row('2024-01-02', 10.5), { ...row('2024-01-04'), open: -1 }]);
      expect(store.loadCsvBars(symbol)).toEqual([row('2024-01-02', 10.5), row('2024-01-03')]);
    });
  });

  it('rejects impossible calendar dates', () => {
    withStore((store, dir) => {
      writeCsv(dir, [row('2024-02-31'), row('2024-02-29')]);
      expect(store.loadCsvBars(symbol)).toEqual([row('2024-02-29')]);
    });
  });

  it('returns null when no stored bar is usable', () => {
    withStore((store, dir) => {
      writeCsv(dir, [{ date: '2024-01-02', open: 'x' }]);
      expect(store.loadCsvBars(symbol)).toBeNull();
    });
  });
});

describe('http client', () => {
  const userAgent = 'test';

  it('fails fast in offline mode without calling fetch', async () => {
    const fetchImpl = vi.fn();
    const http = createHttpClient({ offline: true, userAgent, fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(http.getText('https://qt.gtimg.cn/q=sh600519')).rejects.toMatchObject({ kind: 'offline' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses hosts outside the allowlist and plain http', async () => {
    const fetchImpl = vi.fn();
    const http = createHttpClient({ userAgent, fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(http.getText('https://example.com/x')).rejects.toMatchObject({ kind: 'unsupported' });
    await expect(http.getText('http://qt.gtimg.cn/q=sh600519')).rejects.toMatchObject({ kind: 'unsupported' });
    await expect(http.getText('https://evilgtimg.cn/')).rejects.toMatchObject({ kind: 'unsupported' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('maps HTTP errors, network errors and decodes GBK', async () => {
    const respond = (response: Response | Error) =>
      createHttpClient({ userAgent, fetchImpl: (async () => { if (response instanceof Error) throw response; return response; }) as typeof fetch });
    await expect(respond(new Response('', { status: 503 })).getText('https://qt.gtimg.cn/')).rejects.toMatchObject({ kind: 'http' });
    await expect(respond(new TypeError('fetch failed')).getText('https://qt.gtimg.cn/')).rejects.toMatchObject({ kind: 'offline' });
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    await expect(respond(timeout).getText('https://qt.gtimg.cn/')).rejects.toMatchObject({ kind: 'timeout' });
    // "茅台" in GBK
    const gbk = new Uint8Array([0xc3, 0xa9, 0xcc, 0xa8]);
    await expect(respond(new Response(gbk)).getText('https://qt.gtimg.cn/', { encoding: 'gbk' })).resolves.toBe('茅台');
  });

  it('follows redirects hop by hop and refuses a redirect outside the allowlist before requesting it', async () => {
    const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
    const fetchImpl = vi.fn().mockResolvedValueOnce(redirect('https://push2delay.eastmoney.com/api')).mockResolvedValueOnce(new Response('ok'));
    const http = createHttpClient({ userAgent, fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(http.getText('https://push2.eastmoney.com/x')).resolves.toBe('ok');
    expect(fetchImpl).toHaveBeenLastCalledWith('https://push2delay.eastmoney.com/api', expect.objectContaining({ redirect: 'manual' }));

    const outside = vi.fn().mockResolvedValueOnce(redirect('https://example.com/steal'));
    const blocked = createHttpClient({ userAgent, fetchImpl: outside as unknown as typeof fetch });
    await expect(blocked.getText('https://push2.eastmoney.com/x')).rejects.toMatchObject({ kind: 'http' });
    expect(outside).toHaveBeenCalledTimes(1);
  });

  it('cancels the body of a redirect it does not read before following it', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const redirect = { ok: false, status: 302, headers: new Headers({ location: 'https://push2delay.eastmoney.com/api' }), body: { cancel } } as unknown as Response;
    const fetchImpl = vi.fn().mockResolvedValueOnce(redirect).mockResolvedValueOnce(new Response('ok'));
    const http = createHttpClient({ userAgent, fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(http.getText('https://push2.eastmoney.com/x')).resolves.toBe('ok');
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('keeps timeouts and dropped connections while reading the body', async () => {
    const body = (error: Error) => ({ ok: true, status: 200, headers: new Headers(), arrayBuffer: () => Promise.reject(error) }) as unknown as Response;
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    const http = (response: Response) => createHttpClient({ userAgent, fetchImpl: (async () => response) as typeof fetch });
    await expect(http(body(timeout)).getText('https://qt.gtimg.cn/')).rejects.toMatchObject({ kind: 'timeout' });
    await expect(http(body(new TypeError('terminated'))).getText('https://qt.gtimg.cn/')).rejects.toMatchObject({ kind: 'offline' });
  });
});

describe('DataService', () => {
  const quote = (symbol: string, source: ProviderId, price = 10): Quote => ({
    symbol, name: symbol, price, prevClose: 10, open: 10, high: 10, low: 10, volume: 1, amount: 1, change: 0, changePct: 0,
    time: '2026-11-27T07:00:00.000Z', source, stale: false,
  });
  const bar = (date: string): Bar => ({ date, open: 1, high: 1, low: 1, close: 1, volume: 1 });

  function memoryStore(initial: { quotes?: Record<string, Quote>; bars?: Record<string, StoredBars> } = {}) {
    const state = { quotes: { ...initial.quotes }, bars: { ...initial.bars } };
    const store: DataCacheStore = {
      loadQuotes: () => ({ ...state.quotes }),
      saveQuotes: (quotes) => void (state.quotes = { ...quotes }),
      loadBars: (symbol) => state.bars[symbol] ?? null,
      saveBars: (symbol, stored) => void (state.bars[symbol] = stored),
    };
    return { store, state };
  }

  function provider(id: ProviderId, impl: Partial<DataProvider>): DataProvider & { quoteCalls: string[][]; barCalls: string[] } {
    const quoteCalls: string[][] = [];
    const barCalls: string[] = [];
    return {
      id,
      quoteCalls,
      barCalls,
      fetchQuotes: async (symbols) => {
        quoteCalls.push(symbols);
        if (!impl.fetchQuotes) throw new ProviderError('offline', 'down');
        return impl.fetchQuotes(symbols);
      },
      fetchDailyBars: async (symbol, limit) => {
        barCalls.push(symbol);
        if (!impl.fetchDailyBars) throw new ProviderError('offline', 'down');
        return impl.fetchDailyBars(symbol, limit);
      },
      search: impl.search,
    };
  }

  const priority = () => ['eastmoney', 'tencent', 'csv'] as ProviderId[];

  it('uses the first provider and does not touch the fallback when it succeeds', async () => {
    const em = provider('eastmoney', { fetchQuotes: async (s) => s.map((x) => quote(x, 'eastmoney')) });
    const tx = provider('tencent', { fetchQuotes: async (s) => s.map((x) => quote(x, 'tencent')) });
    const { store, state } = memoryStore();
    const service = new DataService({ providers: { eastmoney: em, tencent: tx }, store, priority });
    const result = await service.getQuotes(['SH600519', 'SZ000001', 'bogus', 'SH600519']);
    expect(result.quotes.map((q) => [q.symbol, q.source])).toEqual([['SH600519', 'eastmoney'], ['SZ000001', 'eastmoney']]);
    expect(result.errors).toEqual([]);
    expect(tx.quoteCalls).toEqual([]);
    expect(Object.keys(state.quotes).sort()).toEqual(['SH600519', 'SZ000001']);
  });

  it('falls back to the next provider on failure and reports the error', async () => {
    const em = provider('eastmoney', {});
    const tx = provider('tencent', { fetchQuotes: async (s) => s.map((x) => quote(x, 'tencent')) });
    const service = new DataService({ providers: { eastmoney: em, tencent: tx }, store: memoryStore().store, priority });
    const result = await service.getQuotes(['SH600519']);
    expect(result.quotes[0]).toMatchObject({ source: 'tencent', stale: false });
    expect(result.errors).toEqual([{ provider: 'eastmoney', kind: 'offline', message: 'down' }]);
  });

  it('asks the fallback only for symbols the first provider did not return', async () => {
    const em = provider('eastmoney', { fetchQuotes: async () => [quote('SH600519', 'eastmoney')] });
    const tx = provider('tencent', { fetchQuotes: async (s) => s.map((x) => quote(x, 'tencent')) });
    const service = new DataService({ providers: { eastmoney: em, tencent: tx }, store: memoryStore().store, priority });
    const result = await service.getQuotes(['SH600519', 'SZ000001']);
    expect(tx.quoteCalls).toEqual([['SZ000001']]);
    expect(result.quotes.map((q) => q.source)).toEqual(['eastmoney', 'tencent']);
  });

  it('respects the configured provider order', async () => {
    const em = provider('eastmoney', { fetchQuotes: async (s) => s.map((x) => quote(x, 'eastmoney')) });
    const tx = provider('tencent', { fetchQuotes: async (s) => s.map((x) => quote(x, 'tencent')) });
    const service = new DataService({ providers: { eastmoney: em, tencent: tx }, store: memoryStore().store, priority: () => ['tencent', 'eastmoney'] });
    expect((await service.getQuotes(['SH600519'])).quotes[0]!.source).toBe('tencent');
  });

  it('never persists imported CSV quotes or serves them as the offline fallback', async () => {
    const { store, state } = memoryStore();
    const csv = provider('csv', { fetchQuotes: async (s) => s.map((x) => quote(x, 'csv')) });
    const service = new DataService({ providers: { csv }, store, priority: () => ['csv'] });
    await service.getQuotes(['SH600519']);
    expect(state.quotes).toEqual({});

    const offline = new DataService({ providers: {}, store: memoryStore({ quotes: { SH600519: quote('SH600519', 'csv') } }).store, priority: () => [] });
    expect((await offline.getQuotes(['SH600519'])).missing).toEqual(['SH600519']);
  });

  it('still returns live quotes when the persisted quote cache cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store: DataCacheStore = { ...memoryStore().store, loadQuotes: () => { throw new Error('EACCES'); } };
    const tx = provider('tencent', { fetchQuotes: async (s) => s.map((x) => quote(x, 'tencent')) });
    const service = new DataService({ providers: { tencent: tx }, store, priority: () => ['tencent'] });
    const result = await service.getQuotes(['SH600519']);
    expect(result.quotes[0]).toMatchObject({ source: 'tencent' });
    expect(result.errors).toEqual([]);
  });

  it('serves stale cached quotes when every provider is down, and lists symbols with no data', async () => {
    const { store } = memoryStore({ quotes: { SH600519: quote('SH600519', 'eastmoney', 9) } });
    const service = new DataService({ providers: { eastmoney: provider('eastmoney', {}), tencent: provider('tencent', {}) }, store, priority });
    const result = await service.getQuotes(['SH600519', 'SZ000001']);
    expect(result.quotes).toEqual([{ ...quote('SH600519', 'eastmoney', 9), stale: true }]);
    expect(result.missing).toEqual(['SZ000001']);
    expect(result.errors.map((e) => e.provider)).toEqual(['eastmoney', 'tencent']);
  });

  it('caches quotes in memory for a short time', async () => {
    let time = 0;
    const em = provider('eastmoney', { fetchQuotes: async (s) => s.map((x) => quote(x, 'eastmoney')) });
    const service = new DataService({ providers: { eastmoney: em }, store: memoryStore().store, priority, now: () => time });
    await service.getQuotes(['SH600519']);
    time = QUOTE_TTL_MS - 1;
    await service.getQuotes(['SH600519']);
    expect(em.quoteCalls).toHaveLength(1);
    time = QUOTE_TTL_MS;
    await service.getQuotes(['SH600519']);
    expect(em.quoteCalls).toHaveLength(2);
  });

  it('falls back for bars, persists them, and treats an empty answer as a failure', async () => {
    const em = provider('eastmoney', { fetchDailyBars: async () => [] });
    const tx = provider('tencent', { fetchDailyBars: async () => [bar('2026-11-27')] });
    const { store, state } = memoryStore();
    const service = new DataService({ providers: { eastmoney: em, tencent: tx }, store, priority, now: () => 0 });
    const result = await service.getBars('SH600519');
    expect(result).toMatchObject({ source: 'tencent', stale: false, bars: [bar('2026-11-27')] });
    expect(result.errors).toEqual([{ provider: 'eastmoney', kind: 'empty', message: 'no bars returned' }]);
    expect(state.bars.SH600519).toMatchObject({ source: 'tencent', fetchedAt: '1970-01-01T00:00:00.000Z' });
  });

  it('serves stale stored bars offline and an explicit empty result when nothing is stored', async () => {
    const stored: StoredBars = { bars: [bar('2026-11-20')], source: 'eastmoney', fetchedAt: '2026-11-20T08:00:00.000Z' };
    const { store } = memoryStore({ bars: { SH600519: stored } });
    const service = new DataService({ providers: { eastmoney: provider('eastmoney', {}), tencent: provider('tencent', {}) }, store, priority });
    expect(await service.getBars('SH600519')).toMatchObject({ stale: true, source: 'eastmoney', fetchedAt: stored.fetchedAt, bars: stored.bars });
    const none = await service.getBars('SZ000001');
    expect(none).toMatchObject({ bars: [], source: null, stale: false });
    expect(none.errors).toHaveLength(2);
  });

  it('caches fresh bars, de-duplicates concurrent requests, and never caches stale results', async () => {
    let time = 0;
    let up = true;
    const em = provider('eastmoney', {
      fetchDailyBars: async () => {
        if (!up) throw new ProviderError('timeout', 'slow');
        return [bar('2026-11-27')];
      },
    });
    const service = new DataService({ providers: { eastmoney: em }, store: memoryStore().store, priority, now: () => time });
    await Promise.all([service.getBars('SH600519'), service.getBars('SH600519')]);
    await service.getBars('SH600519');
    expect(em.barCalls).toHaveLength(1);

    time = BARS_TTL_MS;
    up = false;
    expect((await service.getBars('SH600519')).stale).toBe(true);
    up = true;
    expect((await service.getBars('SH600519')).stale).toBe(false);
    expect(em.barCalls).toHaveLength(3);
  });

  it('uses imported CSV when it is first in the order, and skips it silently for other symbols', async () => {
    const csvBars = [bar('2020-01-02'), { ...bar('2020-01-03'), close: 2, high: 2 }];
    const csv = createCsvProvider((symbol) => (symbol === 'SH600519' ? csvBars : null));
    const em = provider('eastmoney', {
      fetchDailyBars: async () => [bar('2026-11-27')],
      fetchQuotes: async (s) => s.map((x) => quote(x, 'eastmoney')),
    });
    const { store, state } = memoryStore();
    const service = new DataService({ providers: { eastmoney: em, csv }, store, priority: () => ['csv', 'eastmoney'] });

    expect(await service.getBars('SH600519')).toMatchObject({ source: 'csv', bars: csvBars, errors: [] });
    expect(state.bars.SH600519).toBeUndefined();
    expect(await service.getBars('SZ000001')).toMatchObject({ source: 'eastmoney', errors: [] });

    const quotes = await service.getQuotes(['SH600519', 'SZ000001']);
    expect(quotes.quotes.map((q) => q.source)).toEqual(['csv', 'eastmoney']);
    expect(quotes.quotes[0]).toMatchObject({ price: 2, prevClose: 1, changePct: 100, time: '2020-01-03T15:00:00+08:00' });
    expect(quotes.errors).toEqual([]);
  });

  it('merges search results from every enabled provider', async () => {
    const tx = provider('tencent', { search: async () => [{ symbol: 'SH600547', name: '山东黄金', kind: 'stock' }] });
    const em = provider('eastmoney', {
      search: async () => [
        { symbol: 'SH600547', name: '山东黄金', kind: 'stock' },
        { symbol: 'EM118.AU9999', name: '黄金9999', kind: 'other' },
      ],
    });
    const service = new DataService({ providers: { tencent: tx, eastmoney: em }, store: memoryStore().store, priority: () => ['tencent', 'eastmoney'] });
    expect((await service.search('黄金')).items.map((item) => item.symbol)).toEqual(['SH600547', 'EM118.AU9999']);
  });

  it('reports no data and no error for a symbol none of the enabled providers covers', async () => {
    const http = { getText: vi.fn() };
    const service = new DataService({
      providers: { tencent: createTencentProvider(http, new RateLimiter(0)) },
      store: memoryStore().store,
      priority: () => ['tencent'],
    });
    expect(await service.getBars('EM118.AU9999')).toMatchObject({ bars: [], source: null, errors: [] });
    expect(await service.getQuotes(['EM118.AU9999'])).toMatchObject({ quotes: [], missing: ['EM118.AU9999'], errors: [] });
    expect((await service.search('118.AU9999')).items).toEqual([]);
    expect(http.getText).toHaveBeenCalledTimes(1);
  });

  it('always offers a typed code in search, even when the search provider fails', async () => {
    const tx = provider('tencent', {
      fetchQuotes: async (s) => s.map((x) => ({ ...quote(x, 'tencent'), name: '贵州茅台' })),
      search: async () => {
        throw new ProviderError('timeout', 'slow');
      },
    });
    const service = new DataService({ providers: { tencent: tx }, store: memoryStore().store, priority });
    const result = await service.search(' 600519 ');
    expect(result.items).toEqual([{ symbol: 'SH600519', name: '贵州茅台', kind: 'stock' }]);
    expect(result.errors).toEqual([{ provider: 'tencent', kind: 'timeout', message: 'slow' }]);
    expect(await service.search('  ')).toEqual({ items: [], errors: [] });
  });
});

describe('eastmoney turnover and capital flow', () => {
  it('parses the turnover column from kline rows', () => {
    const text = JSON.stringify({
      data: {
        klines: [
          '2026-12-07,1518.00,1532.88,1532.88,1507.50,43230,6585975168.00,1.68,1.31,19.88,0.35',
          '2026-12-08,1535.00,1512.47,1535.00,1510.15,20615,3134574217.00,1.62,-1.33,-20.41,',
        ],
      },
    });
    const bars = parseEastmoneyBars(text);
    expect(bars).toHaveLength(2);
    expect(bars[0]).toMatchObject({ date: '2026-12-07', close: 1532.88, amount: 6585975168, turnover: 0.35 });
    // A missing turnover column leaves the field unset.
    expect(bars[1]!.turnover).toBeUndefined();
  });

  it('parses main-force net inflow from the fflow daykline', () => {
    const text = JSON.stringify({
      data: {
        klines: [
          '2026-12-07,491415728.0,-484879.0,-490930848.0,222567488.0,268848240.0',
          '2026-12-08,-251042000.0,-227370.0,251269376.0,-164583136.0,-86458864.0',
        ],
      },
    });
    const flow = parseEastmoneyFlow(text);
    expect(flow.get('2026-12-07')).toBe(491415728);
    expect(flow.get('2026-12-08')).toBe(-251042000);
    expect(flow.size).toBe(2);
  });

  it('rejects a response without klines', () => {
    expect(() => parseEastmoneyFlow('{"data":null}')).toThrow('no capital flow data');
  });
});
