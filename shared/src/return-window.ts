/**
 * The return window a bill sits in: one Settings value (Returns Policy) for
 * refunds and exchanges alike. The server computes it
 * (`backend/src/modules/pos/return-window.ts`) and sends it on every
 * `GET /sales/:id` as `returnWindow`, so the screens can say a bill is past it
 * before the cashier picks anything. The server still refuses on its own.
 */

import { formatDdMmYyyy } from './india-format';

export interface ReturnWindow {
  /** The window in days, as configured. */
  days: number;
  /** The last IST date (`YYYY-MM-DD`) goods may come back. */
  lastDay: string;
  /** True while today (IST) is on or before `lastDay`. */
  open: boolean;
}

/** The sentence shown when a bill is past its window. */
export function returnWindowClosedMessage(
  kind: 'refund' | 'exchange',
  saleNumber: string,
  window: ReturnWindow
): string {
  const what = kind === 'refund' ? 'refunded' : 'exchanged';
  return (
    `The ${window.days}-day return window for ${saleNumber} closed on ` +
    `${formatDdMmYyyy(window.lastDay)}, so it can no longer be ${what}`
  );
}
