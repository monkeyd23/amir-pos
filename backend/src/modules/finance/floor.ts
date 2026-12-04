/**
 * KAN-12: the dynamic floor price.
 *
 *   recovery per article = this month's fixed commitment ÷ expected articles sold
 *   floor                = CEIL_TO_5(landing cost + recovery + variable cost per article)
 *
 * Read live on every call: hiring someone, a pay rise, a leaving date or a rent
 * revision moves the commitment, and with it every floor, the moment it is
 * saved. The expected article count is the owner's figure, or the last 30
 * trading days' actual when none is set. Display only: no selling price or
 * bill is ever changed by it.
 */
import {
  DEFAULT_FLOOR_PRICE_CONFIG,
  FLOOR_PRICE_SETTING,
  FloorPriceConfig,
  FloorRecovery,
  floorAddOn,
  floorPrice,
  floorRecovery,
  normaliseFloorPriceConfig,
} from '@clothing-erp/shared';
import prisma from '../../config/database';
import { tradingDayAt } from '../../utils/business-date';
import { istThisMonth, ymdOf } from '../../utils/ist';
import { getSetting, setSetting } from '../settings/service';
import { monthCommitments } from './commitments';

export async function floorPriceConfig(): Promise<FloorPriceConfig> {
  return normaliseFloorPriceConfig(await getSetting<unknown>(FLOOR_PRICE_SETTING, DEFAULT_FLOOR_PRICE_CONFIG));
}

export async function saveFloorPriceConfig(input: Partial<FloorPriceConfig>): Promise<FloorPriceConfig> {
  const config = normaliseFloorPriceConfig({ ...(await floorPriceConfig()), ...input });
  await setSetting(FLOOR_PRICE_SETTING, config);
  return config;
}

/** Pieces sold over the last 30 trading days (net of nothing: a sale is a sale). */
export async function articlesSoldLast30Days(branchId: number, now = new Date()): Promise<number> {
  const today = tradingDayAt(now);
  const from = new Date(today.getTime() - 29 * 86400000);
  const rows = await prisma.$queryRaw<{ units: bigint | number | null }[]>`
    SELECT COALESCE(SUM(si.quantity), 0) AS units
    FROM sale_items si JOIN sales s ON s.id = si."saleId"
    WHERE s."branchId" = ${branchId} AND s.status <> 'void'
      AND s."businessDate" BETWEEN ${from} AND ${today}`;
  return Number(rows[0]?.units ?? 0);
}

/** This month's recovery per article, with every figure that went into it. */
export async function currentFloorRecovery(branchId: number): Promise<FloorRecovery & { month: string; articlesSoldLast30Days: number }> {
  const month = istThisMonth();
  const [commitments, config, sold] = await Promise.all([
    monthCommitments(month, branchId),
    floorPriceConfig(),
    articlesSoldLast30Days(branchId),
  ]);
  return {
    month,
    articlesSoldLast30Days: sold,
    ...floorRecovery({ monthlyFixedExpenses: commitments.totals.fixedCommitment, config, articlesSoldLast30Days: sold }),
  };
}

/** What every article adds to its landing cost for its floor this month (KAN-22). */
export async function currentFloorAddOn(branchId: number) {
  const recovery = await currentFloorRecovery(branchId);
  return {
    month: recovery.month,
    recoveryPerArticle: recovery.recoveryPerArticle,
    variableCostPerArticle: recovery.variableCostPerArticle,
    addOnPerArticle: floorAddOn(recovery),
  };
}

/**
 * Every SKU with stock or a price, graded against its floor. Landing cost is
 * the variant's landing cost, else the article's.
 */
export async function floorPriceList(
  branchId: number,
  query: { search?: string; belowOnly?: boolean; page?: number; limit?: number }
) {
  const recovery = await currentFloorRecovery(branchId);
  const addOn = floorAddOn(recovery);
  const search = query.search?.trim() ? `%${query.search.trim()}%` : null;
  const rows = await prisma.$queryRaw<any[]>`
    SELECT v.id AS variant_id, p.id AS product_id, p."articleCode" AS article_code, p.name, v.size, v.color, v.sku, v.barcode,
           COALESCE(i.quantity, 0) AS qty,
           COALESCE(NULLIF(v."landingOverride", 0), NULLIF(p."landingPrice", 0)) AS landing_cost,
           COALESCE(NULLIF(v."priceOverride", 0), NULLIF(p."basePrice", 0)) AS sale_price,
           COALESCE(NULLIF(v."mrpOverride", 0), NULLIF(p.mrp, 0)) AS mrp
    FROM product_variants v
    JOIN products p ON p.id = v."productId"
    LEFT JOIN inventory i ON i."variantId" = v.id AND i."branchId" = ${branchId}
    WHERE v."isActive" = true
      -- KAN-26: a switched-off article is still graded while it has stock here.
      AND (p."isActive" = true OR COALESCE(i.quantity, 0) > 0)
      AND (${search}::text IS NULL OR p.name ILIKE ${search} OR v.sku ILIKE ${search} OR v.barcode ILIKE ${search} OR p."articleCode" ILIKE ${search})
    ORDER BY COALESCE(i.quantity, 0) > 0 DESC, p.name, v.size, v.color`;

  const all = rows.map((r) => {
    const landingCost = r.landing_cost == null ? null : Number(r.landing_cost);
    const salePrice = r.sale_price == null ? null : Number(r.sale_price);
    const floor = floorPrice(landingCost, addOn);
    return {
      variantId: Number(r.variant_id),
      productId: Number(r.product_id),
      articleCode: r.article_code,
      name: r.name,
      size: r.size,
      color: r.color,
      sku: r.sku,
      barcode: r.barcode,
      qty: Number(r.qty),
      landingCost,
      salePrice,
      mrp: r.mrp == null ? null : Number(r.mrp),
      floorPrice: floor,
      /** Sale price minus floor: negative means the shelf price is under the floor. */
      headroom: floor != null && salePrice != null ? Math.round((salePrice - floor) * 100) / 100 : null,
    };
  });
  const filtered = query.belowOnly ? all.filter((r) => r.headroom != null && r.headroom < 0) : all;
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const page = Math.max(query.page ?? 1, 1);
  return {
    recovery: { ...recovery, addOnPerArticle: addOn },
    summary: {
      skus: all.length,
      withoutLandingCost: all.filter((r) => r.landingCost == null).length,
      belowFloor: all.filter((r) => r.headroom != null && r.headroom < 0).length,
    },
    data: filtered.slice((page - 1) * limit, page * limit),
    meta: { total: filtered.length, page, limit, totalPages: Math.max(1, Math.ceil(filtered.length / limit)) },
    asOf: ymdOf(tradingDayAt()),
  };
}
