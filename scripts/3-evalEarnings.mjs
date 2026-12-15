#!/usr/bin/env node
/**
 * Earnings-announcement continuation benchmark (experiment, local data only).
 *
 * Question: after an earnings announcement, do A-share stocks keep moving in
 * the direction of the first reaction? Point-in-time protocol:
 *   - events carry a publication DATE (no intraday time), so an announcement
 *     dated D is treated as known only after the close of T1, the first
 *     trading day strictly after D;
 *   - first reaction r = close[T1] / close[previous trading day] - 1;
 *   - the trade decision is made after the close of T1 and filled at the next
 *     executable price, the open of T2 (never at the close that decided it);
 *   - entry is skipped when T2 is suspended or opens at the upper limit; exit
 *     at the open HORIZON bars after entry, deferred until an executable open
 *     when that day is suspended or limit-down (nominal 5-day holding period);
 *     a trade whose exit runs out of data is excluded;
 *   - A-share costs (buy 0.13%, sell 0.18%), HORIZON = 5.
 *
 * Threshold selection happens on the tune fold only (decision date before
 * --holdout-start); the holdout fold is read once at the pre-selected
 * threshold. Reported numbers: per-trade event-study stats (NOT portfolio
 * returns) and a like-for-like portfolio comparison over the holdout calendar
 * against the engine and buy-and-hold with explicit exposure conventions.
 *
 * Hardening:
 *   - the tune fold excludes trades still open at HOLDOUT_START: a tune trade
 *     whose exit lands inside the holdout would let holdout returns influence
 *     the threshold choice. Purged trades are counted and reported;
 *   - the portfolio comparison walks the UNION of trading days across all
 *     symbols (a shared market calendar), not the first symbol's calendar;
 *   - fills whose assumed price limit cannot be verified are flagged: ST
 *     status is name- and time-dependent and invisible in OHLCV, so on a
 *     symbol with an assumed 10% limit any fill that would be decided
 *     differently under the 5% ST limit is marked.
 *
 * Data is NEVER committed. Put provider CSVs (<SYM>.csv with
 * date,open,high,low,close,volume) and event files (<SYM>.events.json with
 * [{type,pubDate}]) in eval/local-earnings/ (gitignored) and confirm you are
 * allowed to use your data this way.
 *
 *   node scripts/evalEarnings.mjs                      run on eval/local-earnings/
 *   node scripts/evalEarnings.mjs --self-test          synthetic mechanics check, no real data
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEngine } from './evalLib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HORIZON = 5;
const BUY = 0.0013, SELL = 0.0018;
const TAU_CANDIDATES = [0, 0.01, 0.02, 0.03, 0.05];
const MIN_TUNE_TRADES = 30;

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const HOLDOUT_START = opt('holdout-start', '2024-01-01');

function loadBars(file) {
  const [head, ...lines] = readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const cols = head.split(',');
  return lines.map((l) => Object.fromEntries(l.split(',').map((c, i) => [cols[i], c])))
    .map((r) => ({ date: r.date, open: +r.open, high: +r.high, low: +r.low, close: +r.close, volume: +r.volume }));
}
const lUp = (p, l) => Math.round(p * (1 + l) * 100) / 100;
const lDn = (p, l) => Math.round(p * (1 - l) * 100) / 100;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const pct = (x) => (x === null || !Number.isFinite(x) ? 'null' : (x * 100).toFixed(2) + '%');

function collect(dataDir, priceLimit) {
  const syms = readdirSync(dataDir).filter((f) => f.endsWith('.events.json')).map((f) => f.slice(0, -12)).sort();
  const counts = { raw: 0, afterEnd: 0, beforeBars: 0, dup: 0, noFill: 0 };
  const trades = [];
  for (const sym of syms) {
    const bars = loadBars(join(dataDir, `${sym}.csv`));
    const lim = priceLimit(sym) ?? 0.1;
    const seen = new Set();
    for (const ev of JSON.parse(readFileSync(join(dataDir, `${sym}.events.json`), 'utf8'))) {
      counts.raw++;
      const t1 = bars.findIndex((b) => b.date > ev.pubDate);
      if (t1 === -1) { counts.afterEnd++; continue; }
      if (t1 < 1) { counts.beforeBars++; continue; }
      if (seen.has(t1)) { counts.dup++; continue; }
      seen.add(t1);
      const e = t1 + 1;
      if (e >= bars.length) { counts.noFill++; continue; }
      if (bars[e].volume <= 0 || bars[e].open >= lUp(bars[e - 1].close, lim)) { counts.noFill++; continue; }
      let x = e + HORIZON;
      // Defer until an executable open (never record a suspended or limit-down open as the exit).
      while (x < bars.length && (bars[x].volume <= 0 || bars[x].open <= lDn(bars[x - 1].close, lim))) x++;
      if (x >= bars.length) { counts.noFill++; continue; }
      trades.push({
        sym, type: ev.type ?? 'unknown', bars,
        reaction: bars[t1].close / bars[t1 - 1].close - 1,
        t1Date: bars[t1].date, eDate: bars[e].date, xDate: bars[x].date,
        net: (bars[x].open * (1 - SELL)) / (bars[e].open * (1 + BUY)) - 1,
        // Unverifiable historical price limit: on a 10%-assumed symbol, an entry
        // at >= +5% would be a limit-up open under ST rules (skipped), and an exit
        // at <= -5% would be a limit-down open under ST rules (deferred).
        limitFlag: Math.abs(lim - 0.1) < 1e-9
          && (bars[e].open >= lUp(bars[e - 1].close, 0.05) || bars[x].open <= lDn(bars[x - 1].close, 0.05)),
      });
    }
  }
  return { syms, counts, trades };
}

/** Tune/holdout split; tune trades still open at the holdout start are purged. */
function splitFolds(trades) {
  const purged = trades.filter((t) => t.t1Date < HOLDOUT_START && t.xDate >= HOLDOUT_START);
  const tune = trades.filter((t) => t.t1Date < HOLDOUT_START && t.xDate < HOLDOUT_START);
  const hold = trades.filter((t) => t.t1Date >= HOLDOUT_START);
  return { purged, tune, hold };
}

/** Shared market calendar: the union of trading days across all symbols. */
function marketCalendar(barsBySym) {
  const days = new Set();
  for (const bars of Object.values(barsBySym)) for (const b of bars) days.add(b.date);
  return [...days].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function report(dataDir, engine) {
  const { priceLimit, runBacktest, A_SHARE_COSTS } = engine;
  const { syms, counts, trades } = collect(dataDir, priceLimit);
  const { purged, tune, hold } = splitFolds(trades);
  const flagN = (ts) => ts.filter((t) => t.limitFlag).length;
  console.log(`events raw=${counts.raw} excluded(afterEnd=${counts.afterEnd}, beforeBars=${counts.beforeBars}, dedup=${counts.dup}, noFill=${counts.noFill}) measured=${trades.length} tune=${tune.length} holdout=${hold.length} purgedOpenIntoHoldout=${purged.length}`);
  console.log(`price-limit flags (fill could differ if the stock was ST at the time; historical ST status unverified): tune=${flagN(tune)} holdout=${flagN(hold)}`);
  let best = null;
  console.log('tune fold (threshold selection only here):');
  for (const tau of TAU_CANDIDATES) {
    const sel = tune.filter((t) => t.reaction > tau);
    const m = mean(sel.map((t) => t.net));
    console.log(`  tau=${(tau * 100).toFixed(0)}% n=${sel.length} meanNet=${pct(m)}`);
    if (sel.length >= MIN_TUNE_TRADES && (best === null || m > best.m)) best = { tau, m };
  }
  console.log(`  unconditional n=${tune.length} meanNet=${pct(mean(tune.map((t) => t.net)))}`);
  if (!best) { console.log('no threshold cleared the minimum tune-fold trade count; stop.'); return null; }
  console.log(`pre-selected tau=${(best.tau * 100).toFixed(0)}% -> reading holdout once`);
  const sel = hold.filter((t) => t.reaction > best.tau);
  console.log(`holdout event study (NOT portfolio returns): signal n=${sel.length} meanNet=${pct(mean(sel.map((t) => t.net)))} hit=${pct(mean(sel.map((t) => (t.net > 0 ? 1 : 0))))}`);
  console.log(`holdout unconditional n=${hold.length} meanNet=${pct(mean(hold.map((t) => t.net)))}`);

  // Like-for-like portfolio comparison over the holdout calendar, after costs.
  // Conventions: B&H is fully exposed (equal-weight across stocks); the engine holds
  // per its own signals (long-only, in cash when not bullish), so its exposure varies.
  // The signal portfolio is self-financing with SLOTS capital slots: each entry takes
  // min(cash, equity/SLOTS), and an entry is skipped when available cash covers less
  // than half of a full slot. Positions are marked independently and there is NO daily
  // rebalancing between them (an equal-split convention would imply cost-free daily
  // rebalancing). Cash earns 0%. Exposure is reported next to every return.
  const SLOTS = 5;
  const barsBySym = Object.fromEntries(syms.map((s) => [s, loadBars(join(dataDir, `${s}.csv`))]));
  const cal = marketCalendar(barsBySym).filter((d) => d >= HOLDOUT_START);
  let cash = 1, positions = [], eq = 1, invested = 0, skipped = 0;
  for (const day of cal) {
    for (const p of positions.filter((p) => p.xDate === day)) {
      const b = p.bars[p.bars.findIndex((q) => q.date === day)];
      cash += p.alloc * (b.open * (1 - SELL)) / p.entryCost;
      p.closed = true;
    }
    positions = positions.filter((p) => !p.closed);
    for (const t of sel.filter((t) => t.eDate === day)) {
      const b = t.bars[t.bars.findIndex((q) => q.date === day)];
      const total = cash + positions.reduce((a, p) => a + p.alloc * p.last / p.entryCost, 0);
      const alloc = Math.min(cash, total / SLOTS);
      if (alloc < (total / SLOTS) * 0.5) { skipped++; continue; }
      cash -= alloc;
      positions.push({ ...t, alloc, entryCost: b.open * (1 + BUY), last: b.close });
    }
    for (const p of positions) { const i = p.bars.findIndex((q) => q.date === day); if (i >= 0) p.last = p.bars[i].close; }
    eq = cash + positions.reduce((a, p) => a + p.alloc * p.last / p.entryCost, 0);
    if (positions.length) invested++;
  }
  const engRets = [], bhRets = [];
  for (const sym of syms) {
    const bars = barsBySym[sym];
    const rep = runBacktest(bars, { horizon: HORIZON, priceLimit: priceLimit(sym) }, A_SHARE_COSTS);
    const e2 = rep.equity.filter((p) => p.date >= HOLDOUT_START);
    if (e2.length > 5) engRets.push(e2[e2.length - 1].value / e2[0].value - 1);
    const i0 = bars.findIndex((b) => b.date >= HOLDOUT_START);
    if (i0 > 0) bhRets.push((bars[bars.length - 1].close * (1 - SELL)) / (bars[i0].open * (1 + BUY)) - 1);
  }
  console.log('holdout portfolio comparison (same dates/universe, after costs; exposure differs):');
  console.log(`  signal total=${pct(eq - 1)} invested=${(invested / cal.length * 100).toFixed(1)}% of ${cal.length} days, trades=${sel.length - skipped} (${skipped} skipped for cash), slots=${SLOTS} self-financing`);
  console.log(`  engine  total=${pct(mean(engRets))} holds per its own signals, long-only (n=${engRets.length})`);
  console.log(`  buy&hold total=${pct(mean(bhRets))} fully exposed (n=${bhRets.length})`);
  return { best, sel, hold, signalTotal: eq - 1 };
}

/** Deterministic synthetic check: planted continuation must be recovered, a null case must not be. */
function selfTest() {
  let seed = 42;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const dir = mkdtempSync(join(tmpdir(), 'earnings-selftest-'));
  try {
    for (const variant of ['planted', 'null']) {
      const vdir = join(dir, variant);
      mkdirSync(vdir);
      for (let s = 0; s < 20; s++) {
        const sym = `SH609${String(s).padStart(3, '0')}`;
        // step 1: daily simple returns for ~1400 weekdays
        const days = [];
        for (let d = 0; d < 2950; d++) {
          const dt = new Date(Date.UTC(2019, 0, 1) + d * 86400000);
          if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
          days.push(dt.toISOString().slice(0, 10));
        }
        const rets = days.map(() => (rand() - 0.5) * 0.03);
        const events = [];
        // step 2: events every ~63 trading days; reaction on the first trading day after pubDate,
        // then (planted variant only) 6 days of drift in the reaction direction.
        for (let i = 40; i + 12 < days.length; i += 63) {
          const beat = rand() > 0.5;
          const r = (beat ? 1 : -1) * (0.02 + rand() * 0.03);
          rets[i] = r;
          if (variant === 'planted') for (let k = 1; k <= 6; k++) rets[i + k] = (beat ? 1 : -1) * 0.006;
          events.push({ type: 'quarterly', pubDate: days[i - 1] });
        }
        // step 3: chain bars from returns (open = previous close)
        const bars = [];
        let px = 10;
        for (let i = 0; i < days.length; i++) {
          const open = px;
          const close = open * (1 + rets[i]);
          bars.push({ date: days[i], open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 1e6 });
          px = close;
        }
        writeFileSync(join(vdir, `${sym}.csv`), 'date,open,high,low,close,volume\n' + bars.map((b) => `${b.date},${b.open.toFixed(4)},${b.high.toFixed(4)},${b.low.toFixed(4)},${b.close.toFixed(4)},${b.volume}`).join('\n'));
        writeFileSync(join(vdir, `${sym}.events.json`), JSON.stringify(events));
      }
      const { trades } = collect(vdir, () => null);
      const hold = trades.filter((t) => t.t1Date >= HOLDOUT_START);
      const sel = hold.filter((t) => t.reaction > 0.02);
      const m = mean(sel.map((t) => t.net));
      console.log(`self-test ${variant}: holdout signal n=${sel.length} meanNet=${pct(m)}`);
      if (variant === 'planted' && !(m > 0.01)) throw new Error('planted continuation not recovered');
      if (variant === 'null' && !(m === null || Math.abs(m) < 0.02)) throw new Error('null case shows spurious effect');
    }
    // Mechanics: fold purge, union calendar, ST-ambiguous fill flag.
    const mdir = join(dir, 'mechanics');
    mkdirSync(mdir);
    const weekdays = (start, n) => {
      const out = [];
      let d = 0;
      while (out.length < n) {
        const dt = new Date(Date.UTC(...start) + d * 86400000);
        if (dt.getUTCDay() !== 0 && dt.getUTCDay() !== 6) out.push(dt.toISOString().slice(0, 10));
        d++;
      }
      return out;
    };
    const mkBars = (days, gaps = {}) => {
      const bars = [];
      let px = 10;
      for (const day of days) {
        const open = px * (gaps[day] ?? 1);
        bars.push({ date: day, open, high: open, low: open, close: open, volume: 1e6 });
        px = open;
      }
      return bars;
    };
    const writeSym = (dir2, sym, bars, events) => {
      writeFileSync(join(dir2, `${sym}.csv`), 'date,open,high,low,close,volume\n' + bars.map((b) => `${b.date},${b.open.toFixed(4)},${b.high.toFixed(4)},${b.low.toFixed(4)},${b.close.toFixed(4)},${b.volume}`).join('\n'));
      writeFileSync(join(dir2, `${sym}.events.json`), JSON.stringify(events));
    };
    const daysA = weekdays([2023, 10, 1], 65);
    // A: one trade fully inside tune, one still open when the holdout starts (exit 2024-01-03).
    writeSym(mdir, 'SH609200', mkBars(daysA), [{ type: 'quarterly', pubDate: '2023-11-06' }, { type: 'quarterly', pubDate: '2023-12-25' }]);
    // B: a different calendar (one day missing, one extra day) and an entry that gaps +7%
    // (taken under a 10% limit, skipped under a 5% ST limit, so it must be flagged).
    const daysB = [...daysA.filter((d) => d !== '2023-11-15'), ...weekdays([2023, 10, 1], 66).slice(-1)];
    writeSym(mdir, 'SH609201', mkBars(daysB, { '2024-01-17': 1.07 }), [{ type: 'quarterly', pubDate: '2024-01-15' }]);
    const { trades: mTrades } = collect(mdir, () => null);
    const { purged, tune: mTune, hold: mHold } = splitFolds(mTrades);
    if (mTrades.length !== 3) throw new Error(`mechanics: expected 3 trades, got ${mTrades.length}`);
    if (purged.length !== 1 || purged[0].sym !== 'SH609200' || purged[0].xDate < HOLDOUT_START) throw new Error('mechanics: tune trade open into holdout not purged');
    if (mTune.length !== 1 || mTune[0].xDate >= HOLDOUT_START) throw new Error('mechanics: tune fold wrong');
    if (mHold.length !== 1 || mHold[0].sym !== 'SH609201') throw new Error('mechanics: holdout fold wrong');
    if (!mHold[0].limitFlag) throw new Error('mechanics: ST-ambiguous fill not flagged');
    if (mTune[0].limitFlag || purged[0].limitFlag) throw new Error('mechanics: flat fills wrongly flagged');
    const calUnion = marketCalendar({ SH609200: mkBars(daysA), SH609201: mkBars(daysB) });
    if (calUnion.length !== 66 || !calUnion.includes('2023-11-15')) throw new Error('mechanics: calendar is not the union across symbols');
    console.log('self-test mechanics: purge, union calendar and price-limit flags OK');
    console.log('self-test OK: planted effect recovered, null case clean');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const engine = await loadEngine();
if (args.includes('--self-test')) {
  selfTest();
} else {
  const dataDir = join(root, 'eval', 'local-earnings');
  if (!existsSync(dataDir)) {
    console.error('eval/local-earnings/ not found. This benchmark needs local-only data; see the header comment.');
    process.exit(1);
  }
  report(dataDir, engine);
}
