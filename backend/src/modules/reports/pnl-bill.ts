/**
 * Bill-level details on the P&L register (KAN-10): who the bill was for and
 * how it was paid. Pure, so the wording is tested without a database.
 *
 * A bill's tenders are its completed Payment rows. An exchange bill is also
 * settled by the credit for the goods that came back, which is not a Payment
 * row, so it is listed as its own part: the breakup then adds up to the bill.
 * A return row is money going back, so it reads as a refund with its own
 * breakup (`Return.refundBreakup`).
 */

export interface TenderPart {
  mode: string;
  label: string;
  amount: number;
}

const LABELS: Record<string, string> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card',
  voucher: 'Gift voucher',
  exchange_credit: 'Exchange credit',
};

/** Cash, UPI and Card first, in that order, then anything else. */
const ORDER = ['cash', 'upi', 'card', 'voucher', 'exchange_credit'];

const round2 = (n: number) => Math.round(n * 100) / 100;

export const tenderLabel = (mode: string): string => LABELS[mode] ?? mode;

/** 1450 → "1,450"; 1450.5 → "1,450.50" (Indian grouping, no symbol). */
export function amountText(n: number): string {
  const whole = Number.isInteger(round2(n));
  return n.toLocaleString('en-IN', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
}

function group(parts: { mode: string; amount: number }[]): TenderPart[] {
  const byMode = new Map<string, number>();
  for (const p of parts) {
    if (!(p.amount > 0)) continue;
    byMode.set(p.mode, round2((byMode.get(p.mode) ?? 0) + p.amount));
  }
  return [...byMode.entries()]
    .map(([mode, amount]) => ({ mode, label: tenderLabel(mode), amount }))
    .sort((a, b) => rank(a.mode) - rank(b.mode));
}

const rank = (mode: string) => {
  const i = ORDER.indexOf(mode);
  return i === -1 ? ORDER.length : i;
};

/** How a sale was settled: its completed payments plus any exchange credit. */
export function saleTenders(
  payments: { method: string; amount: unknown; status: string }[],
  exchangeCredit: unknown
): TenderPart[] {
  const parts = payments
    .filter((p) => p.status === 'completed')
    .map((p) => ({ mode: String(p.method), amount: Number(p.amount) }));
  const credit = Number(exchangeCredit ?? 0);
  if (credit > 0) parts.push({ mode: 'exchange_credit', amount: credit });
  return group(parts);
}

/** How a refund was paid back, from `Return.refundBreakup`. */
export function refundTenders(breakup: unknown): TenderPart[] {
  const rows = Array.isArray(breakup) ? (breakup as { method?: unknown; amount?: unknown }[]) : [];
  return group(rows.map((r) => ({ mode: String(r.method ?? ''), amount: Number(r.amount) })).filter((r) => r.mode));
}

/**
 * One line for the Payment Mode column. A bill paid one way reads as that
 * way ("UPI"); a split bill lists every part with its amount
 * ("Cash 500 + UPI 700"), never one mode for the whole bill.
 */
export function tenderText(parts: TenderPart[]): string {
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0].label;
  return parts.map((p) => `${p.label} ${amountText(p.amount)}`).join(' + ');
}

/** "Refund: Cash" / "Refund: Cash 500 + UPI 700". An exchange return has no refund. */
export function refundText(parts: TenderPart[]): string {
  return parts.length ? `Refund: ${tenderText(parts)}` : '';
}

/** The customer on a bill, or "Walk-in" when none was recorded. */
export function customerName(c: { firstName?: string | null; lastName?: string | null } | null | undefined): string {
  const name = [c?.firstName, c?.lastName].map((s) => (s ?? '').trim()).filter(Boolean).join(' ');
  return name || 'Walk-in';
}
