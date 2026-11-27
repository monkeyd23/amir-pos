import { guidanceSummary, lineGuidance } from './line-guidance';

/** KAN-8 acceptance cases, at a 52% recovery markup. */
describe('lineGuidance', () => {
  const article1 = { guidance: { landingCost: 400, floorPrice: 610 }, unitPrice: 720, quantity: 1 };
  const article2 = { guidance: { landingCost: 300, floorPrice: 460 }, unitPrice: 480, quantity: 1 };

  it('prints the floor and the maximum discount off the Sale Price', () => {
    const v = lineGuidance(article1, 720)!;
    expect(v.floorPrice).toBe(610);
    expect(v.maxDiscountPct.toFixed(1)).toBe('15.3');
    expect(lineGuidance(article2, 480)!.maxDiscountPct.toFixed(1)).toBe('4.2');
  });

  it('grades the final unit price', () => {
    expect(lineGuidance(article1, 648)!.level).toBe('green');
    expect(lineGuidance(article1, 590)).toEqual(jasmine.objectContaining({ level: 'amber', shortfall: 20 }));
    expect(lineGuidance(article1, 380)).toEqual(jasmine.objectContaining({ level: 'red', shortfall: 20 }));
  });

  it('grades per unit on a multi-piece line', () => {
    const v = lineGuidance({ ...article2, quantity: 2 }, 864)!; // 432 each
    expect(v.finalUnitPrice).toBe(432);
    expect(v).toEqual(jasmine.objectContaining({ level: 'amber', shortfall: 28 }));
  });

  it('colours each line on its own share of a bill discount', () => {
    // 720 + 480 with ₹120 off the bill: 72 and 48.
    expect(lineGuidance(article1, 648)!.level).toBe('green');
    expect(lineGuidance(article2, 432)).toEqual(jasmine.objectContaining({ level: 'amber', shortfall: 28 }));
  });

  it('shows nothing on a clearance line or without a landing cost', () => {
    expect(lineGuidance({ ...article1, isClearance: true }, 300)).toBeNull();
    expect(lineGuidance({ ...article1, guidance: null }, 300)).toBeNull();
  });

  it('counts amber and red lines for the Owner PIN prompt', () => {
    const views = [lineGuidance(article1, 590), lineGuidance(article2, 290), lineGuidance(article1, 700), null];
    expect(guidanceSummary(views)).toEqual({ belowFloor: 1, belowCost: 1 });
  });
});
