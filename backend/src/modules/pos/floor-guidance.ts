/**
 * KAN-24: the floor a scan carries to the billing screen, so the till can say
 * how far each line's final price sits above or below it. The floor is the
 * Finance > Floor Price page's own figure: landing + this month's add-on,
 * rounded up to ₹5 (`floorPrice` in shared/src/fixed-costs.ts), worked out
 * live so a new salary or rent revision moves it at once.
 *
 * Guidance only: nothing reads it to allow or refuse a sale.
 */
import { canSeeLandingCost, floorAddOn, floorPrice } from '@clothing-erp/shared';
import { currentFloorRecovery } from '../finance/floor';

/**
 * This month's add-on, or null when this viewer gets no guidance. A failure
 * to work it out drops the guidance, never the scan.
 */
export async function floorAddOnFor(role: string | null | undefined, branchId: number): Promise<number | null> {
  if (!canSeeLandingCost(role)) return null;
  try {
    return floorAddOn(await currentFloorRecovery(branchId));
  } catch (error) {
    console.error('Floor price guidance unavailable:', error);
    return null;
  }
}

/** The line's floor, or null: no add-on for this viewer, no landing price, or a clearance line. */
export function lineFloor(landingCost: number | null, addOn: number | null, isClearance: boolean): number | null {
  if (addOn == null || isClearance || landingCost == null) return null;
  return floorPrice(landingCost, addOn);
}
