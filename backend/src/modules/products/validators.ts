import { z } from 'zod';

export const createProductSchema = z.object({
  body: z.object({
    name: z.string().min(1, 'Name is required'),
    brandId: z.number().int().positive('Brand ID is required'),
    categoryId: z.number().int().positive('Category ID is required'),
    description: z.string().optional(),
    mrp: z.number().positive().optional().nullable(),
    basePrice: z.number().positive('Base price must be positive'),
    costPrice: z.number().positive('Cost price must be positive'),
    landingPrice: z.number().positive().optional().nullable(),
    // §15.6 — reorder below this many pieces per variant; empty = not restocked by count.
    reorderLevel: z.number().int().min(1).max(999).optional().nullable(),
    hsnCode: z.string().max(10).optional().nullable(),
    cgstRate: z.number().min(0).max(50).optional(),
    sgstRate: z.number().min(0).max(50).optional(),
    priceIncludesTax: z.boolean().optional(),
    nonReturnable: z.boolean().optional(),
    exchangeOnly: z.boolean().optional(),
    vendorId: z.number().int().positive().optional().nullable(),
    lotCode: z.string().optional().nullable(),
    variants: z.array(z.object({
      size: z.string().min(1, 'Size is required'),
      color: z.string().min(1, 'Color is required'),
      mrpOverride: z.number().positive().optional(),
      priceOverride: z.number().positive().optional(),
      costOverride: z.number().positive().optional(),
      landingOverride: z.number().positive().optional(),
      initialStock: z.number().int().min(0).optional(),
    })).optional(),
  }),
});

export const updateProductSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'ID must be a number'),
  }),
  body: z.object({
    name: z.string().min(1).optional(),
    brandId: z.number().int().positive().optional(),
    categoryId: z.number().int().positive().optional(),
    description: z.string().optional().nullable(),
    mrp: z.number().positive().optional().nullable(),
    basePrice: z.number().positive().optional(),
    costPrice: z.number().positive().optional(),
    landingPrice: z.number().positive().optional().nullable(),
    // §15.6 — reorder below this many pieces per variant; empty = not restocked by count.
    reorderLevel: z.number().int().min(1).max(999).optional().nullable(),
    hsnCode: z.string().max(10).optional().nullable(),
    cgstRate: z.number().min(0).max(50).optional(),
    sgstRate: z.number().min(0).max(50).optional(),
    priceIncludesTax: z.boolean().optional(),
    nonReturnable: z.boolean().optional(),
    exchangeOnly: z.boolean().optional(),
    isActive: z.boolean().optional(),
    // Listed on shop.sabihasethnic.com.
    onlineVisible: z.boolean().optional(),
  }),
});

export const getProductSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'ID must be a number'),
  }),
});

export const listProductsSchema = z.object({
  query: z.object({
    page: z.string().optional(),
    limit: z.string().optional(),
    brandId: z.string().optional(),
    categoryId: z.string().optional(),
    size: z.string().optional(),
    color: z.string().optional(),
    search: z.string().optional(),
    inStock: z.enum(['true', 'false']).optional(),
  }),
});

export const createVariantSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'ID must be a number'),
  }),
  body: z.object({
    size: z.string().min(1, 'Size is required'),
    color: z.string().min(1, 'Color is required'),
    mrpOverride: z.number().positive().optional(),
    priceOverride: z.number().positive().optional(),
    costOverride: z.number().positive().optional(),
    landingOverride: z.number().positive().optional(),
  }),
});

export const updateVariantSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'ID must be a number'),
    variantId: z.string().regex(/^\d+$/, 'Variant ID must be a number'),
  }),
  body: z.object({
    size: z.string().min(1).optional(),
    color: z.string().min(1).optional(),
    mrpOverride: z.number().positive().optional().nullable(),
    priceOverride: z.number().positive().optional().nullable(),
    costOverride: z.number().positive().optional().nullable(),
    landingOverride: z.number().positive().optional().nullable(),
    isActive: z.boolean().optional(),
  }),
});

export const deleteVariantSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'ID must be a number'),
    variantId: z.string().regex(/^\d+$/, 'Variant ID must be a number'),
  }),
});

export const bulkCreateVariantsSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'ID must be a number'),
  }),
  body: z.object({
    variants: z
      .array(
        z.object({
          size: z.string().min(1, 'Size is required'),
          color: z.string().min(1, 'Color is required'),
          sku: z.string().optional(),
          mrpOverride: z.number().positive().optional(),
          priceOverride: z.number().positive().optional(),
          costOverride: z.number().positive().optional(),
          landingOverride: z.number().positive().optional(),
          initialStock: z.number().int().nonnegative().optional(),
          unitCost: z.number().nonnegative().optional().nullable(),
        })
      )
      .min(1, 'At least one variant is required'),
    branchId: z.number().int().positive().optional(),
    vendorId: z.number().int().positive().optional(),
    lotCode: z.string().optional().nullable(),
    paymentMode: z.enum(['cash', 'credit']).optional(),
    dueDate: z.string().optional().nullable(),
    notes: z.string().optional().nullable(),
  }),
});

const imageParams = z.object({
  id: z.string().regex(/^\d+$/, 'ID must be a number'),
  imageId: z.string().regex(/^\d+$/, 'Photo ID must be a number'),
});

export const imageUploadSchema = z.object({
  params: z.object({ id: z.string().regex(/^\d+$/, 'ID must be a number') }),
  body: z.object({
    alt: z.string().max(200).optional().nullable(),
    color: z.string().max(60).optional().nullable(),
  }),
});

export const updateImageSchema = z.object({
  params: imageParams,
  body: z
    .object({
      alt: z.string().max(200).optional().nullable(),
      isPrimary: z.literal(true).optional(),
      color: z.string().max(60).optional().nullable(),
    })
    .refine((b) => b.alt !== undefined || b.isPrimary !== undefined || b.color !== undefined, 'Nothing to change'),
});

export const reorderImagesSchema = z.object({
  params: z.object({ id: z.string().regex(/^\d+$/, 'ID must be a number') }),
  body: z.object({ ids: z.array(z.number().int().positive()).min(1).max(50) }),
});

export const deleteImageSchema = z.object({ params: imageParams });
