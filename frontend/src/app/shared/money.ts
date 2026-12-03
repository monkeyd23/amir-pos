/**
 * Rupees for display: whole amounts without paise (₹13,500), anything else
 * with both digits (₹15.50, never ₹15.5).
 */
export function inr(value: number | string | null | undefined): string {
  const n = Number(value) || 0;
  const digits = Number.isInteger(Math.round(n * 100) / 100) ? 0 : 2;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-09" → "Sep 2026", spelt the way the server titles its entries. */
export function shortMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}
