import prisma from '../../config/database';
import { LabelData, LabelTemplate } from './ir/types';

/**
 * KAN-40: fill in each label's article code from the code it prints as its
 * barcode (`sku` carries the variant's barcode, or its SKU when it has none).
 * Done on the server so every print screen gets it without sending it, and
 * only when the template has a visible Article Code element.
 */
export async function withArticleCodes(template: LabelTemplate, items: LabelData[]): Promise<LabelData[]> {
  const wanted = template.elements.some((e) => e.type === 'articleCode' && e.visible !== false);
  if (!wanted) return items;
  const codes = [...new Set(items.filter((i) => !i.articleCode && i.sku).map((i) => i.sku))];
  if (codes.length === 0) return items;

  const variants = await prisma.productVariant.findMany({
    where: { OR: [{ barcode: { in: codes } }, { sku: { in: codes } }] },
    select: { barcode: true, sku: true, product: { select: { articleCode: true } } },
  });
  // Barcode first, like the till's scan lookup, in case a SKU ever equals another piece's barcode.
  const byCode = new Map<string, string>();
  for (const v of variants) if (v.sku) byCode.set(v.sku, v.product.articleCode);
  for (const v of variants) if (v.barcode) byCode.set(v.barcode, v.product.articleCode);

  return items.map((i) => (i.articleCode || !byCode.has(i.sku) ? i : { ...i, articleCode: byCode.get(i.sku) }));
}
