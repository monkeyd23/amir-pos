import prisma from '../../config/database';
import { AppError } from '../../middleware/errorHandler';
import { AlternativeVariant, ArticleAlternatives, compareSizes, sizeOrderFrom } from '@clothing-erp/shared';
import { nonClearanceChargePrice } from './pricing';
import { tagMrp } from './tag-mrp';

/**
 * KAN-34: every size and colour of the article a scanned variant belongs to,
 * matched on the article code, with stock here and at other branches. Stock
 * viewing only; the till never adds anything to the bill from this. Who may
 * call it (`canSeeAlternatives`) is checked on the route.
 */
export async function articleAlternatives(variantId: number, branchId: number): Promise<ArticleAlternatives> {
  const scanned = await prisma.productVariant.findUnique({
    where: { id: variantId },
    select: { product: { select: { articleCode: true, name: true } } },
  });
  if (!scanned) throw new AppError('Article not found', 404);

  const [variants, sizes] = await Promise.all([
    prisma.productVariant.findMany({
      where: { isActive: true, product: { articleCode: scanned.product.articleCode } },
      include: {
        product: true,
        inventory: { select: { branchId: true, quantity: true } },
      },
      orderBy: { id: 'asc' },
    }),
    prisma.size.findMany({ select: { name: true, sortOrder: true } }),
  ]);

  // Sizes read smallest first: the order set in Settings for the sizes it
  // lists, then the usual garment order for the rest (shared/src/size-order.ts).
  const order = sizeOrderFrom(sizes);
  variants.sort((a, b) => compareSizes(a.size, b.size, order) || a.id - b.id);

  return {
    articleCode: scanned.product.articleCode,
    productName: scanned.product.name,
    variantId,
    variants: variants.map((v): AlternativeVariant => {
      const clearance = v.clearanceFlag && v.clearancePrice != null;
      const here = v.inventory.filter((i) => i.branchId === branchId);
      const elsewhere = v.inventory.filter((i) => i.branchId !== branchId);
      return {
        variantId: v.id,
        size: v.size,
        color: v.color,
        barcode: v.barcode,
        price: clearance ? Number(v.clearancePrice) : nonClearanceChargePrice(v),
        mrp: tagMrp(v),
        clearance,
        stock: here.reduce((n, i) => n + i.quantity, 0),
        stockElsewhere: elsewhere.reduce((n, i) => n + i.quantity, 0),
      };
    }),
  };
}
