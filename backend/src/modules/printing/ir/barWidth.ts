import { LabelElement } from './types';

/**
 * Narrow-bar (module) width of a linear barcode, in printer dots.
 *
 * Thermal printers can only widen a barcode by whole dots per bar, so this is
 * the honest unit for "make the barcode wider": 2 dots is what every driver
 * printed before the setting existed, and stays the default. QR codes ignore it.
 */
export const DEFAULT_BAR_WIDTH_DOTS = 2;
export const MIN_BAR_WIDTH_DOTS = 1;
export const MAX_BAR_WIDTH_DOTS = 6;

export function barWidthDots(el: LabelElement): number {
  const n = Math.round(el.barWidthDots ?? DEFAULT_BAR_WIDTH_DOTS);
  if (!Number.isFinite(n)) return DEFAULT_BAR_WIDTH_DOTS;
  return Math.min(MAX_BAR_WIDTH_DOTS, Math.max(MIN_BAR_WIDTH_DOTS, n));
}
