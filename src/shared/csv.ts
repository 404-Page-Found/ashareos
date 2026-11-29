import type { Bar } from './types';

export interface CsvParseResult {
  bars: Bar[];
  skipped: { line: number; reason: string }[];
}

type Column = 'date' | 'open' | 'high' | 'low' | 'close' | 'volume' | 'amount';

const HEADER_ALIASES: Record<Column, string[]> = {
  date: ['date', '日期', '交易日期', 'trade_date', 'time', '时间'],
  open: ['open', '开盘', '开盘价'],
  high: ['high', '最高', '最高价'],
  low: ['low', '最低', '最低价'],
  close: ['close', '收盘', '收盘价'],
  volume: ['volume', 'vol', '成交量'],
  amount: ['amount', '成交额', '成交金额'],
};

const DEFAULT_ORDER: Column[] = ['date', 'open', 'high', 'low', 'close', 'volume', 'amount'];
const REQUIRED: Column[] = ['date', 'open', 'high', 'low', 'close', 'volume'];

/** True only for a real YYYY-MM-DD calendar date, so 2024-02-31 is rejected. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export type BarProblem = 'non-numeric value' | 'inconsistent OHLCV values';

/** Why the numeric fields of a bar cannot be used, or null when they can. Shared by the importer and the stored-data reader. */
export function barProblem(bar: Omit<Bar, 'date'>): BarProblem | null {
  const { open, high, low, close, volume, amount } = bar;
  if (![open, high, low, close, volume].every(Number.isFinite)) return 'non-numeric value';
  if (amount !== undefined && !Number.isFinite(amount)) return 'non-numeric value';
  if (open <= 0 || close <= 0 || low <= 0 || volume < 0 || high < Math.max(open, close) || low > Math.min(open, close)) {
    return 'inconsistent OHLCV values';
  }
  return null;
}

/** Type guard for a parsed JSON value that must be a usable daily bar. */
export function isValidBar(value: unknown): value is Bar {
  if (typeof value !== 'object' || value === null) return false;
  const bar = value as Bar;
  return typeof bar.date === 'string' && isCalendarDate(bar.date) && barProblem(bar) === null;
}

/** Keeps the last bar per date and sorts ascending by date. */
export function normalizeBars(bars: Bar[]): Bar[] {
  const byDate = new Map<string, Bar>();
  for (const bar of bars) byDate.set(bar.date, bar);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function normalizeDate(raw: string): string | null {
  const text = raw.trim().split(/[ T]/)[0] ?? '';
  const m = /^(\d{4})[-/.]?(\d{1,2})[-/.]?(\d{1,2})$/.exec(text);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** The delimiter is chosen from characters outside quoted fields, so "1,000" does not make a semicolon file look comma-separated. */
function detectDelimiter(line: string): string {
  let bare = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted) bare += ch;
  }
  return bare.includes('\t') ? '\t' : bare.includes(';') && !bare.includes(',') ? ';' : ',';
}

function splitLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (line[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      cells.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

function headerMapping(cells: string[]): Partial<Record<Column, number>> {
  const lower = cells.map((c) => c.toLowerCase());
  const found: Partial<Record<Column, number>> = {};
  for (const column of DEFAULT_ORDER) {
    const at = lower.findIndex((cell) => HEADER_ALIASES[column].includes(cell));
    if (at >= 0) found[column] = at;
  }
  return found;
}

/**
 * Parse daily bars from CSV text.
 *
 * With a header row, columns are matched by name (English or Chinese). Without
 * one, the order date,open,high,low,close,volume[,amount] is assumed. Invalid
 * rows are skipped and reported; rows are returned sorted by date with the
 * last occurrence of a duplicated date winning.
 */
export function parseCsvBars(text: string): CsvParseResult {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const skipped: CsvParseResult['skipped'] = [];
  const bars: Bar[] = [];
  // The header line sets the delimiter for the whole file; without a header, the first non-blank line does.
  let delimiter = detectDelimiter(lines.find((line) => line.trim() !== '') ?? '');
  let headerIndex = -1;
  for (let index = 0; index < lines.length && headerIndex < 0; index++) {
    const line = lines[index]!;
    if (line.trim() === '') continue;
    const candidate = detectDelimiter(line);
    const cells = splitLine(line, candidate);
    // A data row, even a malformed one, is never a header; otherwise a value such as "open" in a date row would be taken as one.
    if (cells.some((cell) => normalizeDate(cell) !== null)) continue;
    if (Object.keys(headerMapping(cells)).length > 0) {
      headerIndex = index;
      delimiter = candidate;
    }
  }

  let mapping: Partial<Record<Column, number>>;
  let firstData = 0;
  if (headerIndex >= 0) {
    mapping = headerMapping(splitLine(lines[headerIndex]!, delimiter));
    const absent = REQUIRED.filter((column) => mapping[column] === undefined);
    if (absent.length > 0) {
      return { bars: [], skipped: [{ line: headerIndex + 1, reason: `missing columns: ${absent.join(', ')}` }] };
    }
    firstData = headerIndex + 1;
    for (let index = 0; index < headerIndex; index++) {
      if (lines[index]!.trim() !== '') skipped.push({ line: index + 1, reason: 'before header' });
    }
  } else {
    mapping = Object.fromEntries(DEFAULT_ORDER.map((column, i) => [column, i]));
  }

  for (let index = firstData; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.trim() === '') continue;
    const cells = splitLine(line, delimiter);

    const cell = (column: Column): string => {
      const at = mapping[column];
      return at === undefined ? '' : (cells[at] ?? '');
    };
    const num = (column: Column): number => (cell(column) === '' ? NaN : Number(cell(column).replace(/,/g, '')));

    const date = normalizeDate(cell('date'));
    if (!date) {
      skipped.push({ line: index + 1, reason: 'invalid date' });
      continue;
    }
    const amount = num('amount');
    const bar: Bar = {
      date,
      open: num('open'),
      high: num('high'),
      low: num('low'),
      close: num('close'),
      volume: num('volume'),
      ...(Number.isFinite(amount) ? { amount } : {}),
    };
    const problem = barProblem(bar);
    if (problem) {
      skipped.push({ line: index + 1, reason: problem });
      continue;
    }
    bars.push(bar);
  }

  return { bars: normalizeBars(bars), skipped };
}
