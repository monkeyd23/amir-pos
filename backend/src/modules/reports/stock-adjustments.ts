import * as XLSX from 'xlsx';
import { formatDdMmYyyy, formatIstDateTime } from '@clothing-erp/shared';
import prisma from '../../config/database';
import { dateOnly } from '../../utils/ist';

/**
 * KAN-28: the Stock Adjustments report. Every MANUAL stock-out adjustment at
 * a branch (Inventory > Adjust stock, and stock corrected on the product
 * form), newest first, kept for good: the movement rows are never deleted, so
 * an article stays on this report after its stock reaches zero.
 *
 * Left out on purpose: sales, returns, exchanges, pending sales, transfers,
 * purchases and restocks (other movement types), stock takes, and the till's
 * automatic top-up for an oversold piece. Hand adjustments are stamped
 * `referenceType = 'manual_adjustment'` (and stock takes `'stock_take'`) from
 * KAN-28 on; older rows carry no stamp, so for them a stock take is told apart
 * by the "(found)" / "(shrinkage)" suffix it has always written into its note.
 *
 * Stock before and after are worked back from today's stock: after = current
 * quantity minus every later movement of that size at that branch. That is
 * exact while every stock change leaves a movement, which all of them do
 * except an Excel import that tops up an existing size.
 *
 * Prices are the article's as they stand today (variant override, else the
 * article): what the movement row does not keep.
 */
export interface StockAdjustmentRow {
  id: number;
  at: string;
  articleCode: string | null;
  name: string;
  barcode: string | null;
  sku: string;
  size: string;
  color: string;
  stockBefore: number;
  removed: number;
  stockAfter: number;
  purchasePrice: number | null;
  landingPrice: number | null;
  salePrice: number | null;
  mrp: number | null;
  /** Removed × landing price; null without a landing price. */
  valueRemoved: number | null;
  reason: string;
  user: string;
}

export interface StockAdjustmentQuery {
  from?: string;
  to?: string;
  zeroOnly?: boolean;
  search?: string;
}

const num = (v: unknown): number | null => (v == null ? null : Number(v));
const money = (v: number) => Math.round(v * 100) / 100;

export async function stockAdjustments(branchId: number, q: StockAdjustmentQuery = {}): Promise<StockAdjustmentRow[]> {
  // `from` and `to` are calendar days in India, both included.
  const from = q.from ? dateOnly(q.from) : null;
  const to = q.to ? dateOnly(q.to) : null;
  const search = q.search?.trim() ? `%${q.search.trim()}%` : null;

  const rows = await prisma.$queryRaw<any[]>`
    WITH moves AS (
      SELECT m.*,
             COALESCE(SUM(m.quantity) OVER (
               PARTITION BY m."variantId", m."branchId" ORDER BY m.id DESC
               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
             ), 0) AS later
      FROM inventory_movements m
      WHERE m."branchId" = ${branchId}
    )
    SELECT m.id, m."createdAt", m.quantity, m.notes, m.later,
           COALESCE(i.quantity, 0) AS current_qty,
           p."articleCode", p.name, v.barcode, v.sku, v.size, v.color,
           COALESCE(v."costOverride", p."costPrice") AS purchase_price,
           COALESCE(NULLIF(v."landingOverride", 0), NULLIF(p."landingPrice", 0)) AS landing_price,
           COALESCE(v."priceOverride", p."basePrice") AS sale_price,
           COALESCE(v."mrpOverride", p.mrp) AS mrp,
           TRIM(CONCAT(u."firstName", ' ', u."lastName")) AS user_name
    FROM moves m
    JOIN product_variants v ON v.id = m."variantId"
    JOIN products p ON p.id = v."productId"
    JOIN users u ON u.id = m."createdBy"
    LEFT JOIN inventory i ON i."variantId" = m."variantId" AND i."branchId" = m."branchId"
    WHERE m.type = 'adjustment'
      AND m.quantity < 0
      AND (
        m."referenceType" = 'manual_adjustment'
        OR (m."referenceType" IS NULL
            AND COALESCE(m.notes, '') NOT LIKE '% (found)'
            AND COALESCE(m.notes, '') NOT LIKE '% (shrinkage)')
      )
      AND (${from}::date IS NULL OR (m."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date >= ${from}::date)
      AND (${to}::date IS NULL OR (m."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date <= ${to}::date)
      AND (${search}::text IS NULL OR p.name ILIKE ${search} OR v.sku ILIKE ${search}
           OR v.barcode ILIKE ${search} OR p."articleCode" ILIKE ${search})
    ORDER BY m."createdAt" DESC, m.id DESC`;

  const out = rows.map((r): StockAdjustmentRow => {
    const removed = -Number(r.quantity);
    const stockAfter = Number(r.current_qty) - Number(r.later);
    const landing = num(r.landing_price);
    return {
      id: Number(r.id),
      at: new Date(r.createdAt).toISOString(),
      articleCode: r.articleCode ?? null,
      name: r.name,
      barcode: r.barcode ?? null,
      sku: r.sku,
      size: r.size,
      color: r.color,
      stockBefore: stockAfter + removed,
      removed,
      stockAfter,
      purchasePrice: num(r.purchase_price),
      landingPrice: landing,
      salePrice: num(r.sale_price),
      mrp: num(r.mrp),
      valueRemoved: landing != null ? money(landing * removed) : null,
      reason: r.notes || '',
      user: r.user_name || '',
    };
  });
  return q.zeroOnly ? out.filter((r) => r.stockAfter === 0) : out;
}

/** The same rows as an Excel workbook. Numbers stay numbers, dates read DD-MM-YYYY. */
export function stockAdjustmentsWorkbook(rows: StockAdjustmentRow[], label: string): Buffer {
  const head = [
    'Date', 'Article Code', 'Article', 'Barcode', 'SKU', 'Size', 'Colour',
    'Stock Before', 'Qty Removed', 'Stock After',
    'Purchase Price', 'Landing Price', 'Sale Price', 'MRP', 'Value Removed (landing)',
    'Reason', 'Adjusted By',
  ];
  const body = rows.map((r) => [
    formatIstDateTime(r.at), r.articleCode ?? '', r.name, r.barcode ?? '', r.sku, r.size, r.color,
    r.stockBefore, r.removed, r.stockAfter,
    r.purchasePrice, r.landingPrice, r.salePrice, r.mrp, r.valueRemoved,
    r.reason, r.user,
  ]);
  const totalRemoved = rows.reduce((n, r) => n + r.removed, 0);
  const totalValue = money(rows.reduce((n, r) => n + (r.valueRemoved ?? 0), 0));
  const sheet = XLSX.utils.aoa_to_sheet([
    [`Stock adjustments: ${label}`],
    [],
    head,
    ...body,
    [],
    ['Total', '', '', '', '', '', '', '', totalRemoved, '', '', '', '', '', totalValue],
  ]);
  sheet['!cols'] = [18, 10, 28, 14, 22, 8, 12, 10, 10, 10, 12, 12, 12, 10, 16, 32, 18].map((wch) => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'Stock Adjustments');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export function stockAdjustmentsLabel(q: StockAdjustmentQuery): string {
  const range = q.from || q.to
    ? `${q.from ? formatDdMmYyyy(q.from) : 'start'} to ${q.to ? formatDdMmYyyy(q.to) : 'today'}`
    : 'all dates';
  return q.zeroOnly ? `${range}, went to zero` : range;
}
