import { agingBucket, StockRow } from '@clothing-erp/shared';
import prisma from '../../config/database';
import { tradingDayAt } from '../../utils/business-date';
import { ymdOf } from '../../utils/ist';
import { daysBetween } from '../dashboard/periods';

/**
 * The Real Time Inventory Report (KAN-11): every variant in stock at the
 * branch, read live, one query per request. No snapshot table, so the report
 * is always the shelf as it stands.
 *
 * Prices follow the variant's own price stack with the article as the
 * fallback (CLAUDE.md §3). Landing Cost is the same landing field the P&L and
 * the dashboard use (variant landing, else the article's landing price), and
 * it NEVER falls back to cost price: a variant with none is listed with a
 * blank value and left out of the value totals.
 *
 * Purchase Date is the day the variant was added into the inventory (its
 * stock row's creation, India time), as the store defined it. Age counts
 * from the last bill that sold the variant, else from that day.
 */
export async function stockReport(branchId: number, now = new Date()): Promise<{ asOf: string; rows: StockRow[] }> {
  const asOf = ymdOf(tradingDayAt(now));
  const raw = await prisma.$queryRaw<any[]>`
    SELECT
      v.id AS variant_id,
      p."articleCode" AS article_code,
      p.name,
      c.name AS category,
      v.size,
      v.color,
      v.barcode,
      v.sku,
      i.quantity,
      COALESCE(NULLIF(v."costOverride", 0), NULLIF(p."costPrice", 0)) AS cost_price,
      COALESCE(NULLIF(v."landingOverride", 0), NULLIF(p."landingPrice", 0)) AS landing_cost,
      COALESCE(NULLIF(v."priceOverride", 0), NULLIF(p."basePrice", 0)) AS selling_price,
      COALESCE(NULLIF(v."mrpOverride", 0), NULLIF(p.mrp, 0)) AS mrp,
      to_char((i."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS purchase_date,
      to_char(ls.d, 'YYYY-MM-DD') AS last_sale_date
    FROM inventory i
    JOIN product_variants v ON v.id = i."variantId"
    JOIN products p ON p.id = v."productId"
    JOIN categories c ON c.id = p."categoryId"
    LEFT JOIN LATERAL (
      SELECT MAX(s."businessDate") AS d
      FROM sale_items si JOIN sales s ON s.id = si."saleId"
      WHERE si."variantId" = v.id AND s."branchId" = i."branchId" AND s.status <> 'void'
    ) ls ON true
    WHERE i."branchId" = ${branchId} AND i.quantity > 0`;

  const num = (x: unknown) => (x == null ? null : Number(x));
  const rows = raw.map((r): StockRow => {
    const from = r.last_sale_date ?? r.purchase_date;
    const ageDays = Math.max(0, daysBetween(from, asOf));
    const landingCost = num(r.landing_cost);
    const qty = Number(r.quantity);
    return {
      variantId: Number(r.variant_id),
      articleCode: r.article_code,
      name: r.name,
      category: r.category,
      size: r.size,
      color: r.color,
      barcode: r.barcode,
      sku: r.sku,
      qty,
      costPrice: num(r.cost_price),
      landingCost,
      sellingPrice: num(r.selling_price),
      mrp: num(r.mrp),
      purchaseDate: r.purchase_date,
      lastSaleDate: r.last_sale_date,
      ageDays,
      bucket: agingBucket(ageDays),
      stockValue: landingCost != null ? Math.round(landingCost * qty * 100) / 100 : null,
    };
  });
  return { asOf, rows };
}
