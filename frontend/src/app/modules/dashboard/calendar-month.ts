/**
 * Pure date arithmetic for the dashboard's range calendar (KAN-33). Dates are
 * plain 'YYYY-MM-DD' strings, the same trading-day form the dashboard API
 * takes, and all maths runs in UTC so the browser's timezone can never shift
 * a day.
 */

export interface CalendarDay {
  ymd: string;
  day: number;
  inMonth: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function ymdOf(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** First day of the month a 'YYYY-MM-DD' falls in, as 'YYYY-MM-01'. */
export function monthOf(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`;
}

/** Shift a 'YYYY-MM-01' month by `delta` months. */
export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  return ymdOf(new Date(Date.UTC(y, m - 1 + delta, 1)));
}

/** "December 2026" */
export function monthTitle(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * The weeks of a month, Monday first, padded with the neighbouring months'
 * days so every row has seven.
 */
export function monthGrid(month: string): CalendarDay[][] {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday = 0
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = Math.ceil((lead + daysInMonth) / 7) * 7;
  const weeks: CalendarDay[][] = [];
  for (let i = 0; i < cells; i++) {
    const d = new Date(Date.UTC(y, m - 1, 1 - lead + i));
    if (i % 7 === 0) weeks.push([]);
    weeks[weeks.length - 1].push({ ymd: ymdOf(d), day: d.getUTCDate(), inMonth: d.getUTCMonth() === m - 1 });
  }
  return weeks;
}

export interface DateRange {
  from: string | null;
  to: string | null;
}

/**
 * The range after clicking `day`: the first click starts a range, the second
 * closes it (in either order), and a click on a finished range starts again.
 */
export function pickDay(range: DateRange, day: string): DateRange {
  if (!range.from || range.to) return { from: day, to: null };
  return day < range.from ? { from: day, to: range.from } : { from: range.from, to: day };
}

/** Whole days in a range, both ends included. */
export function daysInRange(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86_400_000) + 1;
}
