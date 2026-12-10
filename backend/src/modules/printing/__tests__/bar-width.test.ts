import '../drivers/tspl.driver';
import '../drivers/zpl.driver';
import '../drivers/epl2.driver';
import '../drivers/escpos.driver';
import '../drivers/pdf.driver';
import { getDriver } from '../drivers/registry';
import { barcodeUnitMm } from '../drivers/pdf.driver';
import { barWidthDots } from '../ir/barWidth';
import { LabelElement, LabelTemplate } from '../ir/types';

function template(barcode: Partial<LabelElement> = {}): LabelTemplate {
  return {
    widthMm: 50,
    heightMm: 75,
    gapMm: 2,
    density: 8,
    speed: 4,
    elements: [
      {
        id: 'barcode',
        type: 'barcode',
        xMm: 5,
        yMm: 20,
        barcodeType: 'code128',
        barcodeHeightMm: 12,
        showBarcodeText: true,
        ...barcode,
      },
    ],
  };
}

const items = [{ sku: '100000123', productName: 'Kurta', price: 999 }];

async function render(driver: string, barcode: Partial<LabelElement> = {}): Promise<Buffer> {
  const out = await getDriver(driver).render(template(barcode), items, { dpi: 203 });
  return out.bytes;
}

describe('barWidthDots', () => {
  it('defaults to the 2 dots every driver printed before the setting', () => {
    expect(barWidthDots({ id: 'b', type: 'barcode', xMm: 0, yMm: 0 })).toBe(2);
  });

  it('keeps a chosen width inside 1 to 6 dots', () => {
    const el = (n: number): LabelElement => ({ id: 'b', type: 'barcode', xMm: 0, yMm: 0, barWidthDots: n });
    expect(barWidthDots(el(3))).toBe(3);
    expect(barWidthDots(el(0))).toBe(2); // 0 means unset
    expect(barWidthDots(el(40))).toBe(6);
  });
});

describe('a typed width on a thermal printer', () => {
  // 100000123 is 101 Code 128 modules: 2 dots = 25.3 mm, 3 dots = 37.9 mm at 203 dpi.
  const el = (widthMm: number, extra: Partial<LabelElement> = {}): LabelElement => ({
    id: 'b', type: 'barcode', xMm: 0, yMm: 0, widthMm, ...extra,
  });

  it('prints the widest whole-dot step that fits inside it', () => {
    expect(barWidthDots(el(32), '100000123', 203)).toBe(2);
    expect(barWidthDots(el(38), '100000123', 203)).toBe(3);
    expect(barWidthDots(el(45), '100000123', 203)).toBe(3);
  });

  it('never goes below 1 dot or above 6', () => {
    expect(barWidthDots(el(5), '100000123', 203)).toBe(1);
    expect(barWidthDots(el(400), '100000123', 203)).toBe(6);
  });

  it('gives way to an explicit step', () => {
    expect(barWidthDots(el(45, { barWidthDots: 2 }), '100000123', 203)).toBe(2);
  });

  it('reaches the TSPL command', async () => {
    expect((await render('tspl', { widthMm: 40 })).toString()).toContain(',0,3,3,"100000123"');
  });
});

describe('thermal drivers print the chosen bar width', () => {
  it('TSPL: narrow and wide follow the setting, unset stays 2', async () => {
    expect((await render('tspl')).toString()).toContain(',0,2,2,"100000123"');
    expect((await render('tspl', { barWidthDots: 3 })).toString()).toContain(',0,3,3,"100000123"');
  });

  it('TSPL: Code 39 gets a 3:1 wide bar', async () => {
    expect((await render('tspl', { barcodeType: 'code39' })).toString()).toContain('"39",');
    expect((await render('tspl', { barcodeType: 'code39' })).toString()).toContain(',0,2,6,"100000123"');
  });

  it('ZPL: ^BY module width', async () => {
    expect((await render('zpl')).toString()).toContain('^BY2,3,');
    expect((await render('zpl', { barWidthDots: 4 })).toString()).toContain('^BY4,3,');
  });

  it('EPL2: narrow n, wide 2n', async () => {
    expect((await render('epl2')).toString()).toMatch(/B40,160,0,1,2,4,\d+,B,"100000123"/);
    expect((await render('epl2', { barWidthDots: 3 })).toString()).toMatch(/B40,160,0,1,3,6,\d+,B,"100000123"/);
  });

  it('ESC/POS: GS w n, never below the 2 the command accepts', async () => {
    const gsW = (b: Buffer) => b[b.indexOf(Buffer.from([0x1d, 0x77])) + 2];
    expect(gsW(await render('escpos-label'))).toBe(2);
    expect(gsW(await render('escpos-label', { barWidthDots: 5 }))).toBe(5);
    expect(gsW(await render('escpos-label', { barWidthDots: 1 }))).toBe(2);
  });
});

describe('PDF driver', () => {
  const el = (barWidthDots?: number): LabelElement => ({ id: 'b', type: 'barcode', xMm: 8, yMm: 0, barWidthDots });

  it('uses the set bar width in the profile dots', () => {
    expect(barcodeUnitMm(el(3), 101, 50, 203)).toBeCloseTo(0.375, 3);
    expect(barcodeUnitMm(el(3), 101, 50, 300)).toBeCloseTo(0.254, 3);
  });

  it('prints a typed width exactly', () => {
    const typed: LabelElement = { id: 'b', type: 'barcode', xMm: 8, yMm: 0, widthMm: 32 };
    expect(barcodeUnitMm(typed, 101, 50, 203) * 101).toBeCloseTo(32, 3);
  });

  it('keeps auto-fitting when no bar width is set', () => {
    expect(barcodeUnitMm(el(), 101, 50, 203)).toBeCloseTo(0.33, 3);
    expect(barcodeUnitMm(el(), 200, 50, 203)).toBeCloseTo(0.2, 3);
  });

  it('still renders a PDF with a wider barcode', async () => {
    const pdf = await render('pdf', { barWidthDots: 4 });
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  });
});
