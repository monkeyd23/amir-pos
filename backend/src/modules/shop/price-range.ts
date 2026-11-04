/**
 * The "from" price a card or a product page leads with, when sizes are priced
 * differently.
 *
 * The struck-through MRP must belong to the SAME size as the price beside it.
 * Taking the lowest price and the lowest MRP separately can pair one size's
 * price with another size's MRP, and the "% off" then describes no real piece.
 */
export interface PricedSize {
  price: number;
  mrp: number;
}

export function priceRange(sizes: PricedSize[]): { priceFrom: number; priceTo: number; mrpFrom: number } {
  if (sizes.length === 0) return { priceFrom: 0, priceTo: 0, mrpFrom: 0 };
  const cheapest = sizes.reduce((best, s) =>
    s.price < best.price || (s.price === best.price && s.mrp < best.mrp) ? s : best
  );
  return {
    priceFrom: cheapest.price,
    priceTo: Math.max(...sizes.map((s) => s.price)),
    mrpFrom: cheapest.mrp,
  };
}
