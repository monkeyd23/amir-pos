import '../drivers/tspl.driver';
import { prismaMock } from '../../../__tests__/setup';
import { getDriver } from '../drivers/registry';
import { resolveElementText } from '../ir/resolveText';
import { LabelElement, LabelTemplate } from '../ir/types';
import { withArticleCodes } from '../label-article-codes';

/** KAN-40: a label can carry the article code, looked up from its barcode. */
const el = (extra: Partial<LabelElement> = {}): LabelElement => ({
  id: 'art', type: 'articleCode', xMm: 2, yMm: 2, fontSizePt: 10, content: 'Art.', ...extra,
});
const template = (elements: LabelElement[]): LabelTemplate => ({
  widthMm: 50, heightMm: 75, gapMm: 2, density: 8, speed: 4, elements,
});
const item = (sku: string) => ({ sku, productName: 'Kurta', price: 999 });

describe('Article Code label element', () => {
  it('prints the prefix and the code, and nothing without a code', () => {
    expect(resolveElementText(el(), { ...item('1'), articleCode: '042' })).toBe('Art. 042');
    expect(resolveElementText(el({ content: '' }), { ...item('1'), articleCode: '042' })).toBe('042');
    expect(resolveElementText(el(), item('1'))).toBe('');
  });

  it('looks the code up from each label barcode, or its SKU', async () => {
    prismaMock.productVariant.findMany.mockResolvedValue([
      { barcode: '100000001', sku: 'ANK-M-RED', product: { articleCode: '042' } },
      { barcode: '100000002', sku: 'SE02421', product: { articleCode: '107' } },
    ] as any);
    const out = await withArticleCodes(template([el()]), [item('100000001'), item('SE02421'), item('999')]);
    expect(out.map((i) => i.articleCode)).toEqual(['042', '107', undefined]);
  });

  it('does not query when the template has no Article Code element', async () => {
    prismaMock.productVariant.findMany.mockClear();
    const items = [item('100000001')];
    expect(await withArticleCodes(template([]), items)).toBe(items);
    expect(await withArticleCodes(template([el({ visible: false })]), items)).toBe(items);
    expect(prismaMock.productVariant.findMany).not.toHaveBeenCalled();
  });

  it('reaches the TSPL label', async () => {
    const out = await getDriver('tspl').render(template([el()]), [{ ...item('1'), articleCode: '042' }], { dpi: 203 });
    expect(out.bytes.toString()).toContain('"Art. 042"');
  });
});
