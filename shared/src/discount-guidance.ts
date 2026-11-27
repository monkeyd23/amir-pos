/**
 * KAN-8: discount guidance on the billing screen.
 *
 * The floor is the lowest price an article can go at and still carry its
 * share of the shop's fixed costs (rent, staff, electricity): its landing cost
 * marked up by one owner-set percentage, rounded UP to the next ₹5.
 *
 * Guidance only. Nothing here ever blocks a sale or asks for a PIN; the
 * billing screen colours each line's final unit price against the floor and
 * the landing cost, and that is all.
 *
 * In `shared/` because the server works out the floor when an article is
 * scanned (it owns the setting and decides who may see landing cost) and the
 * till grades the price live as discounts are typed. Both must use the same
 * arithmetic.
 */

export const RECOVERY_MARKUP_SETTING = 'recoveryMarkupPct';
export const DEFAULT_RECOVERY_MARKUP_PCT = 52;
export const MAX_RECOVERY_MARKUP_PCT = 1000;

/** What a scan carries for a line the viewer may see guidance on. */
export interface FloorGuidance {
  landingCost: number;
  floorPrice: number;
}

export type GuidanceLevel = 'green' | 'amber' | 'red';

export interface PriceGrade {
  level: GuidanceLevel;
  /** Rupees under the floor (amber) or under landing cost (red); 0 on green. */
  shortfall: number;
}

/** A stored setting is JSON: fall back to the default on anything unusable. */
export function normaliseRecoveryMarkupPct(value: unknown): number {
  if (typeof value !== 'number' && typeof value !== 'string') return DEFAULT_RECOVERY_MARKUP_PCT;
  const pct = value === '' ? NaN : Number(value);
  if (!Number.isFinite(pct) || pct < 0 || pct > MAX_RECOVERY_MARKUP_PCT) {
    return DEFAULT_RECOVERY_MARKUP_PCT;
  }
  return pct;
}

const toPaise = (rupees: number): number => Math.round(rupees * 100);

/**
 * CEIL_TO_5(landing × (1 + markup / 100)), worked in whole paise so that
 * 500 × 1.52 lands on ₹760 and not on ₹765 through a stray float tail.
 * Null when there is no usable landing cost: such a line gets no guidance.
 */
export function floorPrice(landingCost: number | null | undefined, markupPct: number): number | null {
  const landing = Number(landingCost);
  if (!Number.isFinite(landing) || landing <= 0) return null;
  const paise = Math.round(landing * (100 + markupPct));
  return Math.ceil(paise / 500) * 5;
}

/** MAX(0, (1 − floor / sale price) × 100), unrounded. */
export function maxDiscountPct(floor: number, salePrice: number): number {
  if (!(salePrice > 0)) return 0;
  return Math.max(0, (1 - floor / salePrice) * 100);
}

/** Grade a line's final unit price against its floor and landing cost. */
export function gradePrice(finalUnitPrice: number, guidance: FloorGuidance): PriceGrade {
  const price = toPaise(finalUnitPrice);
  const floor = toPaise(guidance.floorPrice);
  const landing = toPaise(guidance.landingCost);
  if (price >= floor) return { level: 'green', shortfall: 0 };
  if (price >= landing) return { level: 'amber', shortfall: (floor - price) / 100 };
  return { level: 'red', shortfall: (landing - price) / 100 };
}

/**
 * Who may see the floor and the colours: whoever may see landing cost today,
 * which is the Owner and the Manager (the billing roles never reach the
 * inventory screens that show it). The server applies this before sending any
 * guidance, so a cashier's browser never receives a landing cost at all.
 */
export const LANDING_COST_ROLES: readonly string[] = ['owner', 'manager'];

export function canSeeLandingCost(role: string | null | undefined): boolean {
  return !!role && LANDING_COST_ROLES.includes(role);
}
