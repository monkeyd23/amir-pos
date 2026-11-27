/**
 * KAN-8: the floor-price guidance a scan carries to the billing screen. The
 * arithmetic is `shared/src/discount-guidance.ts`; this file only reads the
 * owner's markup setting and decides which lines and viewers get guidance.
 */
import {
  DEFAULT_RECOVERY_MARKUP_PCT,
  FloorGuidance,
  RECOVERY_MARKUP_SETTING,
  canSeeLandingCost,
  floorPrice,
  normaliseRecoveryMarkupPct,
} from '@clothing-erp/shared';
import { getSetting } from '../settings/service';

export async function recoveryMarkupPct(): Promise<number> {
  return normaliseRecoveryMarkupPct(
    await getSetting<unknown>(RECOVERY_MARKUP_SETTING, DEFAULT_RECOVERY_MARKUP_PCT)
  );
}

interface LandedVariant {
  landingOverride?: { toString(): string } | null;
  product: { landingPrice?: { toString(): string } | null };
}

/**
 * Null when there is nothing to show: no landing cost on the SKU, a clearance
 * line (its price is fixed, so there is nothing to guide), or a viewer who may
 * not see landing cost. Landing cost only, never the purchase cost: the ticket
 * asks for the Landing Cost stored on the SKU and no guidance without one.
 */
export function floorGuidanceFor(
  variant: LandedVariant,
  opts: { isClearance: boolean; markupPct: number }
): FloorGuidance | null {
  if (opts.isClearance) return null;
  const raw = variant.landingOverride ?? variant.product.landingPrice;
  const landingCost = raw == null ? 0 : Math.round(Number(raw) * 100) / 100;
  const floor = floorPrice(landingCost, opts.markupPct);
  return floor == null ? null : { landingCost, floorPrice: floor };
}

/** The markup to price guidance with, or null when this viewer gets none. */
export async function guidanceMarkupFor(role: string | null | undefined): Promise<number | null> {
  return canSeeLandingCost(role) ? recoveryMarkupPct() : null;
}
