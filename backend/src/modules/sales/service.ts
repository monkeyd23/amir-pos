import prisma from '../../config/database';
import { resolveReturnReason } from '../pos/return-reason';
import { businessDateForUser } from '../../utils/business-date';
import { AppError } from '../../middleware/errorHandler';
import { generateNumber, getPagination, buildPaginationMeta, fullName } from '../../utils/helpers';
import { recordAudit } from '../../services/audit';
import {
  isValidPhone,
  normalizePhone,
  resolvePhoneChange,
  PHONE_MESSAGE,
} from '../customers/contact-validators';
import { getSetting } from '../settings/service';
import {
  buildUpiUri,
  upiQrDataUrl,
  DEFAULT_UPI_CONFIG,
  normaliseUpiConfig,
  defaultUpiAccount,
} from '../../utils/upi';
import { receiptLoyaltyBalance } from './receipt-loyalty';

import { reconcileCommissionsForSale } from '../../services/commission-reconcile';
import { creditBackVouchers } from '../vouchers/service';
import { MovementType, PaymentMethod, Prisma, SaleStatus } from '@prisma/client';
import { findPriorExchange, oneExchangePerBillMessage } from '../pos/exchange-limit';
import { refundRule } from '../pos/exchange-policy';
import { returnWindowClosedMessage, returnWindowDays, returnWindowFor } from '../pos/return-window';
import { verifyOwnerPin } from '../../services/owner-pin';
import {
  approveExchangeOverride,
  ExchangeOverrideGrant,
  verifyExchangeOverrideGrant,
} from '../../services/exchange-override';

export class SalesService {
  async listSales(query: {
    branchId?: string;
    status?: string;
    customerId?: string;
    paymentMethod?: string;
    search?: string;
    businessDate?: string;
    startDate?: string;
    endDate?: string;
    page?: string;
    limit?: string;
  }, userBranchId: number) {
    const { page, limit, skip } = getPagination(query);

    const where: Prisma.SaleWhereInput = {};

    where.branchId = query.branchId ? parseInt(query.branchId) : userBranchId;

    if (query.status) {
      where.status = query.status as SaleStatus;
    }

    if (query.customerId) {
      where.customerId = parseInt(query.customerId);
    }

    // Filter by tender/payment method (any payment on the bill matches).
    if (query.paymentMethod) {
      where.payments = { some: { method: query.paymentMethod as PaymentMethod } };
    }

    // ── Smart search box ────────────────────────────────────────────────
    // One box, three intents (per the search-matching convention):
    //  • Bill number (saleNumber)  — case-insensitive CONTAINS ("W0028").
    //  • Article SKU / product name — case-insensitive CONTAINS.
    //  • Barcode                    — EXACT match only (never substring —
    //    substrings of SE##### barcodes create noise).
    // The three are OR-ed so a single term matches whichever field fits.
    const term = query.search?.trim();
    if (term) {
      where.OR = [
        { saleNumber: { contains: term, mode: 'insensitive' } },
        {
          items: {
            some: {
              variant: {
                OR: [
                  // Barcode is EXACT (case-insensitive) — see convention.
                  { barcode: { equals: term, mode: 'insensitive' } },
                  // SKU / product name are CONTAINS.
                  { sku: { contains: term, mode: 'insensitive' } },
                  { product: { name: { contains: term, mode: 'insensitive' } } },
                ],
              },
            },
          },
        },
      ];
    }

    // §bug10 — filter the previous-bills list by trading day (business_date), so
    // the POS defaults to "today's bills" instead of an endless list. A single
    // YYYY-MM-DD selects that whole trading day (incl. its post-midnight bills).
    // A `@db.Date` column stores the India trading day as UTC-midnight, so the
    // range bounds are built with Date.UTC(...) to compare apples-to-apples.
    if (query.businessDate) {
      const [y, m, d] = query.businessDate.split('-').map(Number);
      const start = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
      const end = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + 1));
      where.businessDate = { gte: start, lt: end };
    } else if (query.startDate || query.endDate) {
      // Date range filters on the trading day (businessDate). Each YYYY-MM-DD is
      // interpreted as the India trading day at UTC-midnight; `endDate` is
      // inclusive (bumped to the next day's midnight with `lt`).
      const range: Prisma.DateTimeFilter = {};
      if (query.startDate) {
        const [y, m, d] = query.startDate.split('-').map(Number);
        range.gte = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
      }
      if (query.endDate) {
        const [y, m, d] = query.endDate.split('-').map(Number);
        range.lt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + 1));
      }
      where.businessDate = range;
    }

    const [sales, total] = await Promise.all([
      prisma.sale.findMany({
        where,
        include: {
          customer: true,
          user: { select: { id: true, firstName: true, lastName: true } },
          items: { include: { variant: { include: { product: true } } } },
          payments: true,
          _count: { select: { returns: true } },
        },
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.sale.count({ where }),
    ]);

    return {
      data: sales,
      meta: buildPaginationMeta(page, limit, total),
    };
  }

  /**
   * Find the bills that contain a still-returnable unit of the scanned
   * barcode's variant. Powers "scan the returned item to start an exchange":
   * the cashier scans the physical product, we surface which past sale(s) it
   * came from so they can pick the right one.
   */
  async getReturnableByBarcode(barcode: string, branchId: number) {
    // Accept an exact barcode OR an exact SKU (case-insensitive) — the cashier
    // can scan the label or type the SKU, mirroring the POS product search.
    const code = barcode.trim();
    const variant = await prisma.productVariant.findFirst({
      where: {
        OR: [
          { barcode: { equals: code, mode: 'insensitive' } },
          { sku: { equals: code, mode: 'insensitive' } },
        ],
      },
      include: { product: { include: { brand: true } } },
    });
    if (!variant) {
      throw new AppError(`Item not found: ${code}`, 404);
    }

    const saleItems = await prisma.saleItem.findMany({
      where: {
        variantId: variant.id,
        sale: {
          branchId,
          status: { in: ['completed', 'partially_returned'] },
        },
      },
      include: {
        sale: {
          select: {
            id: true,
            saleNumber: true,
            createdAt: true,
            customer: { select: { firstName: true, lastName: true } },
          },
        },
      },
      orderBy: { sale: { createdAt: 'desc' } },
      take: 50,
    });

    // Column-to-column (returnedQuantity < quantity) can't be expressed in the
    // where clause, so filter the still-returnable lines here.
    const candidates = saleItems
      .filter((si) => si.quantity - si.returnedQuantity > 0)
      .slice(0, 20)
      .map((si) => ({
        saleId: si.sale.id,
        saleNumber: si.sale.saleNumber,
        saleDate: si.sale.createdAt,
        customerName: si.sale.customer ? fullName(si.sale.customer) : null,
        saleItemId: si.id,
        productName: variant.product.name,
        size: variant.size,
        color: variant.color,
        available: si.quantity - si.returnedQuantity,
        // Show the price actually paid per unit (net of every discount), so the
        // exchange panel credits 3.6k for a 4k item sold at 10% off — not 4k.
        unitPrice: Math.round((Number(si.total) / si.quantity) * 100) / 100,
      }));

    return {
      variant: {
        productName: variant.product.name,
        size: variant.size,
        color: variant.color,
        sku: variant.sku,
        barcode: variant.barcode,
      },
      candidates,
    };
  }

  /** Attach the originating Return (original bill + returned items) when this
   *  sale settled part of its value with an exchange credit. exchangeReturnId
   *  is a plain scalar (no relation), so we resolve it here. */
  private async attachExchangeReturn(sale: any) {
    // §0: the swap this bill has already had, if any. Derived from the loaded
    // `returns` so the exchange screen can warn the cashier BEFORE they pick
    // anything, rather than at submit. Null on a bill that has only been
    // refunded against; only `Return.type === 'exchange'` counts.
    // The return window this bill sits in, so the refund and exchange screens
    // can say it has closed before the cashier picks anything.
    const withPrior = {
      ...sale,
      priorExchange: findPriorExchange(sale?.returns),
      returnWindow: sale?.createdAt ? returnWindowFor(sale.createdAt, await returnWindowDays()) : null,
    };
    if (!sale?.exchangeReturnId) return withPrior;
    const exchangeReturn = await prisma.return.findUnique({
      where: { id: sale.exchangeReturnId },
      include: {
        originalSale: { select: { id: true, saleNumber: true } },
        items: {
          include: {
            variant: { include: { product: { include: { brand: true } } } },
          },
        },
      },
    });
    return { ...withPrior, exchangeReturn };
  }

  /**
   * §0: a manager's or owner's approval to exchange a bill a second time.
   * Verifies their own credentials (the Owner PIN is shared, so it could never
   * say WHO approved) and hands back a short-lived grant scoped to this bill.
   * The audit row is written when the grant is spent on an actual exchange.
   */
  async approveExchangeOverride(
    saleId: number,
    data: { approverEmail: string; approverPassword: string }
  ) {
    const sale = await prisma.sale.findUnique({
      where: { id: saleId },
      select: { id: true, saleNumber: true, status: true },
    });
    if (!sale) throw new AppError('Sale not found', 404);
    if (sale.status === 'void') {
      throw new AppError('Cannot exchange against a voided sale', 400);
    }

    const priorExchange = findPriorExchange(
      await prisma.return.findMany({
        where: { originalSaleId: saleId, type: 'exchange' },
        select: { id: true, returnNumber: true, type: true, createdAt: true },
      })
    );
    if (!priorExchange) {
      throw new AppError(
        `Bill ${sale.saleNumber} has not been exchanged yet, so no approval is needed`,
        400
      );
    }

    const approval = await approveExchangeOverride(
      saleId,
      data.approverEmail,
      data.approverPassword
    );
    return { ...approval, saleNumber: sale.saleNumber, priorExchange };
  }

  async getSaleById(id: number) {
    const sale = await prisma.sale.findUnique({
      where: { id },
      include: {
        branch: true,
        customer: true,
        user: { select: { id: true, firstName: true, lastName: true } },
        items: {
          include: {
            variant: {
              include: {
                product: { include: { brand: true, category: true } },
              },
            },
            agent: { select: { id: true, firstName: true, lastName: true } },
            returnItems: true,
          },
        },
        payments: true,
        returns: {
          include: {
            items: {
              include: {
                variant: { include: { product: true } },
              },
            },
          },
        },
      },
    });

    if (!sale) {
      throw new AppError('Sale not found', 404);
    }

    return this.attachExchangeReturn(sale);
  }

  async getSaleBySaleNumber(saleNumber: string) {
    const sale = await prisma.sale.findFirst({
      // §bug11 — bill search is case-insensitive (and whitespace-trimmed): "w0001",
      // "W0001", " W0001 " all resolve to the same bill.
      where: { saleNumber: { equals: saleNumber.trim(), mode: 'insensitive' } },
      include: {
        branch: true,
        customer: true,
        user: { select: { id: true, firstName: true, lastName: true } },
        items: {
          include: {
            variant: {
              include: {
                product: { include: { brand: true, category: true } },
              },
            },
            agent: { select: { id: true, firstName: true, lastName: true } },
            returnItems: true,
          },
        },
        payments: true,
        returns: {
          include: {
            items: {
              include: {
                variant: { include: { product: true } },
              },
            },
          },
        },
      },
    });

    if (!sale) {
      throw new AppError('Sale not found', 404);
    }

    return this.attachExchangeReturn(sale);
  }

  async getReceiptData(id: number) {
    const sale = await prisma.sale.findUnique({
      where: { id },
      include: {
        branch: true,
        customer: true,
        user: { select: { id: true, firstName: true, lastName: true } },
        items: {
          include: {
            variant: {
              include: { product: true },
            },
          },
        },
        payments: true,
      },
    });

    if (!sale) {
      throw new AppError('Sale not found', 404);
    }

    // Exchange: goods returned at the counter, credited against this bill.
    const exchangeCredit = Number(sale.exchangeCreditAmount || 0);
    let exchangeOriginalSaleNumber: string | null = null;
    // §bug13 — the bill must list BOTH the newly sold items (above) AND the
    // items returned/exchanged against it, so the customer sees the full swap
    // on one receipt. Pull the exchange Return's lines here.
    let exchangedItems: Array<{
      name: string;
      variant: string;
      sku: string;
      quantity: number;
      unitPrice: number;
      mrp: number;
      total: number;
    }> = [];
    if (sale.exchangeReturnId) {
      const ret = await prisma.return.findUnique({
        where: { id: sale.exchangeReturnId },
        include: {
          originalSale: { select: { saleNumber: true } },
          items: {
            include: {
              saleItem: { include: { variant: { include: { product: true } } } },
            },
          },
        },
      });
      exchangeOriginalSaleNumber = ret?.originalSale?.saleNumber ?? null;
      exchangedItems = (ret?.items ?? []).map((ri) => {
        const si = ri.saleItem;
        const netUnit = si.quantity > 0 ? Number(si.total) / si.quantity : Number(si.total);
        const mrp =
          si.variant.mrpOverride != null
            ? Number(si.variant.mrpOverride)
            : si.variant.product.mrp != null
            ? Number(si.variant.product.mrp)
            : Number(si.variant.product.basePrice);
        return {
          name: si.variant.product.name,
          variant: `${si.variant.size} / ${si.variant.color}`,
          sku: si.variant.sku,
          quantity: ri.quantity,
          unitPrice: Math.round(netUnit * 100) / 100,
          mrp: Math.round(mrp * 100) / 100,
          total: Math.round(netUnit * ri.quantity * 100) / 100,
        };
      });
    }
    const exchangeRefund =
      exchangeCredit > Number(sale.total)
        ? Math.round((exchangeCredit - Number(sale.total)) * 100) / 100
        : 0;

    // §upi — a "scan to pay" QR with the payable amount pre-filled, printed on
    // the bill when a store VPA is configured. Amount = what's actually due
    // (total less any exchange credit); skipped when nothing is payable.
    const amountDue = Math.max(0, Number(sale.total) - exchangeCredit);
    // bug3 — receipts print the DEFAULT collection account. Which account was
    // actually used at the counter is a payment-time choice; the receipt QR is
    // a convenience for paying afterwards, so it uses the store's default.
    const upiCfg = normaliseUpiConfig(await getSetting<unknown>('upiConfig', DEFAULT_UPI_CONFIG));
    const upiAccount = defaultUpiAccount(upiCfg);
    let upiQr: string | null = null;
    let upiVpa: string | null = null;
    let upiAmount = 0;
    if (upiAccount && amountDue > 0) {
      upiVpa = upiAccount.vpa;
      upiAmount = amountDue;
      const uri = buildUpiUri({
        vpa: upiAccount.vpa,
        name: upiAccount.merchantName || sale.branch.name,
        amount: amountDue,
        note: sale.saleNumber,
      });
      upiQr = await upiQrDataUrl(uri);
    }

    // Points the customer can actually spend when they walk out with this bill,
    // rewound from the live wallet so a reprint still shows the day's number.
    // Null for a walk-in — the receipt then prints no balance line at all.
    const loyaltyPointsBalance = await receiptLoyaltyBalance(sale);

    return {
      receiptHeader: sale.branch.receiptHeader,
      receiptFooter: sale.branch.receiptFooter,
      returnPolicy: sale.branch.returnPolicy,
      branchName: sale.branch.name,
      branchAddress: sale.branch.address,
      branchPhone: sale.branch.phone,
      saleNumber: sale.saleNumber,
      date: sale.createdAt,
      // §bug1 — trading day for the printed date (time still comes from `date`).
      businessDate: sale.businessDate ?? sale.createdAt,
      cashier: [sale.user.firstName, sale.user.lastName].filter(Boolean).join(' '),
      customer: sale.customer
        ? { name: fullName(sale.customer), phone: sale.customer.phone }
        : null,
      items: sale.items.map((item) => ({
        name: item.variant.product.name,
        variant: `${item.variant.size} / ${item.variant.color}`,
        sku: item.variant.sku,
        quantity: item.quantity,
        unitPrice: Number(item.unitPrice),
        discount: Number(item.discount),
        taxAmount: Number(item.taxAmount),
        total: Number(item.total),
        // §2.4/bug8 — for a clearance line, surface the original MRP so the
        // receipt can print "was <MRP>" beside the fixed clearance price.
        isClearance: Boolean((item as any).isClearance),
        // Prefer the MRP snapshotted at sale time; fall back to the variant for
        // pre-snapshot rows (nullable column, backfilled best-effort).
        // Last resort is the charged price, never product.basePrice: basePrice is
        // a Sale Price template (CLAUDE.md §3), and printing it as the tag price
        // showed a saving that was never on the shelf.
        mrp:
          (item as any).mrp != null
            ? Number((item as any).mrp)
            : item.variant.mrpOverride != null
            ? Number(item.variant.mrpOverride)
            : item.variant.product.mrp != null
            ? Number(item.variant.product.mrp)
            : Number(item.unitPrice),
        // Per-item share of the loyalty points redeemed on this bill. The
        // redemption was apportioned across lines by paid value, so each line
        // carries `redeemed × (lineTotal / saleTotal)`. This is the SAME ratio
        // the return path uses to restore points (returnValue / settledValue),
        // so what the bill shows per item is exactly what a return of that item
        // gives back. Zero when nothing was redeemed.
        loyaltyPointsRedeemed:
          sale.loyaltyPointsRedeemed > 0 && Number(sale.total) > 0
            ? Math.round(
                (sale.loyaltyPointsRedeemed * Number(item.total)) / Number(sale.total)
              )
            : 0,
        // §1.2 — surface sale-policy flags so the printed bill can mark and
        // highlight non-returnable / exchange-only goods for the customer.
        nonReturnable: Boolean((item as any).nonReturnable) || item.variant.product.nonReturnable,
        exchangeOnly: item.variant.product.exchangeOnly,
      })),
      subtotal: Number(sale.subtotal),
      taxAmount: Number(sale.taxAmount),
      discountAmount: Number(sale.discountAmount),
      total: Number(sale.total),
      payments: sale.payments.map((p) => ({
        method: p.method,
        amount: Number(p.amount),
        referenceNumber: p.referenceNumber,
      })),
      loyaltyPointsEarned: sale.loyaltyPointsEarned,
      loyaltyPointsRedeemed: sale.loyaltyPointsRedeemed,
      loyaltyPointsBalance,
      exchangeCredit,
      exchangeRefund,
      exchangeOriginalSaleNumber,
      exchangedItems,
      // UPI scan-to-pay QR (data URL) + its VPA and amount, or null when unset.
      upiQr,
      upiVpa,
      upiAmount,
    };
  }

  /**
   * §1.3a — customer-facing refund/exchange breakup receipt data. For each
   * returned line it shows the original tag/MRP price, the net price actually
   * paid after all adjustments (the stored effective per-unit price, so the
   * figure is derived from net paid — never the tag price), and the resulting
   * refund value. Plus the refund method breakup and any loyalty points
   * returned to the wallet.
   */
  async getReturnReceiptData(returnId: number) {
    const ret = await prisma.return.findUnique({
      where: { id: returnId },
      include: {
        branch: true,
        user: { select: { firstName: true, lastName: true } },
        originalSale: { include: { customer: true } },
        items: {
          include: {
            saleItem: { include: { variant: { include: { product: true } } } },
          },
        },
      },
    });
    if (!ret) throw new AppError('Return not found', 404);

    const items = ret.items.map((ri) => {
      const si = ri.saleItem;
      const mrpUnit = Number(si.unitPrice);
      // Effective per-unit price actually paid = stored line total ÷ quantity
      // (already net of every adjustment — offers, manual/special, loyalty,
      // Owner Discretion Discount). This is what the refund is derived from.
      const netUnit = si.quantity > 0 ? Number(si.total) / si.quantity : Number(si.total);
      const refund = Math.round(netUnit * ri.quantity * 100) / 100;
      return {
        name: si.variant.product.name,
        variant: `${si.variant.size} / ${si.variant.color}`,
        sku: si.variant.sku,
        quantity: ri.quantity,
        mrpUnit: Math.round(mrpUnit * 100) / 100,
        netUnit: Math.round(netUnit * 100) / 100,
        perUnitAdjustment: Math.round((mrpUnit - netUnit) * 100) / 100,
        refund,
      };
    });

    return {
      receiptHeader: ret.branch.receiptHeader,
      receiptFooter: ret.branch.receiptFooter,
      branchName: ret.branch.name,
      branchAddress: ret.branch.address,
      branchPhone: ret.branch.phone,
      returnNumber: ret.returnNumber,
      originalSaleNumber: ret.originalSale.saleNumber,
      type: ret.type,
      date: ret.createdAt,
      cashier: [ret.user.firstName, ret.user.lastName].filter(Boolean).join(' '),
      customer: ret.originalSale.customer
        ? { name: fullName(ret.originalSale.customer), phone: ret.originalSale.customer.phone }
        : null,
      items,
      refundTotal: Number(ret.total),
      refundMode: ret.refundMode,
      refundBreakup: (ret.refundBreakup as { method: string; amount: number }[] | null) || [],
      loyaltyPointsRestored: ret.loyaltyPointsRestored,
    };
  }

  /**
   * §1.2a — record a failed-inspection rejection. Inspection happens BEFORE
   * acceptance: if an item fails, no return/exchange transaction occurs and no
   * inventory moves — but the attempt is logged (item/SKU, customer mobile,
   * cashier, timestamp, reason) so refusals leave a trail for dispute handling
   * and SKU quality/fraud review.
   */
  async logInspectionRejection(
    saleId: number,
    data: { saleItemIds?: number[]; reason: string; customerMobile?: string },
    userId: number,
    branchId: number
  ) {
    const sale = await prisma.sale.findUnique({
      where: { id: saleId },
      include: {
        customer: true,
        items: { include: { variant: true } },
      },
    });
    if (!sale) throw new AppError('Sale not found', 404);

    const picked = data.saleItemIds?.length
      ? sale.items.filter((i) => data.saleItemIds!.includes(i.id))
      : sale.items;
    const skus = picked.map((i) => i.variant.sku);
    const mobile = data.customerMobile || sale.customer?.phone || null;

    await recordAudit(prisma, {
      action: 'return.rejected',
      entityType: 'sale',
      entityId: saleId,
      userId,
      branchId,
      reason: data.reason,
      data: {
        saleNumber: sale.saleNumber,
        saleItemIds: picked.map((i) => i.id),
        skus,
        customerMobile: mobile,
      },
    });

    return { saleId, saleNumber: sale.saleNumber, rejectedSkus: skus, reason: data.reason };
  }

  async processReturn(
    saleId: number,
    data: {
      items: { saleItemId: number; quantity: number; condition: 'resellable' | 'damaged' }[];
      reasonCode?: string | null;
      reason?: string | null;
      // How the refund is settled. Default 'proportional' mirrors the original
      // payment split. Bug#1 / §2.2b — the refund is NOT tied to the original
      // method: the cashier may force a single method OR provide `refundSplit`
      // (an explicit cash/card/UPI breakup that must sum to the refund total).
      // No role gate — the choice is free and every refund is audit-logged.
      refundMode?: 'proportional' | 'cash' | 'card' | 'upi';
      refundSplit?: { method: 'cash' | 'card' | 'upi'; amount: number }[];
      // §2.4 — a Manager's or Owner's authorisation to refund clearance goods.
      // Only read when the basket actually contains a clearance line. Null is a
      // real case: an untouched PIN input posts null, not undefined.
      ownerPin?: string | null;
    },
    userId: number,
    branchId: number,
    role?: string
  ) {
    // §5.2 — resolved before the transaction: a missing or unknown reason is
    // refused without taking any locks.
    const refundReason = resolveReturnReason(data, { required: true });

    return prisma.$transaction(async (tx) => {
      // Get the original sale + how it was paid (needed to refund to the
      // original sources rather than blindly handing back cash).
      const sale = await tx.sale.findUnique({
        where: { id: saleId },
        include: {
          items: { include: { variant: { include: { product: true } } } },
          payments: true,
        },
      });

      if (!sale) {
        throw new AppError('Sale not found', 404);
      }

      if (sale.status === 'void') {
        throw new AppError('Cannot return a voided sale', 400);
      }

      // The Settings return window covers refunds and exchanges alike.
      const window = returnWindowFor(sale.createdAt, await returnWindowDays());
      if (!window.open) {
        throw new AppError(returnWindowClosedMessage('refund', sale.saleNumber, window), 400);
      }

      // Bug#1 / §2.2b — refund method is freely chosen (no role gate). An
      // explicit split takes precedence over a single-method / proportional mode.
      const hasSplit = Array.isArray(data.refundSplit) && data.refundSplit.length > 0;
      const refundMode = hasSplit ? 'split' : data.refundMode ?? 'proportional';

      const saleItemsMap = new Map(sale.items.map((i) => [i.id, i]));

      let returnSubtotal = 0;
      let returnTax = 0;
      const returnItemsData: Array<{
        saleItemId: number;
        variantId: number;
        quantity: number;
        unitPrice: number;
        condition: 'resellable' | 'damaged';
      }> = [];
      // Lines the customer may only get money back on with a senior's blessing.
      const clearanceLines: { saleItemId: number; productName: string }[] = [];

      // Validate return quantities
      for (const item of data.items) {
        const saleItem = saleItemsMap.get(item.saleItemId);

        if (!saleItem) {
          throw new AppError(`Sale item ${item.saleItemId} not found in this sale`, 400);
        }

        // Enforce sale policy (`pos/exchange-policy.ts`). Goods flagged by the
        // product, or sold as-is by the cashier, never come back for money.
        // Clearance goods do — but only once a Manager or Owner has authorised
        // it, which is checked in one place after this loop.
        // Exchange-only goods can't be refund-returned (use an exchange).
        const product = (saleItem as any).variant?.product;
        const productName = product?.name ?? `item ${item.saleItemId}`;
        const rule = refundRule({
          isClearance: Boolean((saleItem as any).isClearance),
          lineNonReturnable: Boolean((saleItem as any).nonReturnable),
          productNonReturnable: Boolean(product?.nonReturnable),
        });
        if (rule === 'never') {
          throw new AppError(`${productName} is marked non-returnable and cannot be returned`, 400);
        }
        if (rule === 'owner-pin') {
          clearanceLines.push({ saleItemId: item.saleItemId, productName });
        }
        if (product?.exchangeOnly) {
          throw new AppError(`${productName} is exchange-only — process an exchange, not a refund`, 400);
        }

        const availableForReturn = saleItem.quantity - saleItem.returnedQuantity;

        if (item.quantity > availableForReturn) {
          throw new AppError(
            `Cannot return ${item.quantity} of sale item ${item.saleItemId}. Max returnable: ${availableForReturn}`,
            400
          );
        }

        // Refund what the customer ACTUALLY paid for this line, not the shelf
        // price. SaleItem.total already nets out every discount — the offer,
        // the apportioned bill-level manual discount, AND the apportioned
        // loyalty redemption — so (total / quantity) is the true per-unit paid
        // amount. (effectiveUnitPrice only reflected offers, so it over-refunded
        // whenever a manual or loyalty discount was applied — the ₹2780 bug.)
        // Prices are tax-inclusive (MRP), so the refund IS the line total; the
        // extracted GST is recorded separately for the GSTR-1 credit-note trail.
        const paidPerUnit = Number(saleItem.total) / saleItem.quantity;
        const unitPrice = Math.round(paidPerUnit * 100) / 100;
        const itemSubtotal = paidPerUnit * item.quantity;
        const itemTax = (Number(saleItem.taxAmount) / saleItem.quantity) * item.quantity;

        returnSubtotal += itemSubtotal;
        returnTax += itemTax;

        returnItemsData.push({
          saleItemId: item.saleItemId,
          variantId: saleItem.variantId,
          quantity: item.quantity,
          unitPrice,
          condition: item.condition,
        });
      }

      // §2.4 — clearance goods are refundable, but the call is a Manager's or an
      // Owner's, never a cashier's. Checked once for the whole basket: the PIN
      // authorises this refund, not each line of it.
      //
      // The printed bill still says NON-RETURNABLE (`receipt-pdf.ts`). That is
      // the position the shop takes with the customer; this is the exception it
      // keeps the right to make, which is why it costs a PIN.
      if (clearanceLines.length > 0) {
        const names = clearanceLines.map((l) => l.productName).join(', ');
        if (!data.ownerPin) {
          throw new AppError(
            `${names} sold from clearance. Only a Manager or Owner can refund clearance goods — enter the Owner PIN to authorise.`,
            403
          );
        }
        await verifyOwnerPin(data.ownerPin);
      }

      returnSubtotal = Math.round(returnSubtotal * 100) / 100;
      returnTax = Math.round(returnTax * 100) / 100;
      // Tax-inclusive: returnSubtotal already contains the GST the customer
      // paid. The refund amount = returnSubtotal, not returnSubtotal + tax.
      const returnTotal = returnSubtotal;

      const returnNumber = generateNumber('RT');

      // ─── Refund settlement ────────────────────────────────────────────
      // sum(SaleItem.total) == sale.total == the cash/card/UPI the customer
      // actually tendered (loyalty was already netted out of the line totals).
      // So `returnTotal` is the cash-side amount to give back; the loyalty
      // portion is restored as points separately. Apportion both by the share
      // of the sale's settled value being returned.
      const settledCash = Number(sale.total); // cash/card/upi tendered
      const fraction =
        settledCash > 0 ? Math.min(1, returnTotal / settledCash) : (returnTotal > 0 ? 1 : 0);

      // Split the cash refund across the original tenders.
      const cashTenders = sale.payments.filter((p) => p.status !== 'refunded');
      const tenderTotal = cashTenders.reduce((s, p) => s + Number(p.amount), 0);
      let refundBreakup: { method: string; amount: number }[] = [];
      if (hasSplit) {
        // Bug#1 — explicit cash/card/UPI split. Validate methods, positive
        // amounts, and that the split sums to the refund total (paisa drift ok).
        const allowed = new Set(['cash', 'card', 'upi']);
        for (const s of data.refundSplit!) {
          if (!allowed.has(s.method)) throw new AppError(`Invalid refund method: ${s.method}`, 400);
          if (!(Number(s.amount) > 0)) throw new AppError('Each refund split amount must be greater than 0', 400);
        }
        const splitSum = Math.round(data.refundSplit!.reduce((t, s) => t + Number(s.amount), 0) * 100) / 100;
        if (Math.abs(splitSum - returnTotal) > 0.5) {
          throw new AppError(
            `Refund split (₹${splitSum}) must equal the refund total (₹${returnTotal})`,
            400
          );
        }
        refundBreakup = data.refundSplit!.map((s) => ({
          method: s.method,
          amount: Math.round(Number(s.amount) * 100) / 100,
        }));
      } else if (refundMode === 'proportional') {
        if (tenderTotal > 0) {
          const byMethod = new Map<string, number>();
          for (const p of cashTenders) {
            const share = (Number(p.amount) / tenderTotal) * returnTotal;
            byMethod.set(p.method, (byMethod.get(p.method) ?? 0) + share);
          }
          refundBreakup = [...byMethod].map(([method, amount]) => ({
            method,
            amount: Math.round(amount * 100) / 100,
          }));
        } else if (returnTotal > 0) {
          // No recorded tender (e.g. fully points/exchange-settled) — give cash.
          refundBreakup = [{ method: 'cash', amount: returnTotal }];
        }
      } else {
        // Single chosen method (cash/card/upi), regardless of original payment.
        refundBreakup = [{ method: refundMode, amount: returnTotal }];
      }
      // Fix any rounding drift so the breakup sums exactly to returnTotal.
      if (refundBreakup.length > 0) {
        const drift =
          Math.round((returnTotal - refundBreakup.reduce((s, r) => s + r.amount, 0)) * 100) / 100;
        if (drift !== 0) refundBreakup[0].amount = Math.round((refundBreakup[0].amount + drift) * 100) / 100;
      }

      // Loyalty: restore the redeemed points consumed by the returned items, and
      // claw back the points earned on them, proportional to the returned share.
      const pointsRestored = Math.round((sale.loyaltyPointsRedeemed || 0) * fraction);
      const pointsReversed = Math.round((sale.loyaltyPointsEarned || 0) * fraction);

      // Create Return record
      const returnRecord = await tx.return.create({
        data: {
          originalSaleId: saleId,
          branchId,
          userId,
          returnNumber,
          type: 'return',
          ...refundReason,
          businessDate: await businessDateForUser(tx, userId),
          subtotal: returnSubtotal,
          taxAmount: returnTax,
          total: returnTotal,
          status: 'completed',
          refundMode,
          refundBreakup,
          loyaltyPointsRestored: pointsRestored,
          loyaltyPointsReversed: pointsReversed,
          approvedBy: refundMode !== 'proportional' ? userId : null,
          items: {
            create: returnItemsData.map((item) => ({
              saleItemId: item.saleItemId,
              variantId: item.variantId,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              condition: item.condition,
            })),
          },
        },
        include: {
          items: {
            include: {
              variant: { include: { product: true } },
            },
          },
        },
      });

      // Update SaleItem.returnedQuantity and restock if resellable
      for (const item of returnItemsData) {
        await tx.saleItem.update({
          where: { id: item.saleItemId },
          data: { returnedQuantity: { increment: item.quantity } },
        });

        if (item.condition === 'resellable') {
          await tx.inventory.upsert({
            where: {
              variantId_branchId: {
                variantId: item.variantId,
                branchId,
              },
            },
            update: { quantity: { increment: item.quantity } },
            create: {
              variantId: item.variantId,
              branchId,
              quantity: item.quantity,
            },
          });

          await tx.inventoryMovement.create({
            data: {
              variantId: item.variantId,
              branchId,
              type: MovementType.return,
              quantity: item.quantity,
              referenceId: returnRecord.id,
              referenceType: 'return',
              createdBy: userId,
            },
          });
        }
      }

      // Determine new sale status
      const updatedSaleItems = await tx.saleItem.findMany({
        where: { saleId },
      });

      const allReturned = updatedSaleItems.every(
        (item) => item.returnedQuantity >= item.quantity
      );
      const someReturned = updatedSaleItems.some(
        (item) => item.returnedQuantity > 0
      );

      let newStatus: SaleStatus = sale.status;
      if (allReturned) {
        newStatus = 'returned';
      } else if (someReturned) {
        newStatus = 'partially_returned';
      }

      await tx.sale.update({
        where: { id: saleId },
        data: { status: newStatus },
      });

      // ─── Customer-side effects: loyalty wallet + lifetime spend ──────────
      if (sale.customerId && (pointsRestored !== 0 || pointsReversed !== 0 || returnTotal > 0)) {
        const pointsDelta = pointsRestored - pointsReversed;
        await tx.customer.update({
          where: { id: sale.customerId },
          data: {
            loyaltyPoints: { increment: pointsDelta },
            totalSpent: { decrement: returnTotal },
          },
        });
        if (pointsRestored > 0) {
          await tx.loyaltyTransaction.create({
            data: {
              customerId: sale.customerId,
              saleId,
              points: pointsRestored,
              type: 'adjusted',
              description: `Points restored on return ${returnNumber}`,
            },
          });
        }
        if (pointsReversed > 0) {
          await tx.loyaltyTransaction.create({
            data: {
              customerId: sale.customerId,
              saleId,
              points: -pointsReversed,
              type: 'adjusted',
              description: `Earned points reversed on return ${returnNumber}`,
            },
          });
        }
      }

      // Any voucher-tendered portion of the refund goes back onto the voucher,
      // not the cash drawer — re-credit the balance.
      const voucherRefund = refundBreakup
        .filter((r) => r.method === 'voucher')
        .reduce((s, r) => s + r.amount, 0);
      if (voucherRefund > 0) {
        await creditBackVouchers(tx, saleId, voucherRefund, userId, branchId);
      }

      // Re-settle the salesman/cashier commission for the returned value.
      await reconcileCommissionsForSale(tx, saleId, userId, branchId);

      // Audit trail — who refunded what, how, and (if overridden) why.
      await recordAudit(tx, {
        action: refundMode === 'proportional' ? 'return.created' : 'refund.method_overridden',
        entityType: 'return',
        entityId: returnRecord.id,
        userId,
        branchId,
        reason: refundReason.reason ?? undefined,
        data: {
          saleNumber: sale.saleNumber,
          returnTotal,
          refundMode,
          refundBreakup,
          loyaltyPointsRestored: pointsRestored,
          loyaltyPointsReversed: pointsReversed,
        },
      });

      // §2.4 — a clearance refund is an exception to the printed policy, so it
      // gets its own row rather than hiding inside `return.created`. Written
      // where the PIN is SPENT, so the log never claims an authorisation that
      // did not turn into a refund.
      //
      // `userId` is the cashier who processed it, NOT the person who approved:
      // the Owner PIN is one shared secret (§6.4), so it can say that somebody
      // senior agreed and never who. `Return.approvedBy` is left null for the
      // same reason — an approver's name there would be a guess. If the shop
      // ever needs the name, the credentials handshake in
      // `services/exchange-override.ts` is the pattern to copy.
      if (clearanceLines.length > 0) {
        await recordAudit(tx, {
          action: 'refund.clearance_authorised',
          entityType: 'return',
          entityId: returnRecord.id,
          userId,
          branchId,
          reason: refundReason.reason ?? undefined,
          data: {
            saleNumber: sale.saleNumber,
            clearanceItems: clearanceLines,
            authorisedBy: 'owner-pin',
            processedByUserId: userId,
            returnTotal,
          },
        });
      }

      return { returnRecord, refundAmount: returnTotal, refundBreakup, refundMode };
    });
  }

  /**
   * Bulk-assign agent to sale items. Supports both:
   * - All items in a sale (agentId on body, no items array)
   * - Specific items (items: [{ saleItemId, agentId }])
   */
  async assignAgents(
    saleId: number,
    data: {
      agentId?: number;
      items?: Array<{ saleItemId: number; agentId: number | null }>;
    }
  ) {
    const sale = await prisma.sale.findUnique({
      where: { id: saleId },
      include: { items: { select: { id: true } } },
    });
    if (!sale) throw new AppError('Sale not found', 404);

    if (data.items && data.items.length > 0) {
      // Per-item assignment
      const itemIds = new Set(sale.items.map((i) => i.id));
      for (const entry of data.items) {
        if (!itemIds.has(entry.saleItemId)) {
          throw new AppError(`Sale item ${entry.saleItemId} not found in sale ${saleId}`, 400);
        }
      }
      await prisma.$transaction(
        data.items.map((entry) =>
          prisma.saleItem.update({
            where: { id: entry.saleItemId },
            data: { agentId: entry.agentId },
          })
        )
      );
    } else if (data.agentId !== undefined) {
      // Bulk: set same agent on all items
      await prisma.saleItem.updateMany({
        where: { saleId },
        data: { agentId: data.agentId },
      });
    } else {
      throw new AppError('Provide agentId (for all items) or items array (per item)', 400);
    }

    return prisma.sale.findUnique({
      where: { id: saleId },
      include: {
        items: {
          include: {
            variant: { include: { product: true } },
            agent: { select: { id: true, firstName: true, lastName: true } },
          },
        },
      },
    });
  }

  /**
   * bug5 — limited bill editing: correct the customer name / contact on an
   * already-closed bill.
   *
   * Deliberately narrow. Closed bills are immutable for anything that touches
   * money — no line items, no quantities, no prices, no totals, no payments —
   * because those feed GST, commission and the day's reconciliation. The only
   * thing correctable here is who the bill belongs to, which is exactly the
   * mistake that actually happens at the counter (a misheard name, a digit
   * wrong in the phone number) and which currently forces a void-and-rebill.
   *
   * Two shapes, chosen by whether the bill already has a customer:
   *   - attached    → the customer record itself is corrected in place, so the
   *                   fix follows their loyalty balance and purchase history
   *                   instead of stranding it under a misspelling.
   *   - walk-in     → find-or-create by phone and attach, which is how a
   *                   forgotten customer gets added after the fact.
   *
   * Every edit is audited with before/after, since it rewrites a closed bill.
   */
  /**
   * bug5 (limited bill editing): correct WHO a completed bill belongs to.
   *
   * The bill itself is a banked financial record and stays frozen. A `Sale`
   * keeps no copy of the customer's name or contact, only `customerId`, so the
   * correction is applied to the `Customer` row and therefore shows on every
   * one of their bills at once, with their loyalty and purchase history still
   * attached to the single record.
   *
   * How the money is bounded, deliberately:
   *  - the only write to `Customer` is the literal object below, whose keys are
   *    all contact fields;
   *  - the only write to `Sale` is `{ customerId }`, and it is reachable only
   *    when the bill had no customer at all (a walk-in asking to be added
   *    afterwards). An already-attached bill is never re-pointed;
   *  - nothing here reads or writes a line, quantity, price, discount, total,
   *    payment, date, cashier or agent.
   *
   * Every edit is written to the shared `AuditLog` with before and after.
   */
  async updateBillCustomer(
    saleId: number,
    data: {
      firstName: string;
      lastName?: string | null;
      phone: string;
      email?: string | null;
      address?: string | null;
    },
    userId: number,
    branchId: number
  ) {
    const sale = await prisma.sale.findUnique({
      where: { id: saleId },
      include: { customer: true },
    });
    if (!sale) throw new AppError('Sale not found', 404);
    if (sale.status === 'void') {
      throw new AppError('This bill is void, its customer cannot be edited', 400);
    }

    const firstName = data.firstName.trim();
    const lastName = data.lastName?.trim() || null;
    const email = data.email?.trim() || null;
    const address = data.address?.trim() || null;
    if (!firstName) throw new AppError('Customer name is required', 400);

    // Correcting an existing customer: the 10 digit rule applies to a number
    // being CHANGED, while one left as it was is kept verbatim so the
    // customers who predate the rule are still editable. A walk-in being
    // attached is a brand new record, so it gets the rule unconditionally.
    let phone: string;
    if (sale.customer) {
      phone = resolvePhoneChange(data.phone, sale.customer.phone);
    } else {
      if (!isValidPhone(data.phone)) throw new AppError(PHONE_MESSAGE, 400);
      phone = normalizePhone(data.phone);
    }

    // Phone is unique across customers, so a correction that lands on a
    // DIFFERENT customer is a merge (or a re-link), not a rename. Refuse it
    // rather than silently moving history between two real people. On a
    // walk-in bill `sale.customerId` is null, so any existing holder trips
    // this too: attaching a bill to someone who is already on file is
    // re-linking, which this endpoint deliberately does not do.
    const holder = await prisma.customer.findUnique({ where: { phone } });
    if (holder && holder.id !== sale.customerId) {
      throw new AppError(
        `${phone} already belongs to another customer (${[holder.firstName, holder.lastName]
          .filter(Boolean)
          .join(' ')}). Use that number's existing record instead.`,
        409
      );
    }

    const snapshot = (c: {
      id: number;
      firstName: string;
      lastName: string | null;
      phone: string;
      email: string | null;
      address: string | null;
    }) => ({
      customerId: c.id,
      firstName: c.firstName,
      lastName: c.lastName,
      phone: c.phone,
      email: c.email,
      address: c.address,
    });

    const before = sale.customer ? snapshot(sale.customer) : null;

    // Contact fields only. Adding anything else to this object, or spreading
    // the request body into it, is what this endpoint exists to prevent.
    const contact = { firstName, lastName, phone, email, address };

    const customer = sale.customerId
      ? await prisma.customer.update({ where: { id: sale.customerId }, data: contact })
      : await prisma.customer.create({ data: contact });

    // Walk-in bills only, and `customerId` is the single column written.
    if (!sale.customerId) {
      await prisma.sale.update({
        where: { id: saleId },
        data: { customerId: customer.id },
      });
    }

    await recordAudit(prisma, {
      action: 'sale.customerEdited',
      entityType: 'sale',
      entityId: saleId,
      userId,
      branchId,
      data: {
        saleNumber: sale.saleNumber,
        original: before,
        updated: snapshot(customer),
      },
    });

    return {
      saleId,
      customer: {
        id: customer.id,
        firstName: customer.firstName,
        lastName: customer.lastName,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
      },
      attached: !sale.customerId,
    };
  }

  /**
   * KAN-27: link a customer who is already on file to a bill rung up as a
   * walk-in. Only `Sale.customerId` is written: the customer's own record, their
   * loyalty points and points history, tier and totals are left exactly as they
   * are, so linking an old bill never mints or moves rewards. A bill that
   * already has a customer is corrected through `updateBillCustomer` instead;
   * re-pointing it at someone else would move purchase history between people.
   */
  async linkBillCustomer(saleId: number, customerId: number, userId: number, branchId: number) {
    const sale = await prisma.sale.findUnique({ where: { id: saleId } });
    if (!sale) throw new AppError('Sale not found', 404);
    if (sale.status === 'void') {
      throw new AppError('This bill is void, its customer cannot be edited', 400);
    }
    if (sale.customerId) {
      throw new AppError('This bill already has a customer. Correct their details instead.', 409);
    }
    const customer = await prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new AppError('Customer not found', 404);

    await prisma.sale.update({ where: { id: saleId }, data: { customerId } });

    await recordAudit(prisma, {
      action: 'sale.customerLinked',
      entityType: 'sale',
      entityId: saleId,
      userId,
      branchId,
      data: {
        saleNumber: sale.saleNumber,
        customerId: customer.id,
        customer: [customer.firstName, customer.lastName].filter(Boolean).join(' '),
        phone: customer.phone,
      },
    });

    return {
      saleId,
      customer: {
        id: customer.id,
        firstName: customer.firstName,
        lastName: customer.lastName,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
      },
      attached: true,
    };
  }
}

export const salesService = new SalesService();
