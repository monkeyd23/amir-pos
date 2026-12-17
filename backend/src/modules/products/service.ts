import prisma from '../../config/database';
import { AppError } from '../../middleware/errorHandler';
import { normaliseArticleCode } from './article-code';
import { recordAudit } from '../../services/audit';
import { slugify, generateSKU, nextBarcodes, getPagination, buildPaginationMeta } from '../../utils/helpers';
import { hsnForCategory } from '../../utils/tax';
import { MovementType } from '@prisma/client';

interface ListProductsQuery {
  page?: string;
  limit?: string;
  brandId?: string;
  categoryId?: string;
  size?: string;
  color?: string;
  search?: string;
  /** 'true' keeps only products with at least one piece at the branch in context. */
  inStock?: string;
}

/**
 * §13.3 — a variant OWNS its full price stack.
 *
 * The product-level mrp/basePrice/costPrice/landingPrice are a **template used
 * to populate a new variant's prices**, never a live pointer. Historically a
 * variant whose price matched its product was stored with NULL overrides, which
 * made `variant.X ?? product.Y` a subscription: editing the product silently
 * re-priced every such variant. That mis-priced 38 SKUs across two incidents in
 * Aug 2026 (NEW PKT CORD, FROCK) with no warning and no audit trail.
 *
 * So every variant-creation path funnels through here: anything the caller
 * omits is materialised from the product ONCE, at creation time. A later
 * product edit then cannot reach existing variants.
 *
 * `mrpOverride` stays null only when the product itself has no MRP — that is a
 * genuine "no MRP set" (POS falls back to the sale price), not a pointer.
 */
type VariantPriceInput = {
  mrpOverride?: number | null;
  priceOverride?: number | null;
  costOverride?: number | null;
  landingOverride?: number | null;
};
type ProductPriceTemplate = {
  mrp?: unknown;
  basePrice: unknown;
  costPrice: unknown;
  landingPrice?: unknown;
};
export const materialiseVariantPrices = (
  v: VariantPriceInput,
  p: ProductPriceTemplate
) => ({
  mrpOverride: (v.mrpOverride ?? p.mrp ?? null) as any,
  priceOverride: (v.priceOverride ?? p.basePrice) as any,
  costOverride: (v.costOverride ?? p.costPrice) as any,
  landingOverride: (v.landingOverride ?? p.landingPrice ?? p.costPrice) as any,
});

/**
 * Catalogue page.
 *
 * Each product carries `stockQuantity`: the pieces on hand at `branchId`,
 * summed over the variants this page is actually showing. When a size or colour
 * filter narrows the variant list, the stock figure narrows with it, so the
 * number always matches the variants beside it. `isLowStock` reuses the
 * existing `quantity <= minStockLevel` rule (see `inventory/service.ts`),
 * rolled up to the product, rather than inventing a second threshold.
 *
 * `inStock=true` drops products with nothing on hand at `branchId` (KAN-14).
 * Switched-off products are listed only while they still have stock here
 * (KAN-26), so nothing on the shelf ever disappears from Inventory.
 * It is applied in the query, not to the page afterwards, so the paging and
 * the total count only ever see the products that are actually shown. A
 * product qualifies when one of its listed variants has a piece here, which is
 * the same set of variants the stock figure is summed over.
 */
export const listProducts = async (query: ListProductsQuery, branchId: number) => {
  const { page, limit, skip } = getPagination(query);

  // KAN-26: an article with stock is never hidden. A switched-off article
  // (the Delete action only switches it off) stays listed while any of its
  // live variants still has a piece at this branch, flagged by `isActive`.
  const where: any = {
    AND: [
      {
        OR: [
          { isActive: true },
          { variants: { some: { isActive: true, inventory: { some: { branchId, quantity: { gt: 0 } } } } } },
        ],
      },
    ],
  };

  if (query.brandId) {
    where.brandId = parseInt(query.brandId, 10);
  }
  if (query.categoryId) {
    where.categoryId = parseInt(query.categoryId, 10);
  }
  if (query.search) {
    const articleCode = normaliseArticleCode(query.search);
    // Name / SKU / lot match on substring (natural for text + partial-code lookup).
    // BARCODE matches EXACTLY only — a 13-char barcode like "SE05895" otherwise
    // shows up for an unrelated SKU search like "895".
    where.OR = [
      { name: { contains: query.search, mode: 'insensitive' } },
      { slug: { contains: query.search, mode: 'insensitive' } },
      // KAN-26: staff search by brand ("SANA"), and many articles are named by
      // a design code that never contains it, so the brand name counts too.
      { brand: { name: { contains: query.search, mode: 'insensitive' } } },
      // The article code is exact, like the barcode, for the same reason; "7"
      // and "007" both find article 007.
      ...(articleCode ? [{ articleCode }] : []),
      {
        variants: {
          some: {
            OR: [
              { sku: { contains: query.search, mode: 'insensitive' } },
              { barcode: { equals: query.search, mode: 'insensitive' } },
              { lotCode: { contains: query.search, mode: 'insensitive' } },
            ],
          },
        },
      },
    ];
  }

  const variantFilter: any = {};
  if (query.size) variantFilter.size = query.size;
  if (query.color) variantFilter.color = { contains: query.color, mode: 'insensitive' };

  // If filtering by variant attributes, only include products that have matching variants
  if (query.size || query.color) {
    where.variants = { some: { ...variantFilter, isActive: true } };
  }
  if (query.inStock === 'true') {
    where.variants = {
      some: {
        ...variantFilter,
        isActive: true,
        inventory: { some: { branchId, quantity: { gt: 0 } } },
      },
    };
  }

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      skip,
      take: limit,
      include: {
        brand: { select: { id: true, name: true, slug: true } },
        category: { select: { id: true, name: true, slug: true } },
        variants: {
          where: { isActive: true, ...variantFilter },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        // The list flags a product that is on the website without a photo.
        _count: { select: { images: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.product.count({ where }),
  ]);

  const stock = await stockForVariants(
    products.flatMap((p) => p.variants.map((v) => v.id)),
    branchId
  );

  const withStock = products.map((p) => {
    let stockQuantity = 0;
    let minStockLevel = 0;
    for (const v of p.variants) {
      const row = stock.get(v.id);
      if (!row) continue;
      stockQuantity += row.quantity;
      minStockLevel += row.minStockLevel;
    }
    return {
      ...p,
      // KAN-29: each size's own pieces here, so the barcode page can show and
      // pick sizes under one article code.
      variants: p.variants.map((v) => ({ ...v, stock: stock.get(v.id)?.quantity ?? 0 })),
      stockQuantity,
      minStockLevel,
      isLowStock: stockQuantity <= minStockLevel,
    };
  });

  return { products: withStock, meta: buildPaginationMeta(page, limit, total) };
};

/**
 * Stock for a whole page of variants at ONE branch, in ONE query.
 *
 * Branch-scoped on purpose. Every other stock read in the app is scoped the
 * same way (`inventory/service.ts` takes `branchId`, the POS sends
 * `X-Branch-Id`), and a figure that quietly mixed branches would tell the
 * counter it holds a garment that is actually sitting in another shop.
 *
 * Bulk on purpose too: one query per row would be an N+1, and production is
 * already at 172 products over 872 variants. `getPagination` caps a page at
 * 100 products, so the `IN` list stays small.
 *
 * A variant with no inventory row at this branch counts as zero, never as
 * unknown, so it is simply absent from the map.
 */
const stockForVariants = async (variantIds: number[], branchId: number) => {
  const byVariant = new Map<number, { quantity: number; minStockLevel: number }>();
  if (variantIds.length === 0) return byVariant;

  const rows = await prisma.inventory.groupBy({
    by: ['variantId'],
    where: { variantId: { in: variantIds }, branchId },
    _sum: { quantity: true, minStockLevel: true },
  });

  for (const row of rows) {
    byVariant.set(row.variantId, {
      quantity: row._sum.quantity ?? 0,
      minStockLevel: row._sum.minStockLevel ?? 0,
    });
  }

  return byVariant;
};

/**
 * Inventory valuation across ALL active variants (not just one page). A
 * switched-off article still counts while it has stock (KAN-26): the pieces are
 * on the shelf, so they belong in the value the shop cross-checks.
 *  - saleValue     = Σ effective Sale Price × stock  (priceOverride ?? product.basePrice)
 *  - purchaseValue = Σ effective landing cost × stock (landingOverride ?? product.landingPrice ?? costPrice)
 * Stock is summed across every branch. Prices are Prisma Decimals → Number() before math.
 */
export const getInventoryValuation = async () => {
  const variants = await prisma.productVariant.findMany({
    where: { isActive: true },
    select: {
      priceOverride: true,
      landingOverride: true,
      product: { select: { basePrice: true, landingPrice: true, costPrice: true } },
      inventory: { select: { quantity: true } },
    },
  });

  let totalSaleValue = 0;
  let totalPurchaseValue = 0;
  let totalUnits = 0;

  for (const v of variants) {
    const stock = v.inventory.reduce((s, i) => s + (i.quantity || 0), 0);
    if (stock <= 0) continue;
    const sale = Number(v.priceOverride ?? v.product.basePrice ?? 0);
    const landing = Number(v.landingOverride ?? v.product.landingPrice ?? v.product.costPrice ?? 0);
    totalSaleValue += sale * stock;
    totalPurchaseValue += landing * stock;
    totalUnits += stock;
  }

  return {
    totalSaleValue: Math.round(totalSaleValue * 100) / 100,
    totalPurchaseValue: Math.round(totalPurchaseValue * 100) / 100,
    totalUnits,
  };
};

export const getProductById = async (id: number) => {
  const product = await prisma.product.findUnique({
    where: { id },
    include: {
      brand: { select: { id: true, name: true, slug: true } },
      category: { select: { id: true, name: true, slug: true } },
      variants: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: {
          inventory: { select: { quantity: true, branchId: true } },
        },
      },
    },
  });

  if (!product) {
    throw new AppError('Product not found', 404);
  }

  return product;
};

/**
 * Find a free, unique slug for a product NAME. Duplicate display names are
 * allowed (§req 10 — a new stock lot of the same article is a separate product
 * with its own SKU/barcode/price), but Product.slug is @unique, so append
 * `-2`, `-3`, … until an unused slug is found. `excludeId` lets an update keep
 * its own slug without colliding with itself.
 */
const uniqueProductSlug = async (name: string, excludeId?: number): Promise<string> => {
  const base = slugify(name);
  let candidate = base;
  let n = 1;
  // Bounded in practice by how many same-named lots exist.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const existing = await prisma.product.findUnique({ where: { slug: candidate } });
    if (!existing || existing.id === excludeId) return candidate;
    n += 1;
    candidate = `${base}-${n}`;
  }
};

export const createProduct = async (data: {
  name: string;
  brandId: number;
  categoryId: number;
  description?: string;
  mrp?: number | null;
  basePrice: number;
  costPrice: number;
  landingPrice?: number | null;
  reorderLevel?: number | null;
  hsnCode?: string | null;
  cgstRate?: number;
  sgstRate?: number;
  priceIncludesTax?: boolean;
  nonReturnable?: boolean;
  exchangeOnly?: boolean;
  vendorId?: number;
  lotCode?: string;
  variants?: Array<{
    size: string;
    color: string;
    mrpOverride?: number;
    priceOverride?: number;
    costOverride?: number;
    landingOverride?: number;
    initialStock?: number;
  }>;
}, userId?: number, branchId?: number) => {
  // §req 10 — duplicate product NAMES are allowed. A fresh stock lot of an
  // existing article (bought at a new price, or in new sizes/colors) is a NEW
  // product with its own SKU + barcode + cost/sale price. Product.slug is still
  // @unique, so suffix it (`-2`, `-3`, …) to keep the constraint satisfied while
  // the display name repeats.
  const slug = await uniqueProductSlug(data.name);

  // Verify brand and category exist
  const [brand, category] = await Promise.all([
    prisma.brand.findUnique({ where: { id: data.brandId } }),
    prisma.category.findUnique({ where: { id: data.categoryId } }),
  ]);

  if (!brand) throw new AppError('Brand not found', 404);
  if (!category) throw new AppError('Category not found', 404);

  const barcodes = await nextBarcodes((data.variants || []).length);
  const variantData = (data.variants || []).map((v, i) => ({
    sku: generateSKU(brand.name, data.name, v.size, v.color),
    barcode: barcodes[i],
    size: v.size,
    color: v.color,
    // Carry the lot/batch code onto the variant so the barcode label prints it
    // in EVERY flow — not just the immediate print-after-creation. The Barcode
    // Printing module (search + browse) reads variant.lotCode.
    lotCode: data.lotCode ?? null,
    // Prices are materialised from the product template — see
    // materialiseVariantPrices. Never left NULL to "inherit".
    ...materialiseVariantPrices(v, data),
  }));

  const product = await prisma.product.create({
    data: {
      name: data.name,
      slug,
      brandId: data.brandId,
      categoryId: data.categoryId,
      description: data.description,
      mrp: data.mrp ?? null,
      basePrice: data.basePrice,
      costPrice: data.costPrice,
      landingPrice: data.landingPrice ?? null,
      reorderLevel: data.reorderLevel ?? null,
      // §gst — auto-assign the 4-digit HSN from the category when not given.
      hsnCode: data.hsnCode ?? hsnForCategory(category.name),
      cgstRate: data.cgstRate ?? 9,
      sgstRate: data.sgstRate ?? 9,
      priceIncludesTax: data.priceIncludesTax ?? true,
      nonReturnable: data.nonReturnable ?? false,
      exchangeOnly: data.exchangeOnly ?? false,
      variants: {
        create: variantData,
      },
    },
    include: {
      brand: { select: { id: true, name: true, slug: true } },
      category: { select: { id: true, name: true, slug: true } },
      // Creation order is the order the colours were entered, which the label
      // print list keeps (KAN-37).
      variants: { orderBy: { id: 'asc' } },
    },
  });

  // Auto-create inventory records (qty 0) for all active branches
  if (product.variants.length > 0) {
    const branches = await prisma.branch.findMany({ where: { isActive: true }, select: { id: true } });
    if (branches.length > 0) {
      await prisma.inventory.createMany({
        data: product.variants.flatMap((v) =>
          branches.map((b) => ({
            variantId: v.id,
            branchId: b.id,
            quantity: 0,
            minStockLevel: 0,
          }))
        ),
        skipDuplicates: true,
      });
    }

    // Apply initial stock + create purchase movements if vendor/lot provided
    if (branchId && userId) {
      const variantsWithStock = (data.variants || [])
        .map((dv, i) => ({ ...dv, dbVariant: product.variants[i] }))
        .filter((v) => v.initialStock && v.initialStock > 0);

      if (variantsWithStock.length > 0) {
        for (const v of variantsWithStock) {
          await prisma.inventory.update({
            where: { variantId_branchId: { variantId: v.dbVariant.id, branchId } },
            data: { quantity: v.initialStock! },
          });
          await prisma.inventoryMovement.create({
            data: {
              variantId: v.dbVariant.id,
              branchId,
              type: 'purchase',
              quantity: v.initialStock!,
              lotCode: data.lotCode ?? null,
              notes: data.vendorId
                ? `Initial stock — product creation`
                : 'Initial stock — product creation',
              createdBy: userId,
              vendorId: data.vendorId ?? null,
            },
          });
        }
      }
    }
  }

  return product;
};

export const updateProduct = async (id: number, data: {
  name?: string;
  brandId?: number;
  categoryId?: number;
  description?: string | null;
  mrp?: number | null;
  basePrice?: number;
  costPrice?: number;
  landingPrice?: number | null;
  reorderLevel?: number | null;
  hsnCode?: string | null;
  cgstRate?: number;
  sgstRate?: number;
  priceIncludesTax?: boolean;
  nonReturnable?: boolean;
  exchangeOnly?: boolean;
  isActive?: boolean;
  onlineVisible?: boolean;
}) => {
  const product = await prisma.product.findUnique({ where: { id } });
  if (!product) {
    throw new AppError('Product not found', 404);
  }

  const updateData: any = { ...data };

  if (data.name) {
    // Duplicate names allowed (§req 10); keep this product's own slug when the
    // name is unchanged, otherwise suffix to avoid clashing with another product.
    updateData.slug = await uniqueProductSlug(data.name, id);
  }

  if (data.brandId) {
    const brand = await prisma.brand.findUnique({ where: { id: data.brandId } });
    if (!brand) throw new AppError('Brand not found', 404);
  }

  if (data.categoryId) {
    const category = await prisma.category.findUnique({ where: { id: data.categoryId } });
    if (!category) throw new AppError('Category not found', 404);
    // §gst — re-derive the HSN from the new category unless one is explicitly set.
    if (data.hsnCode == null) updateData.hsnCode = hsnForCategory(category.name);
  }

  const updated = await prisma.product.update({
    where: { id },
    data: updateData,
    include: {
      brand: { select: { id: true, name: true, slug: true } },
      category: { select: { id: true, name: true, slug: true } },
      variants: { where: { isActive: true } },
    },
  });

  return updated;
};

export const deleteProduct = async (id: number) => {
  const product = await prisma.product.findUnique({ where: { id } });
  if (!product) {
    throw new AppError('Product not found', 404);
  }

  // KAN-26: Delete only switches an article off, and a switched-off article
  // with pieces on the shelf went missing from Inventory. Stock must be
  // adjusted to zero (an audited movement) before the article can go.
  const onHand = await prisma.inventory.aggregate({
    where: { variant: { productId: id }, quantity: { gt: 0 } },
    _sum: { quantity: true },
  });
  const pieces = onHand._sum.quantity ?? 0;
  if (pieces > 0) {
    throw new AppError(
      `This article still has ${pieces} piece${pieces === 1 ? '' : 's'} in stock. Adjust its stock to 0 first, then delete it.`,
      409
    );
  }

  await prisma.product.update({
    where: { id },
    data: { isActive: false },
  });

  return { message: 'Product deactivated successfully' };
};

export const addVariant = async (productId: number, data: {
  size: string;
  color: string;
  mrpOverride?: number;
  priceOverride?: number;
  costOverride?: number;
  landingOverride?: number;
}) => {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    include: { brand: true },
  });

  if (!product) {
    throw new AppError('Product not found', 404);
  }

  const sku = generateSKU(product.brand.name, product.name, data.size, data.color);
  const [barcode] = await nextBarcodes(1);

  const variant = await prisma.productVariant.create({
    data: {
      productId,
      sku,
      barcode,
      size: data.size,
      color: data.color,
      // Materialised from the product template, not left NULL to inherit.
      ...materialiseVariantPrices(data, product),
    },
  });

  // Auto-create inventory records (qty 0) for all active branches
  const branches = await prisma.branch.findMany({ where: { isActive: true }, select: { id: true } });
  if (branches.length > 0) {
    await prisma.inventory.createMany({
      data: branches.map((b) => ({
        variantId: variant.id,
        branchId: b.id,
        quantity: 0,
        minStockLevel: 0,
      })),
      skipDuplicates: true,
    });
  }

  return variant;
};

export const updateVariant = async (productId: number, variantId: number, data: {
  size?: string;
  color?: string;
  mrpOverride?: number | null;
  priceOverride?: number | null;
  costOverride?: number | null;
  landingOverride?: number | null;
  isActive?: boolean;
}, actor?: { userId: number; branchId?: number }) => {
  const variant = await prisma.productVariant.findFirst({
    where: { id: variantId, productId },
  });

  if (!variant) {
    throw new AppError('Variant not found', 404);
  }

  // KAN-25: a size (or colour) can be corrected on an existing variant. Its
  // SKU and barcode stay as they are: tags carrying them are already printed
  // and the till still scans them. Two variants of one article may not end up
  // with the same size and colour (compared as the bulk-add does, ignoring case).
  const size = data.size !== undefined ? data.size.trim() : undefined;
  const color = data.color !== undefined ? data.color.trim() : undefined;
  if (size === '') throw new AppError('Size cannot be empty', 400);
  if (color === '') throw new AppError('Color cannot be empty', 400);
  const nextSize = size ?? variant.size;
  const nextColor = color ?? variant.color;
  const renamed = nextSize !== variant.size || nextColor !== variant.color;
  if (renamed) {
    const siblings = await prisma.productVariant.findMany({
      where: { productId, id: { not: variantId } },
      select: { size: true, color: true },
    });
    const clash = siblings.some(
      (v) => v.size.toLowerCase() === nextSize.toLowerCase() && v.color.toLowerCase() === nextColor.toLowerCase()
    );
    if (clash) {
      throw new AppError(`This article already has size ${nextSize} in ${nextColor}`, 409);
    }
  }

  const updated = await prisma.productVariant.update({
    where: { id: variantId },
    data: { ...data, ...(size !== undefined && { size }), ...(color !== undefined && { color }) },
  });

  if (renamed) {
    await recordAudit(prisma, {
      action: 'product.variant_renamed',
      entityType: 'product_variant',
      entityId: variantId,
      userId: actor?.userId,
      branchId: actor?.branchId,
      data: { productId, sku: variant.sku, from: { size: variant.size, color: variant.color }, to: { size: nextSize, color: nextColor } },
    });
  }

  return updated;
};

export const bulkCreateVariants = async (
  productId: number,
  data: {
    variants: Array<{
      size: string;
      color: string;
      sku?: string;
      mrpOverride?: number;
      priceOverride?: number;
      costOverride?: number;
      landingOverride?: number;
      initialStock?: number;
      unitCost?: number | null;
    }>;
    branchId?: number;
    vendorId?: number;
    lotCode?: string | null;
    paymentMode?: 'cash' | 'credit';
    dueDate?: string | Date | null;
    notes?: string | null;
  },
  userId: number,
  userBranchId: number
) => {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    include: { brand: true, variants: { select: { id: true, size: true, color: true } } },
  });

  if (!product) {
    throw new AppError('Product not found', 404);
  }

  if (!data.variants || data.variants.length === 0) {
    throw new AppError('At least one variant is required', 400);
  }

  // Verify vendor if provided
  if (data.vendorId) {
    const vendor = await prisma.vendor.findUnique({ where: { id: data.vendorId } });
    if (!vendor) throw new AppError('Vendor not found', 404);
  }

  const branchId = data.branchId ?? userBranchId;

  // Verify branch
  const branch = await prisma.branch.findUnique({ where: { id: branchId } });
  if (!branch) throw new AppError('Branch not found', 404);

  // Build a (size,color) → existing variant map so we can both detect
  // collisions AND increment stock on the matched variant when the
  // caller is using this endpoint as a "restock-or-create" from the
  // edit page.
  const existingByKey = new Map<string, { id: number }>();
  for (const v of product.variants) {
    existingByKey.set(`${v.size.toLowerCase()}|${v.color.toLowerCase()}`, v);
  }

  const toCreate: typeof data.variants = [];
  const toIncrement: Array<{ variantId: number; quantity: number; unitCost: number | null; size: string; color: string }> = [];
  const skipped: Array<{ size: string; color: string; reason: string }> = [];

  const seenInBatch = new Set<string>();
  for (const v of data.variants) {
    const key = `${v.size.toLowerCase()}|${v.color.toLowerCase()}`;
    if (seenInBatch.has(key)) {
      skipped.push({ size: v.size, color: v.color, reason: 'duplicate within batch' });
      continue;
    }
    seenInBatch.add(key);

    const existing = existingByKey.get(key);
    if (existing) {
      // Already on the product — top up its stock if the caller passed
      // a quantity, otherwise it's a no-op (skip with a clear reason).
      if (v.initialStock && v.initialStock > 0) {
        toIncrement.push({
          variantId: existing.id,
          quantity: v.initialStock,
          unitCost: v.unitCost ?? null,
          size: v.size,
          color: v.color,
        });
      } else {
        skipped.push({ size: v.size, color: v.color, reason: 'already exists, no stock to add' });
      }
      continue;
    }

    toCreate.push(v);
  }

  if (toCreate.length === 0 && toIncrement.length === 0) {
    return { created: [], incremented: [], skipped };
  }

  // Hoisted out of the per-variant loop — the active branch list doesn't
  // change during a single bulk-create call, so one read is enough no
  // matter how many variants the user is generating.
  const branches = await prisma.branch.findMany({
    where: { isActive: true },
    select: { id: true },
  });

  const dueDateValue = data.dueDate ? new Date(data.dueDate) : null;
  // When the caller passes vendor + lot + payment metadata, we treat all
  // movements created here as "purchase" so they show up in the vendor
  // ledger. Without that metadata it's just an adjustment.
  const isPurchase = Boolean(data.vendorId && data.lotCode);
  const movementType = isPurchase ? MovementType.purchase : MovementType.adjustment;
  const movementNote = data.notes?.trim() || (isPurchase ? 'restock from edit' : 'bulk variant creation');

  const result = await prisma.$transaction(async (tx) => {
    const createdVariants: any[] = [];
    const incrementedVariants: Array<{
      variantId: number;
      size: string;
      color: string;
      addedQty: number;
    }> = [];
    const stockMovements: Array<{
      variantId: number;
      branchId: number;
      type: MovementType;
      quantity: number;
      unitCost: number | null;
      paymentMode: 'cash' | 'credit' | null;
      dueDate: Date | null;
      lotCode: string | null;
      notes: string;
      createdBy: number;
      vendorId: number | null;
    }> = [];

    // ─── Existing variants — top up their stock ─────────────────────
    for (const inc of toIncrement) {
      await tx.inventory.upsert({
        where: {
          variantId_branchId: { variantId: inc.variantId, branchId },
        },
        update: { quantity: { increment: inc.quantity } },
        create: {
          variantId: inc.variantId,
          branchId,
          quantity: inc.quantity,
          minStockLevel: 0,
        },
      });

      stockMovements.push({
        variantId: inc.variantId,
        branchId,
        type: movementType,
        quantity: inc.quantity,
        unitCost: inc.unitCost,
        paymentMode: isPurchase ? data.paymentMode ?? null : null,
        dueDate: isPurchase ? dueDateValue : null,
        lotCode: data.lotCode ?? null,
        notes: movementNote,
        createdBy: userId,
        vendorId: data.vendorId ?? null,
      });

      incrementedVariants.push({
        variantId: inc.variantId,
        size: inc.size,
        color: inc.color,
        addedQty: inc.quantity,
      });
    }

    // ─── New variants — create + inventory + movement ───────────────
    // Variant creation has to stay sequential — we need the auto-incremented
    // `id` for downstream inventory + movement rows, and Prisma 5.12 lacks
    // `createManyAndReturn`. Inventory + movement writes, however, get
    // batched per-variant so we send fewer round-trips overall.
    // Reserve all barcodes up front — inside the tx the inserted rows aren't
    // yet visible to nextBarcodes' MAX query, so per-row calls would collide.
    const bulkBarcodes = await nextBarcodes(toCreate.length);
    let bcIdx = 0;
    for (const v of toCreate) {
      const sku = v.sku && v.sku.trim()
        ? v.sku.trim()
        : generateSKU(product.brand.name, product.name, v.size, v.color);
      const barcode = bulkBarcodes[bcIdx++];

      const variant = await tx.productVariant.create({
        data: {
          productId,
          sku,
          barcode,
          size: v.size,
          color: v.color,
          // Carry the lot code so every barcode-label print flow shows it.
          lotCode: data.lotCode ?? null,
          // Materialised from the product template, not left NULL to inherit.
          ...materialiseVariantPrices(v, product),
        },
      });

      if (branches.length > 0) {
        await tx.inventory.createMany({
          data: branches.map((b) => ({
            variantId: variant.id,
            branchId: b.id,
            quantity: b.id === branchId ? (v.initialStock ?? 0) : 0,
            minStockLevel: 0,
          })),
          skipDuplicates: true,
        });
      }

      if (v.initialStock && v.initialStock > 0) {
        stockMovements.push({
          variantId: variant.id,
          branchId,
          type: movementType,
          quantity: v.initialStock,
          unitCost: v.unitCost ?? null,
          paymentMode: isPurchase ? data.paymentMode ?? null : null,
          dueDate: isPurchase ? dueDateValue : null,
          lotCode: data.lotCode ?? null,
          notes: movementNote,
          createdBy: userId,
          vendorId: data.vendorId ?? null,
        });
      }

      createdVariants.push(variant);
    }

    if (stockMovements.length > 0) {
      await tx.inventoryMovement.createMany({ data: stockMovements });
    }

    return { created: createdVariants, incremented: incrementedVariants };
  });

  return { ...result, skipped };
};

export const deleteVariant = async (productId: number, variantId: number) => {
  const variant = await prisma.productVariant.findFirst({
    where: { id: variantId, productId },
  });

  if (!variant) {
    throw new AppError('Variant not found', 404);
  }

  await prisma.productVariant.update({
    where: { id: variantId },
    data: { isActive: false },
  });

  return { message: 'Variant deactivated successfully' };
};
