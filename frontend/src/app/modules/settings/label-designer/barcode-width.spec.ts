import { barcodeModules, barcodeWidthMm, BarcodeWidthInput } from './barcode-width';

describe('barcodeModules', () => {
  it('packs digit runs into code set C like a printer in automatic mode', () => {
    // 9 digits: 4 pairs in C, a switch to B, one digit = 6 data symbols.
    expect(barcodeModules('code128', '100000123')).toBe(101);
    // "SE" + 5 digits: S, E, 0 in B, switch, 24 21 in C = 6 data symbols.
    expect(barcodeModules('code128', 'SE02421')).toBe(101);
    // Letters only: one symbol each.
    expect(barcodeModules('code128', 'ABC')).toBe((3 + 2) * 11 + 13);
    // An even run of digits is all code set C.
    expect(barcodeModules('code128', '12345678')).toBe((4 + 2) * 11 + 13);
  });

  it('knows the fixed widths of EAN and UPC', () => {
    expect(barcodeModules('ean13', '2009676797946')).toBe(95);
    expect(barcodeModules('upca', '012345678905')).toBe(95);
    expect(barcodeModules('ean8', '96385074')).toBe(67);
  });
});

describe('barcodeWidthMm', () => {
  const base: BarcodeWidthInput = {
    driver: 'tspl',
    dpi: 203,
    type: 'code128',
    text: '100000123',
    labelWidthMm: 50,
    xMm: 5,
  };

  it('prints 2 dots per module when nothing is set', () => {
    expect(barcodeWidthMm(base)).toBeCloseTo((101 * 2 * 25.4) / 203, 3);
  });

  it('widens with the chosen bar width', () => {
    expect(barcodeWidthMm({ ...base, barWidthDots: 3 })).toBeCloseTo((101 * 3 * 25.4) / 203, 3);
  });

  it('auto-fits on the PDF printer until a width is chosen', () => {
    const pdf = { ...base, driver: 'pdf', xMm: 8.25 };
    expect(barcodeWidthMm(pdf)).toBeCloseTo(101 * 0.33, 3);
    expect(barcodeWidthMm({ ...pdf, barWidthDots: 4 })).toBeCloseTo((101 * 4 * 25.4) / 203, 3);
  });

  it('snaps a typed width on a thermal printer to the widest step that fits', () => {
    expect(barcodeWidthMm({ ...base, widthMm: 32 })).toBeCloseTo((101 * 2 * 25.4) / 203, 3);
    expect(barcodeWidthMm({ ...base, widthMm: 40 })).toBeCloseTo((101 * 3 * 25.4) / 203, 3);
    expect(barcodeWidthMm({ ...base, widthMm: 5 })).toBeCloseTo((101 * 1 * 25.4) / 203, 3);
  });

  it('prints a typed width exactly on the PDF printer', () => {
    expect(barcodeWidthMm({ ...base, driver: 'pdf', widthMm: 32 })).toBeCloseTo(32, 3);
  });

  it('never goes below 2 dots on ESC/POS', () => {
    expect(barcodeWidthMm({ ...base, driver: 'escpos-label', barWidthDots: 1 })).toBeCloseTo(
      barcodeWidthMm(base),
      3,
    );
  });
});
