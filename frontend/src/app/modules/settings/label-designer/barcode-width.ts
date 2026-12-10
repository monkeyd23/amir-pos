/**
 * How wide a barcode will print, for the label designer's preview and its
 * "Barcode Width" picker. The printers encode the barcode themselves, so this
 * only has to count modules (the narrowest bar) the way they will.
 *
 * Mirrors the backend drivers: a linear barcode prints `barWidthDots` printer
 * dots per module (2 when unset), and the PDF driver, when nothing is set,
 * auto-fits a module between 0.19 and 0.33 mm (`barcodeUnitMm` in
 * `backend/src/modules/printing/drivers/pdf.driver.ts`). A width typed in mm
 * (`widthMm`) prints exactly on PDF; a thermal printer prints the widest
 * whole-dot step that fits inside it (`backend/src/modules/printing/ir/barWidth.ts`),
 * because bars that are not all the same whole number of dots do not scan reliably.
 */

export type LinearBarcodeType = 'code128' | 'code39' | 'ean13' | 'ean8' | 'upca';

export const DEFAULT_BAR_WIDTH_DOTS = 2;
export const BAR_WIDTH_CHOICES = [1, 2, 3, 4, 5, 6];

/**
 * Code 128 symbol count with the cheapest mix of code sets B and C (C packs
 * two digits per symbol), which is what printers in automatic mode choose.
 * Code set A only matters for control characters, which a barcode never has.
 */
function code128Symbols(text: string): number {
  const n = text.length;
  const isDigit = (i: number) => i < n && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57;
  // best[i] = [in B, in C]: fewest data symbols to encode text[i..] from that set.
  const INF = Number.MAX_SAFE_INTEGER;
  const best: [number, number][] = Array.from({ length: n + 1 }, () => [INF, INF]);
  best[n] = [0, 0];
  for (let i = n - 1; i >= 0; i--) {
    // B takes one character per symbol, C two digits; changing set costs a symbol.
    const stayB = 1 + best[i + 1][0];
    const stayC = isDigit(i) && isDigit(i + 1) ? 1 + best[i + 2][1] : INF;
    best[i] = [Math.min(stayB, stayC === INF ? INF : stayC + 1), Math.min(stayC, stayB + 1)];
  }
  // The start symbol picks the first set for free.
  return Math.min(best[0][0], best[0][1]);
}

/** Width of the symbol in modules, quiet zones excluded. */
export function barcodeModules(type: LinearBarcodeType, text: string, code39Ratio = 3): number {
  switch (type) {
    case 'ean13':
    case 'upca':
      return 95;
    case 'ean8':
      return 67;
    case 'code39': {
      // Each character (plus the two * delimiters) is 6 narrow + 3 wide
      // elements, with a one-module gap between characters.
      const chars = text.length + 2;
      return chars * (6 + 3 * code39Ratio) + (chars - 1);
    }
    case 'code128':
    default:
      // start + data + check, 11 modules each, and a 13-module stop.
      return (code128Symbols(text) + 2) * 11 + 13;
  }
}

export interface BarcodeWidthInput {
  driver: string;
  dpi: number;
  type: LinearBarcodeType;
  text: string;
  /** The element's step; null/undefined means "standard" (or the typed width). */
  barWidthDots?: number | null;
  /** A width typed in mm, used when no step is set. */
  widthMm?: number | null;
  labelWidthMm: number;
  xMm: number;
}

/** Width of one module in mm, as the profile's driver will print it. */
export function barcodeModuleMm(input: BarcodeWidthInput): number {
  if (input.driver === 'pdf' && !input.barWidthDots) return pdfModuleMm(input);
  return (barcodeDots(input) * 25.4) / (input.dpi || 203);
}

/** Dots per module as a printer that can only print whole dots will print it. */
function barcodeDots(input: BarcodeWidthInput): number {
  const dpi = input.dpi || 203;
  let dots = input.barWidthDots ?? DEFAULT_BAR_WIDTH_DOTS;
  if (!input.barWidthDots && input.widthMm) {
    const modules = barcodeModules(input.type, input.text, codeRatio(input.driver));
    dots = Math.floor((input.widthMm * dpi) / 25.4 / modules);
  }
  dots = Math.min(6, Math.max(1, dots));
  // ESC/POS cannot go below 2 dots per module.
  if (input.driver === 'escpos-label') dots = Math.max(2, dots);
  return dots;
}

function codeRatio(driver: string): number {
  return driver === 'epl2' ? 2 : 3;
}

function pdfModuleMm(input: BarcodeWidthInput): number {
  if (input.widthMm) return input.widthMm / barcodeModules(input.type, input.text);
  const availMm = Math.max(10, input.labelWidthMm - input.xMm - 2);
  return Math.max(0.19, Math.min(0.33, availMm / barcodeModules(input.type, input.text)));
}

/** Printed width of the bars in mm. */
export function barcodeWidthMm(input: BarcodeWidthInput): number {
  return barcodeModules(input.type, input.text, codeRatio(input.driver)) * barcodeModuleMm(input);
}
