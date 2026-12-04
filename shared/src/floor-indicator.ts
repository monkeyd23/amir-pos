/**
 * KAN-24: how a line's final price sits against its floor, for the billing
 * screen. Worked in whole paise so ₹1,200.00 against a ₹1,200 floor reads "at
 * floor", never "₹0.00 below" through a stray float tail. Display only.
 */
export type FloorStanding = 'above' | 'at' | 'below';

export interface FloorGap {
  standing: FloorStanding;
  /** Rupees above (or below) the floor; 0 when at it. */
  difference: number;
}

export function floorGap(finalUnitPrice: number, floorPrice: number): FloorGap {
  const price = Math.round(finalUnitPrice * 100);
  const floor = Math.round(floorPrice * 100);
  if (price === floor) return { standing: 'at', difference: 0 };
  return { standing: price > floor ? 'above' : 'below', difference: Math.abs(price - floor) / 100 };
}

/**
 * The most that can come off the MRP and still land at or above the floor:
 * (1 − floor ÷ MRP) × 100, rounded DOWN to one decimal so the figure shown can
 * never take the price under the floor. 0 when the MRP is already at or under
 * it, null without an MRP. MRP ₹1,334 over a ₹1,200 floor → 10.0%.
 */
export function maxDiscountOnMrpPct(mrp: number | null | undefined, floorPrice: number): number | null {
  const tag = Number(mrp);
  if (!Number.isFinite(tag) || tag <= 0) return null;
  const mrpPaise = Math.round(tag * 100);
  const floorPaise = Math.round(floorPrice * 100);
  if (floorPaise >= mrpPaise) return 0;
  // Tenths of a percent, worked in integers so no float tail rounds it up.
  return Math.floor(((mrpPaise - floorPaise) * 1000) / mrpPaise) / 10;
}
