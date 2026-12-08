/**
 * Chinese exchange trading calendar: full-day market holidays on days that
 * would otherwise be trading days (weekends are already non-trading days).
 *
 * Source: 上海证券交易所《2026年休市安排》, 2025-12-22
 * (https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20251222_10802510.shtml).
 * Only weekday closures are listed; the holiday periods extend over adjacent
 * weekends. The table must be extended each year when the exchanges publish
 * the next schedule.
 */
const HOLIDAYS_2026: readonly string[] = [
  // 元旦 1月1日–1月3日
  '2026-01-01',
  '2026-01-02',
  // 春节 2月15日–2月23日
  '2026-02-16',
  '2026-02-17',
  '2026-02-18',
  '2026-02-19',
  '2026-02-20',
  '2026-02-23',
  // 清明节 4月4日–4月6日
  '2026-04-06',
  // 劳动节 5月1日–5月5日
  '2026-05-01',
  '2026-05-04',
  '2026-05-05',
  // 端午节 6月19日–6月21日
  '2026-06-19',
  // 中秋节 9月25日–9月27日
  '2026-09-25',
  // 国庆节 10月1日–10月7日
  '2026-10-01',
  '2026-10-02',
  '2026-10-05',
  '2026-10-06',
  '2026-10-07',
];

const HOLIDAYS: ReadonlySet<string> = new Set(HOLIDAYS_2026);

/** True when `date` (YYYY-MM-DD, China time) is a published exchange holiday. */
export function isCnMarketHoliday(date: string): boolean {
  return HOLIDAYS.has(date);
}

/**
 * True when the Shanghai/Shenzhen/Beijing exchanges are open on `date`
 * (YYYY-MM-DD, China time): a weekday that is not a published holiday.
 * Years past the table's coverage fall back to the weekday rule.
 */
export function isCnTradingDay(date: string): boolean {
  const parsed = new Date(`${date}T00:00:00Z`);
  // Reject unparseable input and input the parser normalized away
  // ('2026-02-30' rolls into March): neither is a trading day.
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return false;
  const weekday = parsed.getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  return !HOLIDAYS.has(date);
}
