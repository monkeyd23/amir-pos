import { z } from 'zod';
import { RETURN_REASON_CODES } from '@clothing-erp/shared';

export const openSessionSchema = z.object({
  body: z.object({
    openingAmount: z.number().min(0, 'Opening amount must be non-negative'),
    notes: z.string().optional(),
  }),
});

// Case B "ghost product" quick-add at the counter.
export const quickCreateProductSchema = z.object({
  body: z.object({
    name: z.string().min(1, 'Product name is required'),
    categoryId: z.number().int().positive().optional().nullable(),
    brandId: z.number().int().positive().optional().nullable(),
    mrp: z.number().positive('A valid MRP is required'),
    size: z.string().optional().nullable(),
    color: z.string().optional().nullable(),
    quantity: z.number().int().positive().default(1),
    // Purchase (cost) price so ghost-product P&L is correct — without it COGS is
    // 0 and profit is overstated. Optional; defaults to 0 when omitted.
    costPrice: z.number().nonnegative().optional().nullable(),
  }),
});

export const closeSessionSchema = z.object({
  body: z.object({
    // §8.1a-6 — physical cash counted in the drawer at close.
    closingAmount: z.number().min(0, 'Closing amount must be non-negative'),
    // §8.1a — petty cash spent (amount + reason) and cash dropped to the safe.
    pettyCash: z.number().min(0).optional(),
    pettyCashReason: z.string().optional(),
    cashDrop: z.number().min(0).optional(),
    // §8.1a-8 — deliberate float left in the drawer for tomorrow.
    closingFloat: z.number().min(0).optional(),
    // §8.1b/§8.1c — UPI + Card settlement amounts (each mode reconciles alone).
    upiReceived: z.number().min(0).optional(),
    cardReceived: z.number().min(0).optional(),
    // §8.3 — Owner PIN + per-mode reason, required when a mode's variance ≥ threshold.
    ownerPin: z.string().optional(),
    cashVarianceReason: z.string().optional(),
    upiVarianceReason: z.string().optional(),
    cardVarianceReason: z.string().optional(),
    // legacy aliases (older clients)
    managerPin: z.string().optional(),
    varianceReason: z.string().optional(),
    notes: z.string().optional(),
  }),
});

export const checkoutSchema = z.object({
  body: z.object({
    items: z
      .array(
        z.object({
          barcode: z.string().min(1),
          quantity: z.number().int().positive(),
          agentId: z.number().int().positive().optional(),
          // §7.2 — how the salesperson was learned (floor scan or picked at the till).
          attribution: z.enum(['salesfloor', 'counter']).optional(),
          // Cashier flags this line as sold as-is (clearance/defective) — blocks returns.
          nonReturnable: z.boolean().optional(),
          // §2.3 — Owner Discretion Discount for this line, as a percent of the
          // line's gross. Bounded only by 0–100% (you cannot discount more than
          // the line is worth); the old 15% ceiling was removed on request, so
          // the Owner PIN is now the only gate on how deep an OD can go.
          discretionaryPct: z.number().min(0).max(100).optional(),
        })
      )
      .min(1, 'At least one item is required'),
    customerId: z.number().int().positive().optional(),
    // Sales channel drives the bill-number prefix (walk-in W-0001 / online O-0001).
    channel: z.enum(['walkin', 'online']).optional(),
    // Idempotency key — repeat checkouts with the same key return the original sale.
    clientRef: z.string().min(1).max(100).optional(),
    // Offline bill being synced (MRP-only pricing, stock-tolerant).
    offline: z.boolean().optional(),
    // Usually ≥1 payment, but an even exchange (return credit exactly covers
    // the new purchase) settles at ₹0 with no tender. The service validates
    // that payments actually cover the net payable, so empty is safe.
    // §7.2 — salesfloor baskets pulled into this bill.
    floorBasketIds: z.array(z.number().int().positive()).max(20).optional(),
    payments: z
      .array(
        z.object({
          method: z.enum(['cash', 'card', 'upi']),
          amount: z.number().positive(),
          referenceNumber: z.string().optional(),
          // Bank/account name for card/UPI reconciliation.
          identifier: z.string().optional(),
        })
      ),
    // Gift vouchers redeemed as a tender (code + amount applied to this bill).
    vouchers: z
      .array(
        z.object({
          code: z.string().min(1),
          amount: z.number().positive(),
        })
      )
      .optional(),
    // Whole-bill discount total (manual + special + round-off). Negative means
    // a net SURCHARGE: round-up to the next ₹10, or a negative special discount.
    // Deliberately unbounded on the negative side — `specialDiscount` may itself
    // be negative, so any fixed floor here would reject a legitimate bill. The
    // service still refuses to let the payable fall below ₹0.
    discountAmount: z.number().optional(),
    // §12 — flat special-discount portion, persisted separately for the breakup.
    // MAY BE NEGATIVE: a negative special discount is a surcharge that raises
    // the payable (e.g. a delivery or alteration charge added at the counter).
    specialDiscount: z.number().optional(),
    loyaltyPointsRedeem: z.number().int().min(0).optional(),
    // §2.3 — Owner PIN, required when any line carries a discretionaryPct.
    ownerPin: z.string().optional(),
    notes: z.string().optional(),
    // Optional exchange: goods returned from a previous sale, credited against
    // this purchase. The new items are `items` above (scanned as normal). The
    // backend computes the return credit and the customer pays the difference.
    // A net refund (credit > purchase) is rejected — handle it in the Sales tab.
    exchange: z
      .object({
        originalSaleId: z.number().int().positive(),
        returnItems: z
          .array(
            z.object({
              saleItemId: z.number().int().positive(),
              quantity: z.number().int().positive(),
              condition: z.enum(['resellable', 'damaged']),
            })
          )
          .min(1, 'At least one return item is required'),
        // §5.2 — fixed reason code, optional on an exchange.
        reasonCode: z.enum(RETURN_REASON_CODES as [string, ...string[]]).optional().nullable(),
        reason: z.string().optional().nullable(),
        // §0 one exchange per bill: a manager's or owner's signed approval to
        // swap against a bill that has already been exchanged. Issued by
        // POST /sales/:saleId/exchange-override.
        overrideGrant: z.string().optional().nullable(),
      })
      .optional(),
  }),
});

export const holdCartSchema = z.object({
  body: z.object({
    cartData: z.any(),
    customerId: z.number().int().positive().optional(),
    notes: z.string().optional(),
  }),
});

export const heldIdParamSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/),
  }),
});

export const createUpiPaymentSchema = z.object({
  body: z.object({
    items: z.array(z.object({
      barcode: z.string().min(1),
      quantity: z.number().int().positive(),
    })).min(1),
    customerId: z.number().int().positive().optional(),
    // May be negative — see checkoutSchema.discountAmount.
    discountAmount: z.number().optional(),
    notes: z.string().optional(),
  }),
});

export const checkUpiPaymentSchema = z.object({
  params: z.object({
    intentId: z.string().min(1),
  }),
});

export const evaluateCartSchema = z.object({
  body: z.object({
    items: z
      .array(
        z.object({
          variantId: z.number().int().positive(),
          quantity: z.number().int().positive(),
        })
      )
      .min(1, 'At least one item is required'),
  }),
});

/**
 * The exact settlement of a bill before it is taken (exchange quotes): the
 * checkout body, minus the tenders, which are what the quote is for.
 */
export const quoteSchema = z.object({
  body: checkoutSchema.shape.body.extend({
    payments: checkoutSchema.shape.body.shape.payments.optional().default([]),
  }),
});

export const variantIdParamSchema = z.object({
  params: z.object({
    variantId: z.string().regex(/^\d+$/),
  }),
});
