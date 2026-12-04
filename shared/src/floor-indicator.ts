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
