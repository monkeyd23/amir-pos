/**
 * The Real Time Inventory Report (KAN-11): aging buckets, size groups and the
 * totals the screen shows. Pure and shared, so the server, the screen and the
 * tests all bucket a variant the same way.
 *
 * Every value is Landing Cost x quantity. A variant with no Landing Cost is
 * still listed, but its value is null and it is left out of every value
 * total; its pieces still count.
 */

export const AGING_BUCKETS = ['0-30', '31-45', '46-60', '61-90', '91+'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

/** Dead stock is exactly the 91+ bucket. */
export const DEAD_STOCK_BUCKET: AgingBucket = '91+';

export function agingBucket(ageDays: number): AgingBucket {
  if (ageDays <= 30) return '0-30';
  if (ageDays <= 45) return '31-45';
  if (ageDays <= 60) return '46-60';
  if (ageDays <= 90) return '61-90';
  return '91+';
}

/** The size-wise view: 12, 14, ... 40, then every other size together. */
export const SIZE_ROWS = [12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40].map(String);
export const OTHER_SIZES = 'Other sizes';

/** The size-wise row a stored size belongs to ("26" → "26", "2-3(18)" → "Other sizes"). */
export function sizeRow(size: string | null | undefined): string {
  const s = (size ?? '').trim();
  return SIZE_ROWS.includes(s) ? s : OTHER_SIZES;
}

export interface StockRow {
  variantId: number;
  articleCode: string;
  name: string;
  category: string;
  size: string;
  color: string;
  /** What is printed on the tag, for checking the shelf against the system. */
  barcode: string;
  sku: string;
  qty: number;
  costPrice: number | null;
  landingCost: number | null;
  sellingPrice: number | null;
  mrp: number | null;
  /** YYYY-MM-DD: the day the variant was added into the inventory. */
  purchaseDate: string;
  /** YYYY-MM-DD trading day of its last bill, null if it never sold. */
  lastSaleDate: string | null;
  ageDays: number;
  bucket: AgingBucket;
  /** Landing Cost x Qty; null when there is no Landing Cost. */
  stockValue: number | null;
}

export interface StockTotals {
  pieces: number;
  /** Sum of Stock Value over rows that have one. */
  value: number;
  /** Rows with no Landing Cost (left out of value). */
  missingLandingCost: number;
  rows: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function stockTotals(rows: readonly StockRow[]): StockTotals {
  let pieces = 0;
  let value = 0;
  let missing = 0;
  for (const r of rows) {
    pieces += r.qty;
    if (r.stockValue == null) missing++;
    else value += r.stockValue;
  }
  return { pieces, value: round2(value), missingLandingCost: missing, rows: rows.length };
}

export type BucketCell = { pieces: number; value: number };

/** Pieces and value per bucket, over the given rows. */
export function bucketTotals(rows: readonly StockRow[]): Record<AgingBucket, BucketCell> {
  const out = Object.fromEntries(AGING_BUCKETS.map((b) => [b, { pieces: 0, value: 0 }])) as Record<AgingBucket, BucketCell>;
  for (const r of rows) {
    out[r.bucket].pieces += r.qty;
    out[r.bucket].value = round2(out[r.bucket].value + (r.stockValue ?? 0));
  }
  return out;
}

export type BreakdownView = 'category' | 'size' | 'overall';

export interface BreakdownRow {
  key: string;
  cells: Record<AgingBucket, BucketCell>;
  total: BucketCell;
}

/**
 * Part B: one row per category (A to Z), per size (12 to 40, then Other
 * sizes, every row shown even when empty), or a single Overall row.
 */
export function agingBreakdown(rows: readonly StockRow[], view: BreakdownView): BreakdownRow[] {
  const keyOf = (r: StockRow) => (view === 'category' ? r.category : view === 'size' ? sizeRow(r.size) : 'Overall');
  const keys =
    view === 'size'
      ? [...SIZE_ROWS, OTHER_SIZES]
      : view === 'overall'
        ? ['Overall']
        : [...new Set(rows.map((r) => r.category))].sort((a, b) => a.localeCompare(b));
  return keys.map((key) => {
    const mine = rows.filter((r) => keyOf(r) === key);
    const cells = bucketTotals(mine);
    const t = stockTotals(mine);
    return { key, cells, total: { pieces: t.pieces, value: t.value } };
  });
}

/** Part C order: oldest first, then by article and size so ties read in order. */
export function byAgeDescending(a: StockRow, b: StockRow): number {
  return b.ageDays - a.ageDays || a.articleCode.localeCompare(b.articleCode) || a.size.localeCompare(b.size) || a.variantId - b.variantId;
}
