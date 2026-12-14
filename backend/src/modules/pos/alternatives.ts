import prisma from '../../config/database';
import { AppError } from '../../middleware/errorHandler';
import { AlternativeVariant, ArticleAlternatives } from '@clothing-erp/shared';
import { nonClearanceChargePrice } from './pricing';
import { tagMrp } from './tag-mrp';

const sizeKey = (name: string): string => name.toLowerCase().replace(/\s+/g, '');

const LETTER_SIZES = ['xxs', 'xs', 's', 'm', 'l', 'xl', 'xxl', '2xl', 'xxxl', '3xl', '4xl', '5xl'];
const LETTER_RANK = new Map<string, number>(
  LETTER_SIZES.map((s, i) => [s, s === '2xl' ? LETTER_SIZES.indexOf('xxl') : s === '3xl' ? LETTER_SIZES.indexOf('xxxl') : i])
);

/**
 * Where a size the Settings list does not name falls: letter sizes in their
 * usual order, then numeric sizes by value, then anything else ("Free").
 */
export function fallbackSizeRank(size: string): number {
  const key = sizeKey(size || '');
  const letter = LETTER_RANK.get(key);
  if (letter != null) return letter;
  const numeric = /^\d+(\.\d+)?$/.test(key) ? Number(key) : NaN;
  if (Number.isFinite(numeric)) return 100 + numeric;
  return 100_000;
}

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
  // lists, then the usual garment order for the rest.
  const order = new Map(sizes.map((s) => [sizeKey(s.name), s.sortOrder]));
  const listed = (size: string) => order.get(sizeKey(size || ''));
  variants.sort((a, b) => {
    const la = listed(a.size);
    const lb = listed(b.size);
    if (la != null && lb != null) return la - lb || a.id - b.id;
    if (la != null) return -1;
    if (lb != null) return 1;
    return fallbackSizeRank(a.size) - fallbackSizeRank(b.size) || a.id - b.id;
  });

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
