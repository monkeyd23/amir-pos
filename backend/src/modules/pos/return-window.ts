/**
 * The return window: how many days after the bill goods may come back.
 *
 * ONE window, set in Settings → Returns Policy (`returnWindowDays`), governs
 * both ways goods come back: a refund and an exchange. The exchange used to
 * run on its own hard-coded 15 days, so the setting the shop saw and changed
 * did nothing at the till, where most returns are swaps (KAN-5).
 *
 * Days are IST calendar days counted from the date printed on the bill: a bill
 * dated 01-11 with a 7-day window can come back up to and including 08-11, at
 * any hour. Counting elapsed 24-hour blocks instead made the last day depend
 * on what time of day the bill was rung up.
 */

import { ReturnWindow } from '@clothing-erp/shared';
import { getSetting } from '../settings/service';
import { dateOnly, toIstYmd, ymdOf } from '../../utils/ist';

export { returnWindowClosedMessage } from '@clothing-erp/shared';
export type { ReturnWindow } from '@clothing-erp/shared';

export const RETURN_WINDOW_SETTING = 'returnWindowDays';
export const DEFAULT_RETURN_WINDOW_DAYS = 15;
export const MAX_RETURN_WINDOW_DAYS = 365;

/** A stored setting is JSON: fall back to the default on anything unusable. */
export function normaliseReturnWindowDays(value: unknown): number {
  if (typeof value !== 'number' && typeof value !== 'string') return DEFAULT_RETURN_WINDOW_DAYS;
  const days = value === '' ? NaN : Number(value);
  if (!Number.isInteger(days) || days < 0 || days > MAX_RETURN_WINDOW_DAYS) {
    return DEFAULT_RETURN_WINDOW_DAYS;
  }
  return days;
}

export async function returnWindowDays(): Promise<number> {
  return normaliseReturnWindowDays(
    await getSetting<unknown>(RETURN_WINDOW_SETTING, DEFAULT_RETURN_WINDOW_DAYS)
  );
}

/** Pure: where a bill stands against a window of `days`. */
export function returnWindowFor(billedAt: Date, days: number, now: Date = new Date()): ReturnWindow {
  const billDay = dateOnly(toIstYmd(billedAt));
  const lastDay = ymdOf(new Date(billDay.getTime() + days * 24 * 60 * 60 * 1000));
  return { days, lastDay, open: toIstYmd(now) <= lastDay };
}
