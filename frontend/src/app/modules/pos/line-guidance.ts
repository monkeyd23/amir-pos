import { FloorGuidance, GuidanceLevel, gradePrice, maxDiscountPct } from '@clothing-erp/shared';

/**
 * KAN-8: what the billing screen prints under a line for the owner: its floor
 * and how far it may be discounted, and how its final unit price grades
 * against the floor and the landing cost. Display only; nothing reads it to
 * allow or refuse anything.
 */
export interface LineGuidanceView {
  floorPrice: number;
  maxDiscountPct: number;
  finalUnitPrice: number;
  level: GuidanceLevel;
  shortfall: number;
}

export interface GuidedLine {
  guidance?: FloorGuidance | null;
  isClearance?: boolean;
  /** The Sale Price pulled at scan, before any discount. */
  unitPrice: number;
  quantity: number;
}

/**
 * `lineTotal` is what the line actually charges once its own discounts and
 * its share of every bill-level discount are in (the terminal's
 * `getLineTotal`, apportioned the same way checkout does), so the colour moves
 * as the cashier types.
 */
export function lineGuidance(line: GuidedLine, lineTotal: number): LineGuidanceView | null {
  if (line.isClearance || !line.guidance || line.quantity <= 0) return null;
  const finalUnitPrice = Math.round((lineTotal / line.quantity) * 100) / 100;
  const grade = gradePrice(finalUnitPrice, line.guidance);
  return {
    floorPrice: line.guidance.floorPrice,
    maxDiscountPct: maxDiscountPct(line.guidance.floorPrice, line.unitPrice),
    finalUnitPrice,
    level: grade.level,
    shortfall: grade.shortfall,
  };
}

/** "{N} lines below floor · {M} lines below cost": amber and red lines. */
export function guidanceSummary(views: (LineGuidanceView | null)[]): { belowFloor: number; belowCost: number } {
  let belowFloor = 0;
  let belowCost = 0;
  for (const v of views) {
    if (v?.level === 'amber') belowFloor++;
    else if (v?.level === 'red') belowCost++;
  }
  return { belowFloor, belowCost };
}
