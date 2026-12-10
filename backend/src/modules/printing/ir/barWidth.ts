import * as bwipjs from 'bwip-js';
import { LabelElement } from './types';

/**
 * Narrow-bar (module) width of a linear barcode, in printer dots.
 *
 * Thermal printers can only widen a barcode by whole dots per bar, so this is
 * the honest unit for "make the barcode wider": 2 dots is what every driver
 * printed before the setting existed, and stays the default. QR codes ignore it.
 *
 * A barcode can carry either a step (`barWidthDots`) or a width typed in mm
 * (`widthMm`). A thermal printer cannot hit an arbitrary mm width with bars
 * that still scan (every bar must be the same whole number of dots), so a
 * typed width prints at the widest step that fits inside it. The PDF driver
 * prints a typed width exactly. The designer mirrors this rule
 * (`label-designer/barcode-width.ts`) to tell staff what will really print.
 */
export const DEFAULT_BAR_WIDTH_DOTS = 2;
export const MIN_BAR_WIDTH_DOTS = 1;
export const MAX_BAR_WIDTH_DOTS = 6;

function clampDots(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_BAR_WIDTH_DOTS;
  return Math.min(MAX_BAR_WIDTH_DOTS, Math.max(MIN_BAR_WIDTH_DOTS, Math.round(n)));
}

/** Width of the symbol in modules (quiet zones excluded), or null if it cannot be encoded. */
export function linearModules(el: LabelElement, text: string): number | null {
  const type = el.barcodeType ?? 'code128';
  if (type === 'qr') return null;
  try {
    const arr = (bwipjs as any).raw({ bcid: type, text });
    const sbs = Array.isArray(arr) && arr.length === 1 ? arr[0]?.sbs : null;
    if (!Array.isArray(sbs) || sbs.length === 0) return null;
    return sbs.reduce((sum: number, w: number) => sum + w, 0);
  } catch {
    return null;
  }
}

/**
 * Dots per narrow bar for this element and barcode text. `text` and `dpi` are
 * only needed to turn a typed mm width into the widest step that fits.
 */
export function barWidthDots(el: LabelElement, text?: string, dpi?: number): number {
  if (el.barWidthDots) return clampDots(el.barWidthDots);
  if (el.widthMm && text && dpi) {
    const modules = linearModules(el, text);
    if (modules) return clampDots(Math.floor((el.widthMm * dpi) / 25.4 / modules));
  }
  return DEFAULT_BAR_WIDTH_DOTS;
}
