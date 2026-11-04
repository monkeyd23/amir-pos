import { priceRange } from '../price-range';

describe('priceRange', () => {
  it('leads with the cheapest size, and its own MRP', () => {
    // Size 24 at 1100 (MRP 1230), size 30 at 1150 (MRP 1280): article 196.
    expect(priceRange([
      { price: 1150, mrp: 1280 },
      { price: 1100, mrp: 1230 },
      { price: 1150, mrp: 1280 },
    ])).toEqual({ priceFrom: 1100, priceTo: 1150, mrpFrom: 1230 });
  });

  it('never pairs one size\'s price with another size\'s MRP', () => {
    // Lowest price 900 belongs to MRP 1500; the lowest MRP (1000) is another size.
    expect(priceRange([
      { price: 900, mrp: 1500 },
      { price: 950, mrp: 1000 },
    ])).toEqual({ priceFrom: 900, priceTo: 950, mrpFrom: 1500 });
  });

  it('is zero for a product with no sizes', () => {
    expect(priceRange([])).toEqual({ priceFrom: 0, priceTo: 0, mrpFrom: 0 });
  });
});
