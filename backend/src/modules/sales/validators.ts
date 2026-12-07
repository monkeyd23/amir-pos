import { z } from 'zod';
import { RETURN_REASON_CODES } from '@clothing-erp/shared';
import {
  storedPhoneSchema,
  customerEmailSchema,
  customerAddressSchema,
} from '../customers/contact-validators';

export const returnableByBarcodeSchema = z.object({
  params: z.object({
    barcode: z.string().min(1),
  }),
});

// §1.2a — record a failed-inspection rejection (no transaction results).
export const rejectInspectionSchema = z.object({
  params: z.object({
    saleId: z.string().regex(/^\d+$/),
  }),
  body: z.object({
    saleItemIds: z.array(z.number().int().positive()).optional(),
    reason: z.string().min(1, 'A rejection reason is required'),
    customerMobile: z.string().optional(),
  }),
});

export const listSalesSchema = z.object({
  query: z.object({
    branchId: z.string().optional(),
    status: z.string().optional(),
    customerId: z.string().optional(),
    paymentMethod: z.string().optional(),
    search: z.string().optional(),
    businessDate: z.string().optional(),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    page: z.string().optional(),
    limit: z.string().optional(),
  }),
});

export const saleIdParamSchema = z.object({
  params: z.object({
    id: z.string().min(1),
  }),
});

export const saleReturnParamSchema = z.object({
  params: z.object({
    saleId: z.string().regex(/^\d+$/),
  }),
});

export const processReturnSchema = z.object({
  params: z.object({
    saleId: z.string().regex(/^\d+$/),
  }),
  body: z.object({
    items: z
      .array(
        z.object({
          saleItemId: z.number().int().positive(),
          quantity: z.number().int().positive(),
          condition: z.enum(['resellable', 'damaged']),
        })
      )
      .min(1, 'At least one item is required'),
    // §5.2 — one of the fixed codes. `reason` is the legacy field that older
    // clients filled with the same code; the service accepts either, and
    // refuses a refund that carries neither.
    reasonCode: z.enum(RETURN_REASON_CODES as [string, ...string[]]).optional().nullable(),
    reason: z.string().optional().nullable(),
    // Refund settlement (Bug#1 / §2.2b) — freely chosen, not tied to the
    // original payment. Either a single method, or an explicit cash/card/UPI
    // split that must sum to the refund total (validated in the service).
    refundMode: z.enum(['proportional', 'cash', 'card', 'upi']).optional(),
    refundSplit: z
      .array(
        z.object({
          method: z.enum(['cash', 'card', 'upi']),
          amount: z.number().positive(),
        })
      )
      .optional(),
    // §2.4 — a Manager's or Owner's PIN, required only when the basket holds a
    // clearance line. Nullable: an untouched input posts null, not undefined.
    ownerPin: z.string().optional().nullable(),
  }),
});

export const processExchangeSchema = z.object({
  params: z.object({
    saleId: z.string().regex(/^\d+$/),
  }),
  body: z.object({
    returnItems: z
      .array(
        z.object({
          saleItemId: z.number().int().positive(),
          quantity: z.number().int().positive(),
          condition: z.enum(['resellable', 'damaged']),
        })
      )
      .min(1, 'At least one return item is required'),
    newItems: z
      .array(
        z.object({
          barcode: z.string().min(1),
          quantity: z.number().int().positive(),
        })
      )
      .min(1, 'At least one new item is required'),
    reasonCode: z.enum(RETURN_REASON_CODES as [string, ...string[]]).optional().nullable(),
    reason: z.string().optional().nullable(),
    // §0: signed manager/owner approval to exchange this bill a second time.
    overrideGrant: z.string().optional().nullable(),
  }),
});

// §0: a manager or owner authorising a second exchange with their OWN
// credentials. Verified against the User table, so the approval carries a name.
export const approveExchangeOverrideSchema = z.object({
  params: z.object({
    saleId: z.string().regex(/^\d+$/),
  }),
  body: z.object({
    approverEmail: z.string().min(1, 'Approver email is required'),
    approverPassword: z.string().min(1, 'Approver password is required'),
  }),
});

/**
 * bug5 — limited bill editing. Only the customer's identity is editable on a
 * closed bill; nothing that affects money is accepted here by design, so the
 * schema has no line-item, price or total fields to accidentally honour.
 */
// KAN-27: attach a customer who is already on file to a walk-in bill.
export const linkBillCustomerSchema = z.object({
  params: z.object({
    saleId: z.string().regex(/^\d+$/, 'saleId must be numeric'),
  }),
  body: z.object({
    customerId: z.number().int().positive('Pick a customer'),
  }),
});

export const updateBillCustomerSchema = z.object({
  params: z.object({
    saleId: z.string().regex(/^\d+$/, 'saleId must be numeric'),
  }),
  // Contact details ONLY, and checked with the very same schemas the customers
  // module's create form uses, so a phone or email the counter could not type
  // there cannot be typed here either. Any key not listed is ignored, which is
  // what keeps a bill's money out of reach of this endpoint.
  body: z.object({
    firstName: z.string().trim().min(1, 'Customer name is required'),
    // Dropdowns and cleared inputs send null — .optional() alone rejects it.
    lastName: z.string().trim().optional().nullable(),
    // Loose here on purpose: an edit may carry a legacy number through
    // untouched. The service enforces the 10 digit rule on a CHANGED number.
    phone: storedPhoneSchema,
    email: customerEmailSchema,
    address: customerAddressSchema,
  }),
});
