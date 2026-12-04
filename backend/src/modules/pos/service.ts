import prisma from '../../config/database';
import { AppError } from '../../middleware/errorHandler';
import { generateNumber } from '../../utils/helpers';
import { returnWindowClosedMessage, returnWindowDays, returnWindowFor } from './return-window';
import { MovementType, PaymentMethod, Prisma, SaleChannel } from '@prisma/client';
import { getPaymentGateway } from '../../services/payment-gateway';
import { evaluateCart as evaluateCartEngine, CartLine } from '../offers/engine';
import { getSetting } from '../settings/service';
import { reconcileCommissionsForSale } from '../../services/commission-reconcile';
import { redeemVouchers } from '../vouchers/service';
import { recordAudit } from '../../services/audit';
import { verifyOwnerPin } from '../../services/owner-pin';
import { gstRateForPrice } from '../../utils/tax';
import { createProduct as createProductService } from '../products/service';
import { slugify } from '../../utils/helpers';
import { canExchangeLine, clearanceCashOutBlocked } from './exchange-policy';
import {
  carriedCustomerId,
  findPriorExchange,
  oneExchangePerBillMessage,
} from './exchange-limit';
import {
  ExchangeOverrideGrant,
  verifyExchangeOverrideGrant,
} from '../../services/exchange-override';
import { snapshotMrp, tagMrp } from './tag-mrp';
import { canSeeLandingCost, formatDdMmYyyy } from '@clothing-erp/shared';
import { resolveReturnReason } from './return-reason';
import { pointsExpiryDate } from '../loyalty/expiry';
import { markBasketsBilled } from '../floor-baskets/service';
import {
  businessDateOf,
  istBusinessDate,
  istHour,
  SHIFT_CUTOFF_HOUR,
} from '../../utils/business-date';
import { liveHoldsForVariant, paidUnfulfilledClaims } from '../shop/availability';
import { floorAddOnFor, lineFloor } from './floor-guidance';
import {
  landedUnitCost,
  landingPriceOf,
  nonClearanceChargePrice as sharedNonClearanceChargePrice,
  PricedVariant,
} from './pricing';

/**
 * Atomically allocate the next human-friendly bill number for a channel
 * (W-0001 walk-in / O-0001 online). The counter row is keyed by the stable
 * channel name, so changing the display prefix in Settings never resets it.
 * Must run inside a transaction.
 */
async function nextBillNumber(
  tx: Prisma.TransactionClient,
  channel: SaleChannel
): Promise<string> {
  const cfg = await getSetting<{ walkin: string; online: string; pad: number }>(
    'billNumbering',
    { walkin: 'W', online: 'O', pad: 4 }
  );
  const seq = await tx.billSequence.upsert({
    where: { key: channel },
    create: { key: channel, lastNumber: 1 },
    update: { lastNumber: { increment: 1 } },
  });
  const prefix = channel === 'online' ? cfg.online : cfg.walkin;
  // §bug12 — no hyphen: W0001 / O0001 (was W-0001 / O-0001).
  return `${prefix}${String(seq.lastNumber).padStart(cfg.pad ?? 4, '0')}`;
}

// A trading-day value (UTC midnight of the India day) for messages: "14-07-2026".
function formatBusinessDate(d: Date): string {
  return formatDdMmYyyy(d);
}

// §tz/§11.0 — the trading-day helpers (IST, shift-frozen business date, the
// 4 am cutoff) live in utils/business-date.ts, shared with returns and the
// dashboard so every module agrees on what "today" is.

// §tax — GST is ALWAYS computed and stored on every sale (for GST records /
// GSTR-1), regardless of the `gstComplianceEnabled` setting. That setting is a
// pure DISPLAY switch: it only controls whether the stored GST is shown on
// bills, receipts and the P&L — it never changes what is recorded.

/** What a checkout is asked to bill. Mirrors `checkoutSchema` (validators.ts). */
export interface CheckoutInput {
  items: {
    barcode: string;
    quantity: number;
    agentId?: number;
    nonReturnable?: boolean;
    discretionaryPct?: number;
    // §7.2 — how `agentId` was learned: scanned on the floor, or picked at the till.
    attribution?: 'salesfloor' | 'counter';
  }[];
  customerId?: number;
  channel?: 'walkin' | 'online';
  clientRef?: string;
  offline?: boolean;
  payments: { method: string; amount: number; referenceNumber?: string; identifier?: string }[];
  floorBasketIds?: number[];
  vouchers?: { code: string; amount: number }[];
  discountAmount?: number;
  // §12 — special (flat) discount portion of discountAmount, kept separate
  // for the itemized bill breakup. Does not change totals.
  specialDiscount?: number;
  loyaltyPointsRedeem?: number;
  ownerPin?: string;
  notes?: string;
  exchange?: {
    originalSaleId: number;
    returnItems: { saleItemId: number; quantity: number; condition: 'resellable' | 'damaged' }[];
    reasonCode?: string | null;
    reason?: string | null;
    /**
     * §0 one exchange per bill: a manager's or owner's signed approval to
     * swap against a bill that has already been exchanged. Issued by
     * `POST /sales/:saleId/exchange-override`.
     */
    overrideGrant?: string;
  };
}

/**
 * Checkout options only server code may set. Deliberately NOT part of the
 * request-shaped `data`: controllers pass `req.body` straight through, so
 * anything in `data` is something a client could send.
 */
export interface CheckoutInternal {
  /**
   * Dashboard §15.5 — finalising a pending sale. The bill belongs to the
   * pending sale's trading day, needs no open shift (the owner may finalise
   * days later, from anywhere), and must NOT take the stock off again: it came
   * off when the pending sale was captured.
   */
  fromPendingSale?: { id: number; businessDate: Date };
  /**
   * Price the bill and stop: nothing is written (the transaction is rolled
   * back) and the tenders are not checked. Used for an exact exchange quote,
   * so the figure a cashier is shown is the one checkout will charge.
   */
  dryRun?: boolean;
  /**
   * Bill without an open shift, on today's IST trading day. Only for the
   * legacy exchange endpoint, which never asked for a shift.
   */
  sessionOptional?: boolean;
}

/** The figures a dry run stops at. Thrown to roll the transaction back. */
export interface CheckoutQuote {
  subtotal: number;
  discount: number;
  saleTotal: number;
  exchangeCredit: number;
  amountDue: number;
  refundDue: number;
  lines: { variantId: number; quantity: number; unitPrice: number; total: number; offerId: number | null }[];
}

class DryRunStop extends Error {
  constructor(readonly quote: CheckoutQuote) {
    super('dry run');
  }
}

export class PosService {
  async openSession(userId: number, branchId: number, openingAmount: number, notes?: string) {
    // §bug9 — hard block: a new shift cannot open while a prior one is still open.
    // Name the unclosed shift's business date so the cashier knows exactly which
    // day to close first ("Aapne 13 July ki shift close nahi ki").
    const existing = await prisma.posSession.findFirst({
      where: { userId, status: 'open' },
    });

    if (existing) {
      const label = formatBusinessDate(businessDateOf(existing));
      throw new AppError(
        `You haven't closed the ${label} shift. Close it (enter the closing balance) before opening a new one.`,
        400
      );
    }

    // §11.0 — freeze the trading day at open. Today's India calendar date becomes
    // this shift's businessDate and stays fixed even if the shift runs past midnight.
    const businessDate = istBusinessDate(new Date());

    const session = await prisma.posSession.create({
      data: {
        branchId,
        userId,
        openingAmount,
        businessDate,
        notes,
      },
    });

    return session;
  }

  /**
   * §8.0 — suggested opening balance for the Day-Start screen: the closing
   * drawer balance of this user's most recently closed session (the float
   * typically carries forward). Falls back to 0 on the very first day.
   */
  async suggestedOpeningBalance(userId: number): Promise<number> {
    const last = await prisma.posSession.findFirst({
      where: { userId, status: 'closed' },
      orderBy: { closedAt: 'desc' },
    });
    // §8.1a-8 — the deliberate closing float carries forward; fall back to the
    // physical count for sessions closed before the float field existed.
    if (last?.closingFloat != null) return Number(last.closingFloat);
    return last?.closingAmount != null ? Number(last.closingAmount) : 0;
  }

  /**
   * §8.1 — compute the three independent "System Expected" figures for the open
   * session: Cash (drawer), UPI (gateway), Card (machine). Each mode reconciles
   * against its own source of truth (§8.2) — never combined.
   */
  async closeSession(userId: number) {
    const session = await prisma.posSession.findFirst({
      where: { userId, status: 'open' },
    });

    if (!session) {
      throw new AppError('No open session found', 404);
    }

    // Sales this session grouped by tender method (incl. split-tender portions).
    const payAgg = await prisma.payment.groupBy({
      by: ['method'],
      where: {
        status: 'completed',
        sale: { userId, createdAt: { gte: session.openedAt } },
      },
      _sum: { amount: true },
    });
    const salesByMethod: Record<string, number> = { cash: 0, upi: 0, card: 0 };
    for (const row of payAgg) {
      if (row.method in salesByMethod) salesByMethod[row.method] = Number(row._sum.amount || 0);
    }

    // §8.1 — refunds actually PAID OUT this session, keyed off the refund method
    // chosen (Return.refundBreakup), NOT the original sale's payment method. Per
    // §2.2b a cash sale can be refunded via UPI and vice versa, so each mode's
    // outflow must follow where the money really went.
    const returns = await prisma.return.findMany({
      where: { userId, createdAt: { gte: session.openedAt } },
      select: { refundBreakup: true },
    });
    const refundsByMethod: Record<string, number> = { cash: 0, upi: 0, card: 0 };
    for (const r of returns) {
      const breakup = (r.refundBreakup as { method: string; amount: number }[] | null) || [];
      for (const e of breakup) {
        if (e.method in refundsByMethod) refundsByMethod[e.method] += Number(e.amount) || 0;
      }
    }

    // Cash paid OUT of this till for expenses and salaries (§4 payables, D4).
    // Money handed over the counter for rent or a wage leaves the drawer just as
    // surely as a refund does, so the physical count must be reconciled against
    // it or every cash payout looks like a shortfall.
    //
    // Scoped to payments explicitly tagged with this session, plus untagged ones
    // made at this branch during the session window — so an overlapping session
    // at the same branch cannot subtract the same payment twice.
    const cashPayouts = await prisma.payablePayment.findMany({
      where: {
        method: 'cash',
        paidAt: { gte: session.openedAt },
        OR: [
          { sessionId: session.id },
          { sessionId: null, payable: { branchId: session.branchId } },
        ],
        payable: { status: { not: 'void' } },
      },
      select: { amount: true },
    });

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const cashExpenses = round2(
      cashPayouts.reduce((sum: number, p: any) => sum + Number(p.amount), 0)
    );
    // §8.1a-2 — cash: opening + cash sales − cash refunds (petty/drop/expenses are
    // entered or folded in at close, not in this live preview).
    const expectedAmount = round2(Number(session.openingAmount) + salesByMethod.cash - refundsByMethod.cash);
    // §8.1b — UPI: UPI sales − UPI refunds.
    const expectedUpi = round2(salesByMethod.upi - refundsByMethod.upi);
    // §8.1c — Card: card sales only. Card is never a refund method (§2.2b), so no
    // refund subtraction and no card-refund field exists anywhere.
    const expectedCard = round2(salesByMethod.card);

    return { session, expectedAmount, expectedUpi, expectedCard, cashExpenses };
  }

  async finalizeCloseSession(
    userId: number,
    data: {
      closingAmount: number;       // §8.1a-6 physical cash counted
      pettyCash?: number;
      pettyCashReason?: string;
      cashDrop?: number;
      closingFloat?: number;       // §8.1a-8 float left for tomorrow
      upiReceived?: number;        // §8.1b UPI settlement amount
      cardReceived?: number;       // §8.1c card settlement amount
      ownerPin?: string;
      cashVarianceReason?: string;
      upiVarianceReason?: string;
      cardVarianceReason?: string;
      // legacy aliases (older clients)
      managerPin?: string;
      varianceReason?: string;
      notes?: string;
    },
    branchId: number
  ) {
    const { session, expectedAmount, expectedUpi, expectedCard, cashExpenses } =
      await this.closeSession(userId);

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const pettyCash = round2(data.pettyCash || 0);
    const cashDrop = round2(data.cashDrop || 0);
    const physical = round2(data.closingAmount);
    const closingFloat = data.closingFloat != null ? round2(data.closingFloat) : null;
    const upiReceived = round2(data.upiReceived || 0);
    const cardReceived = round2(data.cardReceived || 0);

    // §8.1a — System Expected Cash folds in petty + drop + cash payouts; physical
    // is reconciled against that. Variance is signed: + short (missing), − over.
    // Each outflow stays a separate visible component — cash, UPI and card
    // reconcile INDEPENDENTLY and there is never a combined variance total.
    const expectedCashNet = round2(expectedAmount - pettyCash - cashDrop - cashExpenses);
    const cashVariance = round2(expectedCashNet - physical);
    const upiVariance = round2(expectedUpi - upiReceived);
    const cardVariance = round2(expectedCard - cardReceived);

    // §8.3 — single configurable threshold (default ₹50) applied uniformly and
    // INDEPENDENTLY to all three modes. |variance| ≥ threshold (inclusive) blocks
    // the close for THAT mode until Owner PIN + a reason for that mode.
    const threshold = Number(await getSetting<number>('varianceThreshold', 50));
    const ownerPin = data.ownerPin || data.managerPin;
    const cashReason = (data.cashVarianceReason || data.varianceReason || '').trim() || null;
    const upiReason = (data.upiVarianceReason || '').trim() || null;
    const cardReason = (data.cardVarianceReason || '').trim() || null;

    const modes = [
      { mode: 'cash', expected: expectedCashNet, actual: physical, variance: cashVariance, reason: cashReason },
      { mode: 'upi', expected: expectedUpi, actual: upiReceived, variance: upiVariance, reason: upiReason },
      { mode: 'card', expected: expectedCard, actual: cardReceived, variance: cardVariance, reason: cardReason },
    ];
    const breaches = modes.filter((m) => Math.abs(m.variance) >= threshold);

    if (breaches.length > 0) {
      const labels = breaches.map((b) => b.mode.toUpperCase()).join(', ');
      if (!ownerPin) {
        throw new AppError(
          `Variance ₹${threshold} or more in ${labels} — the Owner PIN and a reason for each affected mode are required to close`,
          400
        );
      }
      await verifyOwnerPin(ownerPin);
      const missing = breaches.filter((b) => !b.reason);
      if (missing.length > 0) {
        throw new AppError(
          `A reason is required for the ${missing.map((b) => b.mode.toUpperCase()).join(', ')} variance`,
          400
        );
      }
    }

    const pinAt = breaches.length > 0 ? new Date() : null;
    // §8.4 — the variance-log date is the shift's India trading day (8.0), stored
    // TZ-safe so a UTC server records it under the correct Indian date.
    const day = businessDateOf(session);

    const updated = await prisma.$transaction(async (tx) => {
      const s = await tx.posSession.update({
        where: { id: session.id },
        data: {
          closingAmount: physical,
          expectedAmount,
          pettyCash,
          pettyCashReason: data.pettyCashReason || null,
          cashDrop,
          variance: cashVariance,
          varianceReason: cashReason,
          closingFloat,
          expectedUpi,
          upiReceived,
          upiVariance,
          upiVarianceReason: upiReason,
          expectedCard,
          cardReceived,
          cardVariance,
          cardVarianceReason: cardReason,
          status: 'closed',
          closedAt: new Date(),
          notes: data.notes || session.notes,
        },
      });

      // §8.4 — one row per mode per day. The report reads from this, never recalcs.
      await tx.varianceLog.createMany({
        data: modes.map((m) => {
          const gated = Math.abs(m.variance) >= threshold;
          return {
            branchId,
            sessionId: session.id,
            date: day,
            mode: m.mode,
            expected: m.expected,
            actual: m.actual,
            variance: m.variance,
            pinApproved: gated,
            reason: gated ? m.reason : null,
            pinApprovedAt: gated ? pinAt : null,
          };
        }),
      });

      return s;
    });

    await recordAudit(prisma, {
      action: 'pos.session.closed',
      entityType: 'pos_session',
      entityId: session.id,
      userId,
      branchId,
      data: {
        threshold,
        // §8.2 — stored separately per mode; never a combined total.
        cash: { expected: expectedCashNet, physical, variance: cashVariance },
        upi: { expected: expectedUpi, received: upiReceived, variance: upiVariance },
        card: { expected: expectedCard, received: cardReceived, variance: cardVariance },
        pinGated: breaches.map((b) => b.mode),
      },
    });

    return {
      ...updated,
      cashVariance,
      upiVariance,
      cardVariance,
      difference: round2(physical - expectedCashNet),
    };
  }

  async getCurrentSession(userId: number) {
    const session = await prisma.posSession.findFirst({
      where: { userId, status: 'open' },
      include: { branch: true },
    });

    return session || null;
  }

  async checkout(
    data: CheckoutInput,
    userId: number,
    branchId: number,
    internal: CheckoutInternal = {}
  ) {
    const saleInclude = {
      items: { include: { variant: { include: { product: true } } } },
      payments: true,
      customer: true,
    } as const;

    // Idempotency fast-path: this bill was already recorded (e.g. an offline
    // sale re-synced, or a double-tapped checkout) — return it, don't re-create.
    if (data.clientRef) {
      const existing = await prisma.sale.findUnique({
        where: { clientRef: data.clientRef },
        include: saleInclude,
      });
      if (existing) return { sale: existing, change: 0, refund: 0, idempotent: true };
    }

    try {
      const result = await this._checkoutTxn(data, userId, branchId, internal);
      return { ...result, idempotent: false };
    } catch (e) {
      if (e instanceof DryRunStop) throw e;
      // Lost a race on the unique clientRef — the winning request created it.
      if (
        data.clientRef &&
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        const existing = await prisma.sale.findUnique({
          where: { clientRef: data.clientRef },
          include: saleInclude,
        });
        if (existing) return { sale: existing, change: 0, refund: 0, idempotent: true };
      }
      throw e;
    }
  }

  /**
   * §ghost-inventory — never dead-end a counter sale for want of recorded stock.
   * If the on-hand count at `branchId` can't cover `quantity`, top it up first
   * with an `adjustment` stock-in for exactly the shortfall, so the subsequent
   * sale deduction lands at zero instead of going negative — and the correction
   * is auditable (a movement linked to the sale). In-stock lines are a no-op.
   */
  /**
   * §shop-guard — the online counterpart to `topUpShortfall`, and its exact
   * opposite: where the counter invents the stock it needs, the web refuses to.
   *
   * Throws if recorded stock cannot cover the line. Callers on the shop path
   * treat this as an expected outcome with a defined recovery (refund the
   * shopper, mark the order failed, write no Sale) rather than an error.
   *
   * Deliberately checks RAW on-hand stock: the order's own reservation does not
   * make a garment exist, and by this point a cashier may have sold it.
   */
  private async assertOnlineStock(
    tx: Prisma.TransactionClient,
    variantId: number,
    branchId: number,
    quantity: number
  ): Promise<void> {
    const inv = await tx.inventory.findUnique({
      where: { variantId_branchId: { variantId, branchId } },
    });
    const onHand = inv?.quantity ?? 0;
    if (onHand < quantity) {
      const variant = await tx.productVariant.findUnique({
        where: { id: variantId },
        include: { product: { select: { name: true } } },
      });
      const label = variant
        ? `${variant.product.name} (size ${variant.size})`
        : `variant ${variantId}`;
      throw new AppError(
        `${label} sold out while the payment was being confirmed.`,
        409
      );
    }
  }

  private async topUpShortfall(
    tx: Prisma.TransactionClient,
    variantId: number,
    branchId: number,
    quantity: number,
    saleId: number,
    userId: number
  ): Promise<void> {
    const inv = await tx.inventory.findUnique({
      where: { variantId_branchId: { variantId, branchId } },
    });
    const shortfall = quantity - (inv?.quantity ?? 0);
    if (shortfall <= 0) return;

    await tx.inventory.upsert({
      where: { variantId_branchId: { variantId, branchId } },
      update: { quantity: { increment: shortfall } },
      create: { variantId, branchId, quantity, minStockLevel: 0 },
    });
    await tx.inventoryMovement.create({
      data: {
        variantId,
        branchId,
        type: MovementType.adjustment,
        quantity: shortfall,
        referenceId: saleId,
        referenceType: 'sale',
        notes: 'Auto stock-in — sold while out of stock',
        createdBy: userId,
      },
    });
  }

  private async _checkoutTxn(
    data: CheckoutInput,
    userId: number,
    branchId: number,
    internal: CheckoutInternal
  ) {
    // §shop — an ONLINE sale has no cashier, no till and no shift. Every
    // session-shaped rule below is therefore skipped for it, and the trading day
    // comes from the wall clock (in IST) instead of an open shift.
    const isOnlineSale = data.channel === 'online';
    const fromPending = internal.fromPendingSale ?? null;

    // §0/§exchange-prefill: everything the exchange needs from the ORIGINAL
    // bill is resolved here, before the transaction opens: verifying an override
    // grant is pure crypto and reading the original customer is a single row,
    // and neither should run while a checkout transaction holds its locks.
    let overrideApproval: ExchangeOverrideGrant | null = null;
    if (data.exchange && !data.offline) {
      if (data.exchange.overrideGrant) {
        overrideApproval = verifyExchangeOverrideGrant(
          data.exchange.overrideGrant,
          data.exchange.originalSaleId
        );
      }

      // The replacement bill belongs to whoever the original bill belonged to,
      // so the cashier never has to find or retype a customer the shop already
      // knows. A walk-in bill carries no customer and stays a walk-in, which is
      // the ordinary case, not an error. An explicitly chosen customer always
      // wins over the carried-over one.
      if (data.customerId == null) {
        const orig = await prisma.sale.findUnique({
          where: { id: data.exchange.originalSaleId },
          select: { customerId: true },
        });
        const carried = carriedCustomerId(data.customerId, orig?.customerId);
        if (carried != null) data = { ...data, customerId: carried };
      }
    }

    return prisma.$transaction(async (tx) => {
      // 1. Verify user has an open session (counter sales only)
      const session = isOnlineSale || fromPending
        ? null
        : await tx.posSession.findFirst({
            where: { userId, status: 'open' },
          });

      if (!isOnlineSale && !fromPending && !session && !internal.sessionOptional && !internal.dryRun) {
        throw new AppError('No open POS session. Open a session before checkout.', 400);
      }

      // §bug9 — hard cutoff: if this shift belongs to an earlier trading day and
      // it's now past the 4 am cutoff, block further billing until it's closed.
      // (Before the cutoff, post-midnight peak-season billing continues normally.)
      if (session) {
        const shiftDate = businessDateOf(session);
        const now = new Date();
        const todayDate = istBusinessDate(now);
        if (shiftDate.getTime() < todayDate.getTime() && istHour(now) >= SHIFT_CUTOFF_HOUR) {
          const label = formatBusinessDate(shiftDate);
          throw new AppError(
            `The ${label} shift is still open past ${SHIFT_CUTOFF_HOUR}:00 am. Close it (enter the closing balance) before billing again.`,
            400
          );
        }
      }

      // 2. Resolve all barcodes to variants with product info
      const barcodes = data.items.map((i) => i.barcode);
      const variants = await tx.productVariant.findMany({
        where: { barcode: { in: barcodes }, isActive: true },
        include: {
          product: true,
        },
      });

      const variantByBarcode = new Map(variants.map((v) => [v.barcode, v]));

      // Validate all barcodes exist
      for (const item of data.items) {
        if (!variantByBarcode.has(item.barcode)) {
          throw new AppError(`Barcode not found: ${item.barcode}`, 400);
        }
      }

      // 3. Check stock availability for all items
      const saleItemsData: Array<{
        variantId: number;
        quantity: number;
        unitPrice: number;
        mrp: number;
        unitCost: number | null;
        taxRate: number;
        agentId: number | null;
        attribution: 'salesfloor' | 'counter' | null;
        nonReturnable: boolean;
        discretionaryPct: number;
        isClearance: boolean;
      }> = [];

      // §2.3 — any line carrying an Owner Discretion Discount requires the Owner
      // PIN (online only; an offline bill replays the already-authorised pct).
      const hasDiscretionary = data.items.some((i) => (i.discretionaryPct ?? 0) > 0);
      if (!data.offline && hasDiscretionary) {
        await verifyOwnerPin(data.ownerPin);
      }

      for (const item of data.items) {
        const variant = variantByBarcode.get(item.barcode)!;

        // §ghost-inventory — stock is NOT a gate here any more. An out-of-stock
        // article can still be sold at the counter (convenience over blocking);
        // the deduction step (8) tops up any shortfall so the count stays
        // non-negative and auditable. Offline bills keep their prior behaviour
        // (deducted as-is, may go negative, reconciled later).

        // Dashboard §3.1/§12.3 — the landed cost at the moment of sale, so a
        // later cost edit never rewrites this bill's margin.
        const unitCost = landedUnitCost(variant);
        const taxRate =
          Number(variant.product.cgstRate) + Number(variant.product.sgstRate);
        // §2.4 — a clearance-flagged variant sells at its fixed clearancePrice
        // (final, tax-inclusive per §5) with ALL counter discounts locked and
        // the line auto-marked non-returnable. Otherwise use the normal price.
        const isClearance = variant.clearanceFlag && variant.clearancePrice != null;
        // §5/§13.3 — the customer is charged the MRP (final tax-inclusive) on a
        // normal line, or the fixed clearancePrice on a clearance line. The Sale
        // Price is display-only (barcode). Both branches return the final
        // tax-inclusive amount, so no further uplift is applied.
        const unitPrice = isClearance
          ? Number(variant.clearancePrice)
          : this.nonClearanceChargePrice(variant);
        // Snapshot the tag/MRP at the moment of sale so the bill/receipt shows the
        // historical MRP even if the variant's MRP is edited or it later leaves
        // clearance. For a clearance line this is the "was <MRP>" against the fixed
        // clearance price captured in `unitPrice`. See `tag-mrp.ts` for why there
        // is no basePrice fallback.
        const mrp = snapshotMrp(variant, unitPrice);

        saleItemsData.push({
          variantId: variant.id,
          quantity: item.quantity,
          unitPrice,
          mrp,
          unitCost,
          taxRate,
          agentId: item.agentId ?? userId, // default to cashier if no agent specified
          attribution: item.attribution ?? (item.agentId != null && item.agentId !== userId ? 'counter' : null),
          // §2.4 — clearance lines are always non-returnable, regardless of input.
          nonReturnable: isClearance ? true : item.nonReturnable === true,
          // §2.3 — the 15% ceiling was removed; clamp only to a sane 0–100%
          // (you cannot discount more than the line is worth). Clearance
          // locks it to 0, and the Owner PIN still gates any non-zero OD.
          discretionaryPct: isClearance ? 0 : Math.min(100, Math.max(0, item.discretionaryPct ?? 0)),
          isClearance,
        });
      }

      // 4. Calculate totals
      const discountAmount = data.discountAmount || 0;
      let loyaltyDiscount = 0;

      // §9 — loyalty redemption works offline too. Single store, one customer
      // at a time (spec §10: "no conflict possible"), so the last-synced
      // balance is authoritative. Offline bills replay through here on
      // reconnect with offline=true; the balance/min-retained checks run
      // against the DB at sync time, and any shortfall surfaces as a sync
      // conflict rather than silently dropping the redemption.
      if (data.loyaltyPointsRedeem && data.loyaltyPointsRedeem > 0) {
        if (!data.customerId) {
          throw new AppError('Customer is required to redeem loyalty points', 400);
        }

        const customer = await tx.customer.findUnique({
          where: { id: data.customerId },
        });

        if (!customer) {
          throw new AppError('Customer not found', 404);
        }

        if (customer.loyaltyPoints < data.loyaltyPointsRedeem) {
          throw new AppError(
            `Insufficient loyalty points. Available: ${customer.loyaltyPoints}, Requested: ${data.loyaltyPointsRedeem}`,
            400
          );
        }

        // Get loyalty config for redemption value + minimum retained balance.
        // The customer must ALWAYS keep `minRedeem` points — only the excess is
        // redeemable (not "redeem all once you cross the threshold").
        const loyaltyConfig = await tx.loyaltyConfig.findFirst();
        const minRedeem = loyaltyConfig?.minRedeemPoints ?? 100;
        const redeemable = Math.max(0, customer.loyaltyPoints - minRedeem);
        if (data.loyaltyPointsRedeem > redeemable) {
          throw new AppError(
            redeemable === 0
              ? `No redeemable points — a minimum balance of ${minRedeem} must be kept (customer has ${customer.loyaltyPoints}).`
              : `Can redeem at most ${redeemable} points — a minimum balance of ${minRedeem} must be kept.`,
            400
          );
        }
        const redemptionValue = loyaltyConfig ? Number(loyaltyConfig.redemptionValue) : 1;
        loyaltyDiscount = data.loyaltyPointsRedeem * redemptionValue;
      }

      // 3b. Resolve offers server-side (never trust the client). Offline bills
      // are priced at MRP − manual discount only, so the total the customer was
      // charged offline matches exactly what's recorded on sync (no offer drift).
      // §2.4 — clearance lines are kept OUT of the engine, not filtered out of
      // its answer. Their price is locked, so they may not take an offer; and
      // since a bundle is now priced over the pool of lines it covers, a
      // clearance line left in the input would swell that pool and change what
      // the OTHER lines are charged. The quote (`evaluateCart`) has always
      // excluded them, so this is also what keeps the quote and the bill saying
      // the same number.
      const cartLines: CartLine[] = saleItemsData
        .filter((i) => !i.isClearance)
        .map((i) => ({
          variantId: i.variantId,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
        }));
      // §shop — an online sale sees ONLY online-eligible offers, so the price
      // the website quoted is the price the ledger records.
      const evaluated = data.offline
        ? []
        : await evaluateCartEngine(cartLines, { onlineOnly: isOnlineSale });
      const offerByVariantId = new Map<
        number,
        { offerId: number; discount: number; effectiveUnitPrice: number }
      >();
      // §2.4 — clearance variants never take an offer (price is locked).
      const clearanceVariantIds = new Set(
        saleItemsData.filter((i) => i.isClearance).map((i) => i.variantId)
      );
      for (const e of evaluated) {
        if (e.offer && e.result?.qualified && !clearanceVariantIds.has(e.line.variantId)) {
          offerByVariantId.set(e.line.variantId, {
            offerId: e.offer.id,
            discount: e.result.discountAmount,
            effectiveUnitPrice: e.result.effectiveUnitPrice,
          });
        }
      }

      // ─── Tax-inclusive pricing (Indian clothing retail MRP convention) ───
      //
      // Product prices on hang-tags and in the database are the MRP — the
      // tax is ALREADY baked into the price the customer sees. When we
      // compute line totals we must NOT add tax on top; we must EXTRACT the
      // tax component from within the inclusive amount.
      //
      //   net  = inclusive / (1 + rate/100)
      //   tax  = inclusive - net  =  inclusive × rate / (100 + rate)
      //
      // Example: ₹1180 shelf price at 18% GST → ₹1000 net + ₹180 tax,
      //          and the customer still pays ₹1180 (not ₹1180 + 180).
      //
      // Sale.subtotal is kept as the "gross sum of shelf prices" (pre-
      // discount, tax-inclusive) to preserve reporting semantics —
      // dashboards and the sale detail page show it as the list-price
      // total that the customer saw. Sale.taxAmount stores the extracted
      // GST component for GSTR-1 filings. Sale.total = what the customer
      // actually paid = subtotal − discounts (no tax added on top).
      // Pass 1: gather per-line gross + offer discount. We can't compute tax
      // yet because manual/loyalty discounts still need to be apportioned.
      interface LineAccumulator {
        variantId: number;
        quantity: number;
        unitPrice: number;
        mrp: number;
        unitCost: number | null;
        taxRate: number;
        lineGross: number;
        offerDiscount: number;
        discretionaryDiscount: number;
        discretionaryPct: number;
        offerId: number | null;
        effectiveUnitPrice: number | null;
        agentId: number | null;
        attribution: 'salesfloor' | 'counter' | null;
        nonReturnable: boolean;
        isClearance: boolean;
      }
      const lines: LineAccumulator[] = [];
      let subtotal = 0;
      let totalOfferDiscount = 0;
      let totalDiscretionaryDiscount = 0;

      for (const item of saleItemsData) {
        const lineGross = item.unitPrice * item.quantity;
        const offerInfo = offerByVariantId.get(item.variantId);
        const offerDiscount = offerInfo?.discount ?? 0;
        // §2.3 — discretionary discount is a % of the line's gross (own top-up,
        // separate from item/special/offer discounts per the owner decision).
        const discretionaryDiscount =
          Math.round(lineGross * (item.discretionaryPct / 100) * 100) / 100;
        lines.push({
          variantId: item.variantId,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          mrp: item.mrp,
          unitCost: item.unitCost,
          taxRate: item.taxRate,
          lineGross,
          offerDiscount,
          discretionaryDiscount,
          discretionaryPct: item.discretionaryPct,
          offerId: offerInfo?.offerId ?? null,
          effectiveUnitPrice: offerInfo?.effectiveUnitPrice ?? null,
          agentId: item.agentId,
          attribution: item.attribution,
          nonReturnable: item.nonReturnable,
          isClearance: item.isClearance,
        });
        subtotal += lineGross;
        totalOfferDiscount += offerDiscount;
        totalDiscretionaryDiscount += discretionaryDiscount;
      }

      subtotal = Math.round(subtotal * 100) / 100;
      totalOfferDiscount = Math.round(totalOfferDiscount * 100) / 100;
      totalDiscretionaryDiscount = Math.round(totalDiscretionaryDiscount * 100) / 100;

      // Apportion manual + loyalty discounts proportionally across lines,
      // weighted by each line's post-offer taxable value. This way the
      // extracted GST reflects what the customer ACTUALLY paid per line
      // after all discount stacking — critical for GSTR-1 accuracy when
      // tax is inclusive. If the non-offer discount exceeds the post-offer
      // taxable base, we clamp per-line adjustments to zero.
      const nonOfferDiscount = discountAmount + loyaltyDiscount;
      // Apportion over what's left after BOTH offer and discretionary discounts.
      // §2.4a/§2.4b — clearance lines are EXCLUDED from the base: their price is
      // fixed, so bill-level manual/loyalty discounts attach only to non-clearance
      // lines (and clearance lines get zero apportioned share in Pass 2).
      const postOfferTaxableTotal = lines.reduce(
        (s, l) => (l.isClearance ? s : s + (l.lineGross - l.offerDiscount - l.discretionaryDiscount)),
        0
      );
      const apportionRatio =
        postOfferTaxableTotal > 0
          ? Math.min(1, nonOfferDiscount / postOfferTaxableTotal)
          : 0;

      // Pass 2: compute per-line taxable + tax with the apportioned discount.
      let totalTax = 0;
      const itemsForCreation: Array<{
        variantId: number;
        quantity: number;
        unitPrice: number;
        mrp: number;
        unitCost: number | null;
        discount: number;
        taxAmount: number;
        total: number;
        offerId?: number | null;
        effectiveUnitPrice?: number | null;
        agentId?: number | null;
        attribution?: string | null;
        nonReturnable?: boolean;
        ownerDiscretionDiscount?: number;
        isClearance?: boolean;
      }> = [];

      for (const line of lines) {
        const postOffer = line.lineGross - line.offerDiscount - line.discretionaryDiscount;
        // §2.4a — clearance lines take no share of bill-level manual/loyalty.
        const apportioned = line.isClearance
          ? 0
          : Math.round(postOffer * apportionRatio * 100) / 100;
        const lineTaxable = postOffer - apportioned;
        // §gst — dynamic rate on the per-unit charged (post-discount, inclusive)
        // price: ≤ ₹2,500 → 5%, else 18%. Extract the GST from within the amount.
        const gstRate = gstRateForPrice(line.quantity > 0 ? lineTaxable / line.quantity : lineTaxable);
        const lineTax = lineTaxable * (gstRate / (100 + gstRate));
        // Customer pays the inclusive taxable — no tax added on top.
        const lineTotal = lineTaxable;
        // `discount` is the total per-line reduction; the discretionary slice is
        // ALSO stored separately (ownerDiscretionDiscount) for the breakup/report.
        const lineDiscountTotal = line.offerDiscount + line.discretionaryDiscount + apportioned;

        totalTax += lineTax;

        itemsForCreation.push({
          variantId: line.variantId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          mrp: line.mrp,
          unitCost: line.unitCost,
          discount: Math.round(lineDiscountTotal * 100) / 100,
          taxAmount: Math.round(lineTax * 100) / 100,
          total: Math.round(lineTotal * 100) / 100,
          offerId: line.offerId,
          effectiveUnitPrice: line.effectiveUnitPrice,
          agentId: line.agentId,
          attribution: line.attribution,
          nonReturnable: line.nonReturnable,
          ownerDiscretionDiscount: line.discretionaryDiscount,
          isClearance: line.isClearance,
        });
      }

      totalTax = Math.round(totalTax * 100) / 100;
      // Sale.subtotal stays as the "gross shelf total" for reporting so the
      // receipt can show "MRP total / less discount / you pay".
      // Sale.total is what the customer actually pays — tax is already inside
      // subtotal, so we just subtract all discounts.
      const totalDiscount =
        discountAmount + loyaltyDiscount + totalOfferDiscount + totalDiscretionaryDiscount;
      const saleTotal = Math.round((subtotal - totalDiscount) * 100) / 100;

      // §bug7 — surface the EXACT reason a discount validation fails instead of a
      // generic "Discount exceeds sale total": if the combined discounts blow
      // past the bill, spell out every component and by how much it overshot.
      //
      // A NEGATIVE special discount is legitimate — it is a surcharge that
      // raises the payable (delivery/alteration charge, or a deliberate round
      // up). It can never push the payable below ₹0, so the only guard needed
      // is the saleTotal check below.
      const specialDiscount = Math.round((data.specialDiscount || 0) * 100) / 100;
      const manualDiscount = Math.round((discountAmount - specialDiscount) * 100) / 100;
      if (saleTotal < 0) {
        const parts = [
          `manual ₹${manualDiscount.toFixed(2)}`,
          `special ₹${specialDiscount.toFixed(2)}`,
          `loyalty ₹${loyaltyDiscount.toFixed(2)}`,
          `offers ₹${totalOfferDiscount.toFixed(2)}`,
          `owner discretion ₹${totalDiscretionaryDiscount.toFixed(2)}`,
        ].filter((p) => !p.endsWith('₹0.00'));
        throw new AppError(
          `Total discount ₹${totalDiscount.toFixed(2)} (${parts.join(' + ')}) exceeds the bill of ₹${subtotal.toFixed(2)} by ₹${Math.abs(saleTotal).toFixed(2)}. Reduce a discount so the payable stays at or above ₹0.`,
          400
        );
      }

      // 4b. Exchange — return goods from a prior sale and credit the value
      // against THIS purchase. The returned items are restocked and a Return
      // record is created here, inside the same transaction as the new sale,
      // so the swap is atomic. The new sale keeps its full value (correct GST);
      // the customer only pays (saleTotal − exchangeCredit).
      let exchangeCredit = 0;
      let exchangeReturnId: number | null = null;
      let exchangeOriginalNumber: string | null = null;
      // §2.4/bug2 — how much of the exchange credit came from clearance lines,
      // which may be swapped freely but only turn into cash back on a Manager's
      // or Owner's authorisation.
      let nonRefundableCredit = 0;
      // §0: the earlier exchange this bill already had, when there is one.
      let priorExchange: ReturnType<typeof findPriorExchange> = null;

      if (data.exchange && !data.offline) {
        const orig = await tx.sale.findUnique({
          where: { id: data.exchange.originalSaleId },
          include: { items: { include: { variant: { include: { product: true } } } } },
        });
        if (!orig) throw new AppError('Original sale for the exchange was not found', 404);
        if (orig.status === 'void') throw new AppError('Cannot exchange against a voided sale', 400);
        // The Settings return window covers exchanges as well as refunds.
        const window = returnWindowFor(orig.createdAt, await returnWindowDays());
        if (!window.open) {
          throw new AppError(returnWindowClosedMessage('exchange', orig.saleNumber, window), 400);
        }
        exchangeOriginalNumber = orig.saleNumber;

        // §0 one exchange per bill. A bill that was merely REFUNDED against
        // still has its exchange: `Return.type` is what tells the two apart.
        // The check is re-run here inside the transaction, so two tills cannot
        // both slip a second exchange past it at the same moment.
        priorExchange = findPriorExchange(
          await tx.return.findMany({
            where: { originalSaleId: orig.id, type: 'exchange' },
            select: { id: true, returnNumber: true, type: true, createdAt: true },
          })
        );
        if (priorExchange && !overrideApproval) {
          throw new AppError(oneExchangePerBillMessage(orig.saleNumber, priorExchange), 409);
        }

        const origItems = new Map(orig.items.map((i) => [i.id, i]));
        let returnSubtotal = 0;
        let returnTax = 0;
        const restock: Array<{
          saleItemId: number;
          variantId: number;
          quantity: number;
          unitPrice: number;
          condition: 'resellable' | 'damaged';
        }> = [];

        for (const ri of data.exchange.returnItems) {
          const si = origItems.get(ri.saleItemId);
          if (!si) {
            throw new AppError(`Return item ${ri.saleItemId} is not part of sale ${orig.saleNumber}`, 400);
          }
          // §2.4/bug2 — a CLEARANCE line is not refundable but IS exchangeable:
          // the customer may swap a size/colour, they just never get cash back.
          // Everything else marked non-returnable (a non-returnable product, or
          // a line the cashier flagged at checkout) still blocks both paths.
          //
          // The old blanket block existed because an exchange can net a cash
          // refund and so bypass the no-refund rule. That escape is closed below
          // instead, by requiring the replacement to be worth at least the
          // credit — the equal-or-greater-value policy — rather than by
          // refusing the exchange outright.
          const clearanceLine = Boolean((si as any).isClearance);
          if (
            !canExchangeLine({
              isClearance: clearanceLine,
              lineNonReturnable: Boolean((si as any).nonReturnable),
              productNonReturnable: Boolean(si.variant?.product?.nonReturnable),
            })
          ) {
            const nm = si.variant?.product?.name ?? `item ${si.id}`;
            throw new AppError(`${nm} is marked non-returnable and cannot be exchanged`, 400);
          }
          if (clearanceLine) {
            nonRefundableCredit += (Number(si.total) / si.quantity) * ri.quantity;
          }
          const available = si.quantity - si.returnedQuantity;
          if (ri.quantity > available) {
            throw new AppError(
              `Cannot return ${ri.quantity} of that line — only ${available} left to return.`,
              400
            );
          }
          // Credit the price the customer ACTUALLY paid per unit. SaleItem.total
          // nets out every discount — the offer AND the apportioned bill-level
          // manual discount AND loyalty — so (total / quantity) is the true paid
          // amount. (effectiveUnitPrice only reflected offers, so a manually
          // discounted item was over-credited at near-MRP — the 4k-vs-3.6k bug.)
          const unit = Number(si.total) / si.quantity;
          returnSubtotal += unit * ri.quantity;
          returnTax += (Number(si.taxAmount) / si.quantity) * ri.quantity;
          restock.push({
            saleItemId: si.id,
            variantId: si.variantId,
            quantity: ri.quantity,
            unitPrice: unit,
            condition: ri.condition,
          });
        }

        exchangeCredit = Math.round(returnSubtotal * 100) / 100;

        const returnNumber = generateNumber('RT');
        const returnRecord = await tx.return.create({
          data: {
            originalSaleId: orig.id,
            branchId,
            userId,
            returnNumber,
            type: 'exchange',
            ...resolveReturnReason(data.exchange, { required: false, fallbackText: 'Exchange at POS' }),
            // The exchange happens inside this checkout, so it lands on the
            // same trading day as the replacement bill.
            businessDate: session ? businessDateOf(session) : istBusinessDate(new Date()),
            subtotal: exchangeCredit,
            taxAmount: Math.round(returnTax * 100) / 100,
            total: exchangeCredit,
            status: 'completed',
            // §0: the manager or owner who let this second exchange through.
            approvedBy: overrideApproval?.approvedBy ?? null,
            items: {
              create: restock.map((r) => ({
                saleItemId: r.saleItemId,
                variantId: r.variantId,
                quantity: r.quantity,
                unitPrice: r.unitPrice,
                condition: r.condition,
              })),
            },
          },
        });
        exchangeReturnId = returnRecord.id;

        // §0: record the override where it is SPENT, not where it was given,
        // so the log never claims an approval that was never used. Who, when
        // (the row's own createdAt) and which bill (entityId) all land here.
        if (priorExchange && overrideApproval) {
          await recordAudit(tx, {
            action: 'exchange.limit_overridden',
            entityType: 'sale',
            entityId: orig.id,
            userId: overrideApproval.approvedBy,
            branchId,
            reason: data.exchange.reason,
            data: {
              saleNumber: orig.saleNumber,
              approvedBy: overrideApproval.approvedBy,
              approverName: overrideApproval.approverName,
              approverRole: overrideApproval.approverRole,
              requestedByUserId: userId,
              priorExchange,
              returnId: returnRecord.id,
              returnNumber,
            },
          });
        }

        for (const r of restock) {
          await tx.saleItem.update({
            where: { id: r.saleItemId },
            data: { returnedQuantity: { increment: r.quantity } },
          });
          if (r.condition === 'resellable') {
            await tx.inventory.upsert({
              where: { variantId_branchId: { variantId: r.variantId, branchId } },
              update: { quantity: { increment: r.quantity } },
              create: { variantId: r.variantId, branchId, quantity: r.quantity },
            });
            await tx.inventoryMovement.create({
              data: {
                variantId: r.variantId,
                branchId,
                type: MovementType.return,
                quantity: r.quantity,
                referenceId: returnRecord.id,
                referenceType: 'return',
                createdBy: userId,
              },
            });
          }
        }

        // Roll the original sale's status forward.
        const updated = await tx.saleItem.findMany({ where: { saleId: orig.id } });
        const allReturned = updated.every((i) => i.returnedQuantity >= i.quantity);
        const someReturned = updated.some((i) => i.returnedQuantity > 0);
        await tx.sale.update({
          where: { id: orig.id },
          data: {
            status: allReturned ? 'returned' : someReturned ? 'partially_returned' : orig.status,
          },
        });

        // Returned goods reduce the original sale's value — re-settle commission.
        await reconcileCommissionsForSale(tx, orig.id, userId, branchId);
      }

      // net = new purchase − return credit. Positive ⇒ customer pays the
      // difference; negative ⇒ the shop refunds the customer the difference.
      const netPayable = Math.round((saleTotal - exchangeCredit) * 100) / 100;
      const amountDue = Math.max(0, netPayable);
      const refundDue = Math.max(0, Math.round(-netPayable * 100) / 100);

      // §2.4/bug2 — a clearance-backed exchange that pays money out is a
      // clearance refund wearing a swap's clothes, so it answers to the same
      // rule: the cashier settles it as equal-or-greater value, or a Manager or
      // Owner authorises the payout with the Owner PIN. Only the clearance
      // share is protected: a bill mixing clearance and normal goods can still
      // refund down to the normal goods' value with no PIN at all.
      if (clearanceCashOutBlocked(nonRefundableCredit, refundDue)) {
        const spendShortfall = Math.round(refundDue * 100) / 100;
        if (!data.ownerPin) {
          throw new AppError(
            `Clearance items are not refundable. This exchange would pay out ₹${spendShortfall.toFixed(2)}. ` +
              `Add ₹${spendShortfall.toFixed(2)} more to the new items so the exchange is equal or greater in value, ` +
              `or enter the Owner PIN for a Manager or Owner to authorise the payout.`,
            403
          );
        }
        await verifyOwnerPin(data.ownerPin);
        // Recorded where the PIN is SPENT. `userId` is the cashier at the
        // terminal, not the approver: the Owner PIN is one shared secret
        // (§6.4), so it proves somebody senior agreed and never who.
        await recordAudit(tx, {
          action: 'refund.clearance_authorised',
          entityType: 'return',
          entityId: exchangeReturnId ?? 0,
          userId,
          branchId,
          reason: data.exchange?.reason,
          data: {
            via: 'exchange-cash-out',
            originalSaleNumber: exchangeOriginalNumber,
            clearanceCredit: Math.round(nonRefundableCredit * 100) / 100,
            paidOut: spendShortfall,
            authorisedBy: 'owner-pin',
            processedByUserId: userId,
          },
        });
      }

      // 5. Validate tenders cover what the customer owes. Gift vouchers are a
      // tender too: they cover part of amountDue, so the cash/card/UPI only
      // needs to cover the rest. A voucher can't exceed the bill (no cash back),
      // and the actual balance debit happens after the sale is created.
      const voucherRequests = data.offline ? [] : (data.vouchers ?? []).filter((v) => v.amount > 0);
      const voucherTotal = Math.round(voucherRequests.reduce((s, v) => s + v.amount, 0) * 100) / 100;
      if (voucherTotal > amountDue + 0.0001) {
        throw new AppError(
          `Voucher amount ${voucherTotal} exceeds the payable ${amountDue}. Gift vouchers don't return cash.`,
          400
        );
      }
      const cashDue = Math.max(0, Math.round((amountDue - voucherTotal) * 100) / 100);
      const totalPayments = data.payments.reduce((sum, p) => sum + p.amount, 0);

      if (internal.dryRun) {
        throw new DryRunStop({
          subtotal,
          discount: Math.round(totalDiscount * 100) / 100,
          saleTotal,
          exchangeCredit,
          amountDue,
          refundDue,
          lines: itemsForCreation.map((l) => ({
            variantId: l.variantId,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            total: l.total,
            offerId: l.offerId ?? null,
          })),
        });
      }

      if (totalPayments < cashDue) {
        throw new AppError(
          `Payment shortfall. Payable: ${cashDue}, Paid: ${totalPayments}`,
          400
        );
      }

      // 6. Validate customer exists if provided
      if (data.customerId) {
        const customer = await tx.customer.findUnique({
          where: { id: data.customerId },
        });
        if (!customer) {
          throw new AppError('Customer not found', 404);
        }
      }

      // 7. Create the sale
      const channel: SaleChannel = data.channel === 'online' ? 'online' : 'walkin';
      const saleNumber = await nextBillNumber(tx, channel);

      const sale = await tx.sale.create({
        data: {
          branchId,
          userId,
          customerId: data.customerId || null,
          saleNumber,
          channel,
          clientRef: data.clientRef || null,
          // §11.0 — roll this sale up into the open shift's trading day, not the
          // wall-clock date. createdAt still records the real time (printed on the bill).
          // An online sale belongs to no shift, so it takes the IST calendar day.
          businessDate: fromPending
            ? fromPending.businessDate
            : session
            ? businessDateOf(session)
            : istBusinessDate(new Date()),
          subtotal,
          taxAmount: totalTax,
          discountAmount: totalDiscount,
          // §12 breakup — split the consolidated discount for the Sales detail view.
          // `data.discountAmount` already includes the special discount; subtract it
          // out to recover the manual (+ round-off) portion.
          specialDiscountAmount: data.specialDiscount || 0,
          manualDiscountAmount: Math.max(0, (data.discountAmount || 0) - (data.specialDiscount || 0)),
          loyaltyDiscountAmount: loyaltyDiscount,
          total: saleTotal,
          loyaltyPointsRedeemed: data.loyaltyPointsRedeem || 0,
          exchangeCreditAmount: exchangeCredit,
          exchangeReturnId,
          notes: exchangeOriginalNumber
            ? `${data.notes ? data.notes + ' | ' : ''}Exchange credit ₹${exchangeCredit.toFixed(2)} vs ${exchangeOriginalNumber}`
            : data.notes,
          items: {
            create: itemsForCreation,
          },
          payments: {
            create: data.payments.map((p) => ({
              method: p.method as PaymentMethod,
              amount: p.amount,
              referenceNumber: p.referenceNumber,
              identifier: p.identifier,
            })),
          },
        },
        include: {
          items: {
            include: {
              variant: {
                include: { product: true },
              },
            },
          },
          payments: true,
          customer: true,
        },
      });

      // §2.3 — log every Owner Discretion Discount for the monthly review
      // report: bill, customer, terminal user, % granted, and ₹ amount.
      if (hasDiscretionary) {
        for (const line of lines) {
          if (line.discretionaryDiscount > 0) {
            await recordAudit(tx, {
              action: 'sale.discretionaryDiscount',
              entityType: 'sale',
              entityId: sale.id,
              userId,
              branchId,
              data: {
                saleNumber: sale.saleNumber,
                customerId: data.customerId ?? null,
                variantId: line.variantId,
                pct: line.discretionaryPct,
                amount: line.discretionaryDiscount,
              },
            });
          }
        }
      }

      // 7b. Redeem gift vouchers as a tender: debit balances, log redemptions,
      // and record matching 'voucher' Payment rows so sale.payments sum to the
      // bill total (keeps reporting and the proportional-refund split consistent).
      if (voucherRequests.length > 0) {
        const { applied } = await redeemVouchers(tx, voucherRequests, sale.id, userId, branchId, sale.customerId);
        for (const v of applied) {
          await tx.payment.create({
            data: {
              saleId: sale.id,
              method: 'voucher' as PaymentMethod,
              amount: v.amount,
              referenceNumber: v.code,
            },
          });
        }
      }

      // 8. Deduct inventory and create movement records. A finalised pending
      // sale skips this: its pieces left the shelf when it was captured.
      for (const item of fromPending ? [] : saleItemsData) {
        if (isOnlineSale) {
          // §shop-guard — NEVER top up a shortfall for an online sale.
          //
          // `topUpShortfall` exists so a cashier holding the garment is never
          // dead-ended by a wrong count: the goods plainly exist, the records
          // were wrong. Reached from the website it is the worst thing the
          // system could do — it would invent stock for something already sold,
          // take the customer's money, and leave nothing to ship.
          //
          // Online must fail loudly instead. The shop module catches this,
          // refunds the payment and never writes a Sale.
          // See docs/ecommerce/tech-spec.html §6.
          await this.assertOnlineStock(tx, item.variantId, branchId, item.quantity);
        } else if (!data.offline) {
          // §ghost-inventory — cover any shortfall first so the counter sale never
          // fails and the count doesn't go negative. Offline bills are left to
          // reconcile against a possibly-negative count, as before.
          await this.topUpShortfall(tx, item.variantId, branchId, item.quantity, sale.id, userId);
        }

        await tx.inventory.update({
          where: {
            variantId_branchId: {
              variantId: item.variantId,
              branchId,
            },
          },
          data: { quantity: { decrement: item.quantity } },
        });

        await tx.inventoryMovement.create({
          data: {
            variantId: item.variantId,
            branchId,
            type: MovementType.sale,
            quantity: -item.quantity,
            referenceId: sale.id,
            referenceType: 'sale',
            createdBy: userId,
          },
        });
      }

      // 9. Update customer if provided
      if (data.customerId) {
        // Calculate loyalty points earned
        const loyaltyConfig = await tx.loyaltyConfig.findFirst();
        let pointsEarned = 0;

        if (loyaltyConfig) {
          const customer = await tx.customer.findUnique({
            where: { id: data.customerId },
          });

          const multipliers = loyaltyConfig.earningMultipliers as Record<string, number>;
          const multiplier = customer ? (multipliers[customer.loyaltyTier] || 1) : 1;
          const pointsPer = loyaltyConfig.pointsPerAmount;
          const amountPer = loyaltyConfig.amountPerPoint;

          // Earn on what the customer actually paid (net of any exchange
          // credit) so a swap doesn't hand out points for value returned.
          pointsEarned = Math.floor((Math.max(0, netPayable) / amountPer) * pointsPer * multiplier);
        }

        // Deduct redeemed points and add earned points
        const pointsDelta = pointsEarned - (data.loyaltyPointsRedeem || 0);

        await tx.customer.update({
          where: { id: data.customerId },
          data: {
            visitCount: { increment: 1 },
            totalSpent: { increment: Math.max(0, netPayable) },
            loyaltyPoints: { increment: pointsDelta },
          },
        });

        // Update sale with loyalty points earned
        await tx.sale.update({
          where: { id: sale.id },
          data: { loyaltyPointsEarned: pointsEarned },
        });

        // Create loyalty transactions
        if (pointsEarned > 0) {
          await tx.loyaltyTransaction.create({
            data: {
              customerId: data.customerId,
              saleId: sale.id,
              points: pointsEarned,
              type: 'earned',
              description: `Points earned from sale ${saleNumber}`,
              // Lapses on the shop's expiry, if it set one (dashboard §8 #3).
              expiresAt: pointsExpiryDate(loyaltyConfig?.pointsExpiryMonths),
            },
          });
        }

        if (data.loyaltyPointsRedeem && data.loyaltyPointsRedeem > 0) {
          await tx.loyaltyTransaction.create({
            data: {
              customerId: data.customerId,
              saleId: sale.id,
              points: -data.loyaltyPointsRedeem,
              type: 'redeemed',
              description: `Points redeemed on sale ${saleNumber}`,
            },
          });
        }

        sale.loyaltyPointsEarned = pointsEarned;
      }

      // §7.2 — the floor baskets that became this bill are done.
      await markBasketsBilled(tx, data.floorBasketIds, sale.id, branchId);

      // 10. Calculate change — against the cash-side due (after vouchers), so an
      // overpayment in cash returns the right change and vouchers give no cash back.
      const change = Math.round((totalPayments - cashDue) * 100) / 100;

      return { sale, change, refund: refundDue };
    });
  }

  /**
   * Evaluate a cart against the offers engine. For each line, returns:
   *   - the resolved offer (variant-level preferred over product-level)
   *   - computed discount + effective unit price + qualification hint
   *   - the base unit price that was used
   */
  /**
   * The exact settlement of an exchange (or any bill) without writing it:
   * runs the real checkout in a transaction that is always rolled back.
   */
  async quote(data: CheckoutInput, userId: number, branchId: number): Promise<CheckoutQuote> {
    try {
      await this._checkoutTxn({ ...data, clientRef: undefined, payments: data.payments ?? [] }, userId, branchId, { dryRun: true });
    } catch (e) {
      if (e instanceof DryRunStop) return e.quote;
      throw e;
    }
    throw new AppError('Quote did not complete', 500);
  }

  async evaluateCart(items: { variantId: number; quantity: number }[]) {
    const variantIds = items.map((i) => i.variantId);
    const variants = await prisma.productVariant.findMany({
      where: { id: { in: variantIds } },
      include: { product: true },
    });
    const variantMap = new Map(variants.map((v) => [v.id, v]));

    // §2.4 — a clearance line prices at its fixed clearancePrice and takes NO
    // offer. §5/§13.3 — a normal line is charged the MRP. Resolve each line's
    // price + clearance flag up front.
    const meta = items.map((i) => {
      const v = variantMap.get(i.variantId);
      if (!v) {
        throw new AppError(`Variant ${i.variantId} not found`, 404);
      }
      const isClearance = v.clearanceFlag && v.clearancePrice != null;
      const unitPrice = isClearance
        ? Number(v.clearancePrice)
        : this.nonClearanceChargePrice(v);
      return { variantId: i.variantId, quantity: i.quantity, unitPrice, isClearance };
    });

    // Only NON-clearance lines are evaluated by the offer engine — clearance
    // lines must never qualify for (or influence, e.g. BOGO) any offer.
    const dutiable: CartLine[] = meta
      .filter((m) => !m.isClearance)
      .map(({ variantId, quantity, unitPrice }) => ({ variantId, quantity, unitPrice }));
    const evaluated = await evaluateCartEngine(dutiable);
    const evalMap = new Map(evaluated.map((e) => [e.line.variantId, e]));

    return meta.map((m) => {
      // Clearance line: locked price, no offer.
      if (m.isClearance) {
        return {
          variantId: m.variantId,
          quantity: m.quantity,
          unitPrice: m.unitPrice,
          offer: null,
          qualified: false,
          discountAmount: 0,
          effectiveUnitPrice: m.unitPrice,
          lineTotal: m.unitPrice * m.quantity,
          hint: undefined,
          upcomingHint: undefined,
          clearance: true,
        };
      }
      const e = evalMap.get(m.variantId);
      const offer = e?.offer;
      const result = e?.result;
      return {
        variantId: m.variantId,
        quantity: m.quantity,
        unitPrice: m.unitPrice,
        offer: offer
          ? {
              id: offer.id,
              name: offer.name,
              type: offer.type,
              displayText: result?.displayText ?? '',
            }
          : null,
        qualified: result?.qualified ?? false,
        discountAmount: result?.discountAmount ?? 0,
        effectiveUnitPrice: result?.effectiveUnitPrice ?? 0,
        lineTotal: result?.lineTotal ?? m.unitPrice * m.quantity,
        hint: result?.hint,
        // A line can be on one offer and one unit away from a better one
        // ("Add 1 more for 3 for Rs. 1200"). That upsell is worth saying out
        // loud, so it rides alongside rather than replacing `hint`.
        upcomingHint: e?.upcomingHint,
        clearance: false,
      };
    });
  }

  /**
   * Catalog snapshot for offline caching. Returns every active variant with the
   * barcode, tax-inclusive MRP, tax rate and current branch stock — everything
   * the terminal needs to scan and price a bill with no network. The `price`
   * here matches exactly what checkout computes (offline pricing is MRP-only),
   * so an offline bill totals the same on the device and on sync.
   */
  async getCatalog(branchId: number) {
    // §4.3 — quantities soft-reserved by active (non-expired) held bills, so the
    // catalog can show stock as "on hold" rather than freely available.
    const holds = await prisma.heldTransaction.findMany({
      where: { branchId, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      select: { cartData: true },
    });
    const reserved = new Map<number, number>();
    for (const h of holds) {
      const lines = (h.cartData as any)?.cart;
      if (!Array.isArray(lines)) continue;
      for (const line of lines) {
        const vid = Number(line?.variantId);
        const qty = Number(line?.quantity);
        if (vid && qty > 0) reserved.set(vid, (reserved.get(vid) ?? 0) + qty);
      }
    }

    const variants = await prisma.productVariant.findMany({
      where: { isActive: true },
      include: { product: true, inventory: { where: { branchId } } },
    });
    const items = variants.map((v) => {
      // §5/§13.3 — offline POS charges the MRP too (clearance overrides).
      const isClearance = v.clearanceFlag && v.clearancePrice != null;
      const price = isClearance ? Number(v.clearancePrice) : this.nonClearanceChargePrice(v);
      const taxRate = gstRateForPrice(price); // §gst — dynamic rate on the charged price
      return {
        variantId: v.id,
        barcode: v.barcode,
        sku: v.sku,
        productName: v.product.name,
        size: v.size,
        color: v.color,
        price,
        clearance: isClearance,
        taxRate,
        stock: v.inventory[0]?.quantity ?? 0,
        // §4.3 — soft reservation: held quantity + what's freely sellable.
        reserved: reserved.get(v.id) ?? 0,
        available: Math.max(0, (v.inventory[0]?.quantity ?? 0) - (reserved.get(v.id) ?? 0)),
      };
    });
    return { items, syncedAt: new Date().toISOString(), count: items.length };
  }

  /**
   * Case B "ghost product": an item is physically in hand but has no record at
   * all (barcode/SKU doesn't resolve). Create a minimal product + one variant +
   * initial stock in one shot so the sale isn't blocked, then return it in the
   * SAME shape as lookupBarcode so the POS can drop it straight into the cart.
   * Category drives HSN + dynamic GST automatically (via createProduct).
   */
  async quickCreateProduct(
    data: {
      name: string;
      categoryId?: number | null;
      brandId?: number | null;
      mrp: number;
      size?: string | null;
      color?: string | null;
      quantity: number;
      costPrice?: number | null;
    },
    userId: number,
    branchId: number
  ) {
    const name = (data.name || '').trim();
    if (!name) throw new AppError('Product name is required', 400);
    const mrp = Number(data.mrp);
    if (!(mrp > 0)) throw new AppError('A valid MRP is required', 400);
    const qty = Math.max(1, Math.floor(Number(data.quantity) || 1));

    const categoryId = data.categoryId ?? (await this.ensureDefaultCategory());
    const brandId = data.brandId ?? (await this.ensureDefaultBrand());

    const product = await createProductService(
      {
        name,
        brandId,
        categoryId,
        mrp,
        basePrice: Math.round(mrp * 0.9), // §13.3 — Sale = MRP − 10%
        // Purchase price entered at the counter (else 0) — feeds P&L COGS.
        costPrice: Math.max(0, Number(data.costPrice) || 0),
        variants: [
          {
            size: (data.size || '').trim(),
            color: (data.color || '').trim(),
            initialStock: qty,
          },
        ],
      },
      userId,
      branchId
    );

    // Re-fetch through the normal lookup so the POS gets an identical payload.
    return this.lookupBarcode(product.variants[0].barcode, branchId);
  }

  private async ensureDefaultBrand(): Promise<number> {
    const existing = await prisma.brand.findFirst({ where: { name: 'General' } });
    if (existing) return existing.id;
    const created = await prisma.brand.create({ data: { name: 'General', slug: slugify('General') } });
    return created.id;
  }

  private async ensureDefaultCategory(): Promise<number> {
    const existing = await prisma.category.findFirst({ where: { name: 'Uncategorized' } });
    if (existing) return existing.id;
    const created = await prisma.category.create({
      data: { name: 'Uncategorized', slug: slugify('Uncategorized') },
    });
    return created.id;
  }

  async lookupBarcode(code: string, branchId: number, role?: string) {
    const include = {
      product: {
        include: {
          brand: { select: { id: true, name: true } },
          category: { select: { id: true, name: true } },
        },
      },
    } as const;

    // Resolve the scanned code by BARCODE first, then fall back to SKU (both
    // exact, case-insensitive). Old inventory has the SKU — not a numeric
    // barcode — printed on its label, so a barcode-only lookup 404s and the POS
    // pops a spurious quick-add dialog. Matching SKU here lets those scans
    // auto-add. Barcode takes precedence to avoid a stray SKU/barcode collision.
    let variant = await prisma.productVariant.findFirst({
      where: { barcode: { equals: code, mode: 'insensitive' }, isActive: true },
      include,
    });
    if (!variant) {
      variant = await prisma.productVariant.findFirst({
        where: { sku: { equals: code, mode: 'insensitive' }, isActive: true },
        include,
      });
    }

    if (!variant) {
      throw new AppError('Product not found for this barcode', 404);
    }

    // Get stock for this branch
    const inventory = await prisma.inventory.findUnique({
      where: {
        variantId_branchId: {
          variantId: variant.id,
          branchId,
        },
      },
    });

    // §shop — the counter needs to know what the website is doing with this
    // same physical stock. Two different situations, two different answers:
    //
    //   • an UNPAID web hold  → advisory warning. The cashier may still sell it;
    //     the customer in the shop is real and present, the web shopper has not
    //     paid. Their payment will fail the §4.5 re-check and be refunded.
    //
    //   • a PAID web order    → hard block. That garment is owed to someone who
    //     has already handed over money for it.
    //
    // Both are computed here so every POS surface that scans a barcode gets
    // them without having to remember to ask.
    // A failure on the storefront side must never stop a cashier scanning an
    // item, so this degrades to "no online interest" rather than throwing.
    const [webHolds, paidClaims] = await Promise.all([
      liveHoldsForVariant(variant.id, branchId).catch(() => []),
      paidUnfulfilledClaims(variant.id, branchId).catch(() => []),
    ]);
    const onHand = inventory?.quantity ?? 0;
    const claimedUnits = paidClaims.reduce((n, c) => n + c.quantity, 0);
    const heldUnits = webHolds.reduce((n, h) => n + h.quantity, 0);

    const onlineClaim =
      claimedUnits > 0 && onHand <= claimedUnits
        ? {
            level: 'block' as const,
            message:
              `Reserved for paid online order ${paidClaims[0].orderNumber}. ` +
              `Owner PIN required to sell this piece at the counter.`,
            orderNumbers: paidClaims.map((c) => c.orderNumber),
            units: claimedUnits,
          }
        : heldUnits > 0 && onHand <= heldUnits
        ? {
            level: 'warn' as const,
            message:
              `${heldUnits} held in an online basket until ` +
              `${webHolds[0].expiresAt.toLocaleTimeString('en-IN', {
                hour: '2-digit',
                minute: '2-digit',
                timeZone: 'Asia/Kolkata',
              })}. Selling it here will cancel and refund that order.`,
            expiresAt: webHolds[0].expiresAt,
            units: heldUnits,
          }
        : null;

    // §2.4 — clearance-flagged variants price at the fixed clearancePrice and
    // the POS must lock all discounts on the line.
    const isClearance = variant.clearanceFlag && variant.clearancePrice != null;
    return {
      variantId: variant.id,
      barcode: variant.barcode,
      sku: variant.sku,
      size: variant.size,
      color: variant.color,
      lotCode: variant.lotCode,
      productName: variant.product.name,
      brand: variant.product.brand?.name,
      category: variant.product.category?.name,
      // §13.3/bug6 — `price` is what the POS charges: the stored Sale Price on
      // a normal line, the fixed clearancePrice on a clearance line. `mrp` is
      // carried alongside purely so the cart and receipt can show it struck
      // through as the "was" price. `salePrice` is the same figure as `price`
      // on a normal line and is kept for the barcode-label callers.
      price: isClearance ? Number(variant.clearancePrice) : this.nonClearanceChargePrice(variant),
      salePrice: this.computeInclusivePrice(variant),
      mrp: tagMrp(variant),
      costPrice: Number(variant.costOverride ?? variant.product.costPrice),
      // §gst — dynamic rate on the charged price (≤ ₹2,500 → 5%, else 18%).
      taxRate: gstRateForPrice(
        isClearance ? Number(variant.clearancePrice) : this.nonClearanceChargePrice(variant)
      ),
      stock: inventory?.quantity ?? 0,
      clearance: isClearance,
      /** Null when the website has no interest in this stock. */
      onlineClaim,
      // KAN-23: the Landing Price, for the Owner and Manager only. Left off the
      // payload entirely for anyone else, never just blanked. KAN-24: the line's
      // floor rides with it, for the same people.
      ...(canSeeLandingCost(role) && {
        landingCost: landingPriceOf(variant),
        floorPrice: lineFloor(landingPriceOf(variant), await floorAddOnFor(role, branchId), isClearance),
      }),
    };
  }

  /**
   * Always return the inclusive (customer-facing) price to the cart, even
   * for products configured as tax-exclusive — the cashier sees the same
   * number as the customer pays. Tax is extracted from this on checkout.
   */
  /**
   * §13.3 — the tax-inclusive **Sale Price** (basePrice, or a variant override),
   * as printed on the barcode label. Since bug6 this is also what the counter
   * charges on a normal line (see nonClearanceChargePrice below), so the label
   * and the till now agree instead of differing by the manual discount the
   * cashier used to key in.
   */
  private computeInclusivePrice(variant: {
    priceOverride: { toString(): string } | null;
    product: {
      basePrice: { toString(): string };
      cgstRate: { toString(): string };
      sgstRate: { toString(): string };
      priceIncludesTax: boolean;
    };
  }): number {
    const raw = Number(variant.priceOverride ?? variant.product.basePrice);
    if (variant.product.priceIncludesTax) return raw;
    const rate =
      Number(variant.product.cgstRate) + Number(variant.product.sgstRate);
    return Math.round(raw * (1 + rate / 100) * 100) / 100;
  }

  /**
   * §13.3/bug6 — the price a customer is actually CHARGED at the POS for a
   * non-clearance line: the pre-stored **Sale Price** (per-variant
   * `priceOverride`, else the product `basePrice`).
   *
   * This used to charge the MRP, which meant the cashier had to key a discount
   * by hand on every single line just to reach the price the article was
   * actually being sold at — the shelf price was already known and stored, so
   * that was avoidable work on every scan and a standing source of counter
   * error. The MRP is still carried on the cart line and snapshotted onto the
   * SaleItem, so the receipt keeps printing it struck through as the "was"
   * price; it just no longer decides what is charged.
   *
   * MRP remains the fallback for legacy variants with no Sale Price stored.
   * Since 7066a04 every variant carries a materialised `priceOverride`, so that
   * path is only for rows predating it. Clearance is handled by callers, which
   * use the fixed `clearancePrice` instead.
   */
  private nonClearanceChargePrice(variant: PricedVariant): number {
    // Single implementation, shared with the storefront — see pos/pricing.ts.
    return sharedNonClearanceChargePrice(variant);
  }

  async searchProducts(query: string, branchId: number, role?: string) {
    const variants = await prisma.productVariant.findMany({
      where: {
        isActive: true,
        OR: [
          { product: { name: { contains: query, mode: 'insensitive' } } },
          { product: { brand: { name: { contains: query, mode: 'insensitive' } } } },
          // SKU matches on substring; BARCODE matches EXACTLY only, so a barcode
          // that merely contains the typed digits doesn't pollute the results.
          { sku: { contains: query, mode: 'insensitive' } },
          { barcode: { equals: query, mode: 'insensitive' } },
        ],
      },
      include: {
        product: {
          include: {
            brand: { select: { id: true, name: true } },
            category: { select: { id: true, name: true } },
          },
        },
      },
      take: 20,
    });

    const variantIds = variants.map((v) => v.id);
    const inventories = await prisma.inventory.findMany({
      where: { variantId: { in: variantIds }, branchId },
    });
    const stockMap = new Map(inventories.map((i) => [i.variantId, i.quantity]));
    const addOn = await floorAddOnFor(role, branchId);

    return variants.map((v) => {
      // §2.4 — clearance variants price at the fixed clearancePrice and the POS
      // must lock all discounts/offers on the line. The search dropdown is the
      // common add-to-cart path, so it MUST carry the clearance flag + price too
      // (not just /pos/lookup/:barcode).
      const isClearance = v.clearanceFlag && v.clearancePrice != null;
      return {
        variantId: v.id,
        productId: v.productId,
        barcode: v.barcode,
        sku: v.sku,
        size: v.size,
        color: v.color,
        // Supplier lot/batch code — printed on the barcode label when the
        // template has a lotCode element; also lets the print queue carry it.
        lotCode: v.lotCode,
        productName: v.product.name,
        brand: v.product.brand?.name,
        category: v.product.category?.name,
        // §5/§13.3 — `price` is what the POS charges: the MRP on a normal line,
        // the fixed clearancePrice on a clearance line. `salePrice` is the
        // display-only Sale Price for the barcode (never charged).
        price: isClearance ? Number(v.clearancePrice) : this.nonClearanceChargePrice(v),
        salePrice: this.computeInclusivePrice(v),
        clearance: isClearance,
        // §13.3 — printed MRP: per-variant override wins, else the product MRP.
        mrp: tagMrp(v),
        // §gst — dynamic rate on the charged price (≤ ₹2,500 → 5%, else 18%).
        taxRate: gstRateForPrice(
          isClearance ? Number(v.clearancePrice) : this.nonClearanceChargePrice(v)
        ),
        stock: stockMap.get(v.id) ?? 0,
        ...(canSeeLandingCost(role) && {
          landingCost: landingPriceOf(v),
          floorPrice: lineFloor(landingPriceOf(v), addOn, isClearance),
        }),
      };
    });
  }

  async holdCart(
    userId: number,
    branchId: number,
    cartData: any,
    customerId?: number,
    notes?: string
  ) {
    const HOLD_EXPIRY_HOURS = 24; // §4.4 — configurable later via Settings.
    const held = await prisma.heldTransaction.create({
      data: {
        branchId,
        userId,
        cartData,
        customerId: customerId || null,
        notes,
        expiresAt: new Date(Date.now() + HOLD_EXPIRY_HOURS * 60 * 60 * 1000),
      },
      include: { customer: true },
    });

    return held;
  }

  async listHeld(branchId: number) {
    // §4.4 — sweep expired holds (released/archived) before listing the active ones.
    await prisma.heldTransaction.deleteMany({
      where: { branchId, expiresAt: { not: null, lt: new Date() } },
    });

    const held = await prisma.heldTransaction.findMany({
      where: { branchId },
      include: {
        user: { select: { id: true, firstName: true, lastName: true } },
        customer: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return held;
  }

  async deleteHeld(id: number) {
    const held = await prisma.heldTransaction.findUnique({ where: { id } });

    if (!held) {
      throw new AppError('Held transaction not found', 404);
    }

    await prisma.heldTransaction.delete({ where: { id } });
  }

  async resumeHeld(id: number) {
    const held = await prisma.heldTransaction.findUnique({
      where: { id },
      include: { customer: true },
    });

    if (!held) {
      throw new AppError('Held transaction not found', 404);
    }

    await prisma.heldTransaction.delete({ where: { id } });

    return held;
  }

  async createUpiPayment(
    data: {
      items: { barcode: string; quantity: number }[];
      customerId?: number;
      discountAmount?: number;
      notes?: string;
    },
    userId: number,
    branchId: number
  ) {
    // 1. Verify user has an open session
    const session = await prisma.posSession.findFirst({
      where: { userId, status: 'open' },
    });

    if (!session) {
      throw new AppError('No open POS session. Open a session before checkout.', 400);
    }

    // 2. Resolve barcodes to variants
    const barcodes = data.items.map((i) => i.barcode);
    const variants = await prisma.productVariant.findMany({
      where: { barcode: { in: barcodes }, isActive: true },
      include: { product: true },
    });

    const variantByBarcode = new Map(variants.map((v) => [v.barcode, v]));

    for (const item of data.items) {
      if (!variantByBarcode.has(item.barcode)) {
        throw new AppError(`Barcode not found: ${item.barcode}`, 400);
      }
    }

    // 3. Check stock and calculate totals
    const cartItems: Array<{
      variantId: number;
      quantity: number;
      unitPrice: number;
      unitCost: number | null;
      taxRate: number;
    }> = [];

    for (const item of data.items) {
      const variant = variantByBarcode.get(item.barcode)!;

      // §ghost-inventory — no stock gate; any shortfall is topped up at deduction
      // time so an out-of-stock article can still be sold.

      const taxRate =
        Number(variant.product.cgstRate) + Number(variant.product.sgstRate);
      // §5/§13.3 — charge the MRP (or the fixed clearancePrice), matching checkout.
      const isClearance = variant.clearanceFlag && variant.clearancePrice != null;
      const unitPrice = isClearance
        ? Number(variant.clearancePrice)
        : this.nonClearanceChargePrice(variant);
      const unitCost = landedUnitCost(variant);

      cartItems.push({
        variantId: variant.id,
        quantity: item.quantity,
        unitPrice,
        unitCost,
        taxRate,
      });
    }

    // 4. Calculate totals — tax-inclusive (see `checkout` above for the
    //    rationale). Line prices are MRPs with GST already baked in; we
    //    extract the tax component for reporting and never add it on top.
    const discountAmount = data.discountAmount || 0;
    let subtotal = 0;
    let totalTax = 0;

    for (const item of cartItems) {
      const lineSubtotal = item.unitPrice * item.quantity;
      // §gst — dynamic rate on the per-unit price (≤ ₹2,500 → 5%, else 18%).
      const gstRate = gstRateForPrice(item.unitPrice);
      const lineTax = lineSubtotal * (gstRate / (100 + gstRate));
      subtotal += lineSubtotal;
      totalTax += lineTax;
    }

    subtotal = Math.round(subtotal * 100) / 100;
    totalTax = Math.round(totalTax * 100) / 100;
    const saleTotal = Math.round((subtotal - discountAmount) * 100) / 100;

    if (saleTotal < 0) {
      throw new AppError('Discount exceeds sale total', 400);
    }

    // 5. Validate customer exists if provided
    if (data.customerId) {
      const customer = await prisma.customer.findUnique({
        where: { id: data.customerId },
      });
      if (!customer) {
        throw new AppError('Customer not found', 404);
      }
    }

    // 6. Create QR payment via gateway
    const intentId = `UPI-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;

    const gatewayResponse = await getPaymentGateway().createQRPayment({
      orderId: intentId,
      amount: saleTotal,
      expiresInSeconds: 300,
    });

    // 7. Persist intent
    await prisma.upiPaymentIntent.create({
      data: {
        intentId,
        providerOrderId: gatewayResponse.providerOrderId,
        branchId,
        userId,
        amount: saleTotal,
        qrCodeUrl: gatewayResponse.qrCodeUrl,
        upiLink: gatewayResponse.upiLink,
        cartSnapshot: cartItems as any,
        customerId: data.customerId || null,
        discountAmount,
        expiresAt: gatewayResponse.expiresAt,
      },
    });

    return {
      intentId,
      qrCodeUrl: gatewayResponse.qrCodeUrl,
      upiLink: gatewayResponse.upiLink,
      amount: saleTotal,
      expiresAt: gatewayResponse.expiresAt,
    };
  }

  async checkUpiPaymentStatus(intentId: string, userId: number) {
    const intent = await prisma.upiPaymentIntent.findUnique({
      where: { intentId },
    });

    if (!intent) {
      throw new AppError('Payment intent not found', 404);
    }

    if (intent.userId !== userId) {
      throw new AppError('Unauthorized', 403);
    }

    // Already completed
    if (intent.status === 'completed' && intent.saleId) {
      const sale = await prisma.sale.findUnique({
        where: { id: intent.saleId },
        select: { id: true, saleNumber: true },
      });
      return { status: 'completed', saleId: sale?.id, saleNumber: sale?.saleNumber };
    }

    // Already failed/expired
    if (intent.status === 'failed' || intent.status === 'expired') {
      return { status: intent.status };
    }

    // Check with provider
    const providerStatus = await getPaymentGateway().getPaymentStatus(intent.providerOrderId);

    if (providerStatus.status === 'completed') {
      const sale = await this._completeUpiSale(intent, providerStatus.utrNumber);
      return { status: 'completed', saleId: sale.id, saleNumber: sale.saleNumber };
    }

    if (providerStatus.status === 'failed' || providerStatus.status === 'expired') {
      await prisma.upiPaymentIntent.update({
        where: { id: intent.id },
        data: { status: providerStatus.status },
      });
      return { status: providerStatus.status };
    }

    return { status: 'pending' };
  }

  async handleUpiWebhook(headers: Record<string, string>, rawBody: string) {
    const result = getPaymentGateway().verifyWebhook(headers, rawBody);

    if (!result.isValid) {
      throw new AppError('Invalid webhook signature', 400);
    }

    const intent = await prisma.upiPaymentIntent.findUnique({
      where: { intentId: result.orderId },
    });

    if (intent && intent.status === 'pending') {
      if (result.status === 'completed') {
        await this._completeUpiSale(intent, result.utrNumber);
      } else if (result.status === 'failed') {
        await prisma.upiPaymentIntent.update({
          where: { id: intent.id },
          data: { status: 'failed' },
        });
      }
    }
  }

  private async _completeUpiSale(
    intent: {
      id: number;
      intentId: string;
      branchId: number;
      userId: number;
      amount: any;
      saleId: number | null;
      cartSnapshot: any;
      customerId: number | null;
      discountAmount: any;
    },
    utrNumber?: string
  ) {
    // Idempotency guard
    if (intent.saleId) {
      const existing = await prisma.sale.findUnique({ where: { id: intent.saleId } });
      if (existing) return existing;
    }

    const cartItems = intent.cartSnapshot as Array<{
      variantId: number;
      quantity: number;
      unitPrice: number;
      // Intents created before the cost snapshot carry `costPrice` instead.
      unitCost?: number | null;
      costPrice?: number;
      taxRate: number;
    }>;

    const saleTotal = Number(intent.amount);
    const discountAmount = Number(intent.discountAmount);

    return prisma.$transaction(async (tx) => {
      // Calculate line items
      let subtotal = 0;
      let totalTax = 0;
      const itemsForCreation: Array<{
        variantId: number;
        quantity: number;
        unitPrice: number;
        unitCost: number | null;
        discount: number;
        taxAmount: number;
        total: number;
      }> = [];

      for (const item of cartItems) {
        const lineSubtotal = item.unitPrice * item.quantity;
        // §gst — dynamic rate on the per-unit price (≤ ₹2,500 → 5%, else 18%).
        const gstRate = gstRateForPrice(item.unitPrice);
        const lineTax = lineSubtotal * (gstRate / (100 + gstRate));
        const lineTotal = lineSubtotal;

        subtotal += lineSubtotal;
        totalTax += lineTax;

        itemsForCreation.push({
          variantId: item.variantId,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          unitCost: item.unitCost ?? (item.costPrice && item.costPrice > 0 ? item.costPrice : null),
          discount: 0,
          taxAmount: Math.round(lineTax * 100) / 100,
          total: Math.round(lineTotal * 100) / 100,
        });
      }

      subtotal = Math.round(subtotal * 100) / 100;
      totalTax = Math.round(totalTax * 100) / 100;

      // Create the sale (UPI gateway flow is an at-counter walk-in tender)
      const saleNumber = await nextBillNumber(tx, 'walkin');

      // §11.0 — roll up into the cashier's open shift trading day if there is one;
      // fall back to today's calendar date for an unattended gateway settlement.
      const upiSession = await tx.posSession.findFirst({
        where: { userId: intent.userId, status: 'open' },
      });
      const upiBusinessDate = upiSession
        ? businessDateOf(upiSession)
        : istBusinessDate(new Date());

      const sale = await tx.sale.create({
        data: {
          branchId: intent.branchId,
          userId: intent.userId,
          customerId: intent.customerId,
          saleNumber,
          businessDate: upiBusinessDate,
          subtotal,
          taxAmount: totalTax,
          discountAmount,
          total: saleTotal,
          notes: `UPI payment - Intent: ${intent.intentId}`,
          items: {
            create: itemsForCreation,
          },
          payments: {
            create: [{
              method: 'upi' as PaymentMethod,
              amount: saleTotal,
              referenceNumber: utrNumber || intent.intentId,
            }],
          },
        },
        include: {
          items: {
            include: {
              variant: {
                include: { product: true },
              },
            },
          },
          payments: true,
          customer: true,
        },
      });

      // Deduct inventory and create movement records
      for (const item of cartItems) {
        // §ghost-inventory — cover any shortfall first (keeps the count non-negative).
        await this.topUpShortfall(tx, item.variantId, intent.branchId, item.quantity, sale.id, intent.userId);

        await tx.inventory.update({
          where: {
            variantId_branchId: {
              variantId: item.variantId,
              branchId: intent.branchId,
            },
          },
          data: { quantity: { decrement: item.quantity } },
        });

        await tx.inventoryMovement.create({
          data: {
            variantId: item.variantId,
            branchId: intent.branchId,
            type: MovementType.sale,
            quantity: -item.quantity,
            referenceId: sale.id,
            referenceType: 'sale',
            createdBy: intent.userId,
          },
        });
      }

      // Update customer visit/spend if provided
      if (intent.customerId) {
        await tx.customer.update({
          where: { id: intent.customerId },
          data: {
            visitCount: { increment: 1 },
            totalSpent: { increment: saleTotal },
          },
        });
      }

      // Update UPI intent
      await tx.upiPaymentIntent.update({
        where: { id: intent.id },
        data: {
          saleId: sale.id,
          status: 'completed',
          utrNumber: utrNumber || null,
          completedAt: new Date(),
        },
      });

      return sale;
    });
  }
}

export const posService = new PosService();
