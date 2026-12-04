import { STANDARD_DISCOUNT_PCT, floorPrice, suggestedMrp } from '@clothing-erp/shared';

/**
 * KAN-22: the product page suggests a Floor Sale Price (landing + this month's
 * add-on, the Floor Price page's own floor) and an MRP that still reaches it
 * after the usual 10% discount.
 */
describe('product pricing guidance (KAN-22)', () => {
  it("matches the ticket's example: landing 750 + add-on 450", () => {
    const floor = floorPrice(750, 450)!;
    expect(floor).toBe(1200);
    expect(suggestedMrp(floor)).toBe(1334); // 1,333.33 rounded up
  });

  it('never lets the usual discount land below the floor', () => {
    for (const floor of [460, 715, 1200, 1235, 2995, 4560]) {
      const mrp = suggestedMrp(floor)!;
      expect(mrp * (1 - STANDARD_DISCOUNT_PCT / 100)).toBeGreaterThanOrEqual(floor);
      // ...and is the smallest whole rupee that does.
      expect((mrp - 1) * (1 - STANDARD_DISCOUNT_PCT / 100)).toBeLessThan(floor);
    }
  });

  it('does not push an exact division up a rupee', () => {
    expect(suggestedMrp(1350)).toBe(1500);
    expect(suggestedMrp(900)).toBe(1000);
  });

  it('gives nothing without a floor', () => {
    expect(suggestedMrp(null)).toBeNull();
    expect(suggestedMrp(0)).toBeNull();
    expect(suggestedMrp(undefined)).toBeNull();
  });
});
