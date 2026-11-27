import {
  DEFAULT_RECOVERY_MARKUP_PCT,
  canSeeLandingCost,
  floorPrice,
  gradePrice,
  maxDiscountPct,
  normaliseRecoveryMarkupPct,
} from '@clothing-erp/shared';
import { floorGuidanceFor } from '../discount-guidance';

/**
 * KAN-8: floor price and colours on the billing screen. The cases are the
 * ticket's own acceptance tests, at RECOVERY_MARKUP_PCT = 52.
 */
describe('discount guidance', () => {
  const MARKUP = 52;

  describe('article 1: landing 400, sale price 720', () => {
    const guidance = { landingCost: 400, floorPrice: floorPrice(400, MARKUP)! };

    it('floors at 610 with a 15.3% maximum discount', () => {
      expect(guidance.floorPrice).toBe(610);
      expect(maxDiscountPct(610, 720).toFixed(1)).toBe('15.3');
    });

    it.each([
      [648, 'green', 0],
      [612, 'green', 0],
      [590, 'amber', 20],
      [380, 'red', 20],
    ])('final price %d is %s', (price, level, shortfall) => {
      expect(gradePrice(price, guidance)).toEqual({ level, shortfall });
    });
  });

  describe('article 2: landing 300, sale price 480', () => {
    const guidance = { landingCost: 300, floorPrice: floorPrice(300, MARKUP)! };

    it('floors at 460 with a 4.2% maximum discount', () => {
      expect(guidance.floorPrice).toBe(460);
      expect(maxDiscountPct(460, 480).toFixed(1)).toBe('4.2');
    });

    it.each([
      [480, 'green', 0],
      [432, 'amber', 28],
      [290, 'red', 10],
    ])('final price %d is %s', (price, level, shortfall) => {
      expect(gradePrice(price, guidance)).toEqual({ level, shortfall });
    });
  });

  it('grades exactly at the floor and at landing cost on the kinder side', () => {
    const guidance = { landingCost: 400, floorPrice: 610 };
    expect(gradePrice(610, guidance).level).toBe('green');
    expect(gradePrice(400, guidance).level).toBe('amber');
    expect(gradePrice(399.99, guidance)).toEqual({ level: 'red', shortfall: 0.01 });
  });

  it('ignores float tails: 500 × 1.52 is 760, not 765', () => {
    expect(floorPrice(500, MARKUP)).toBe(760);
    expect(floorPrice(250, MARKUP)).toBe(380);
  });

  it('rounds any part of ₹5 up', () => {
    expect(floorPrice(300.01, MARKUP)).toBe(460); // 456.02
    expect(floorPrice(302, MARKUP)).toBe(460); // 459.04
    expect(floorPrice(303, MARKUP)).toBe(465); // 460.56
  });

  it('shows Max disc 0% when the sale price is already under the floor', () => {
    expect(maxDiscountPct(610, 600)).toBe(0);
    expect(maxDiscountPct(610, 0)).toBe(0);
  });

  it('gives no floor without a landing cost', () => {
    expect(floorPrice(null, MARKUP)).toBeNull();
    expect(floorPrice(0, MARKUP)).toBeNull();
    expect(floorPrice(undefined, MARKUP)).toBeNull();
  });

  it('falls back to 52% on an unusable stored markup', () => {
    expect(normaliseRecoveryMarkupPct(40)).toBe(40);
    expect(normaliseRecoveryMarkupPct('60.5')).toBe(60.5);
    expect(normaliseRecoveryMarkupPct(-1)).toBe(DEFAULT_RECOVERY_MARKUP_PCT);
    expect(normaliseRecoveryMarkupPct('')).toBe(DEFAULT_RECOVERY_MARKUP_PCT);
    expect(normaliseRecoveryMarkupPct(null)).toBe(DEFAULT_RECOVERY_MARKUP_PCT);
  });

  it('shows guidance only to roles that may see landing cost', () => {
    expect(canSeeLandingCost('owner')).toBe(true);
    expect(canSeeLandingCost('manager')).toBe(true);
    for (const role of ['supervisor', 'cashier', 'staff', undefined]) {
      expect(canSeeLandingCost(role)).toBe(false);
    }
  });

  describe('floorGuidanceFor', () => {
    const opts = { isClearance: false, markupPct: MARKUP };

    it('reads the variant landing cost first, then the product', () => {
      expect(floorGuidanceFor({ landingOverride: 400, product: { landingPrice: 300 } }, opts)).toEqual({
        landingCost: 400,
        floorPrice: 610,
      });
      expect(floorGuidanceFor({ landingOverride: null, product: { landingPrice: 300 } }, opts)).toEqual({
        landingCost: 300,
        floorPrice: 460,
      });
    });

    it('gives nothing without a landing cost, or on a clearance line', () => {
      expect(floorGuidanceFor({ landingOverride: null, product: { landingPrice: null } }, opts)).toBeNull();
      expect(floorGuidanceFor({ landingOverride: 0, product: { landingPrice: 300 } }, opts)).toBeNull();
      expect(
        floorGuidanceFor({ landingOverride: 400, product: {} }, { ...opts, isClearance: true })
      ).toBeNull();
    });
  });
});
