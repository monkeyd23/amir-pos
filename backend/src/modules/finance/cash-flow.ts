/**
 * KAN-12: the cash position and how much is safely available for stock.
 *
 *   capacity = cash in hand + cash in bank
 *              − upcoming expense reserve
 *              − outstanding payables
 *              − additional cash reserve
 *
 * Every figure stays separately identifiable, because they come from
 * different places and mean different things:
 *
 * - Cash is what the owner declares (CashPosition). Never sales revenue.
 * - Upcoming expense reserve: what is still unpaid of THIS month's fixed
 *   commitments (salary net payable, recurring bills), plus the full fixed
 *   commitment of the next N months (Settings: reserveMonthsAhead).
 * - Outstanding payables: recorded liabilities NOT already in the reserve:
 *   unpaid fixed payables from earlier months, one-time expenses due,
 *   commission approved but not paid out, commission earned but not yet
 *   approved, and vendor credit. Gift vouchers stay out, as in
 *   GET /payables/outstanding: they are owed to customers in goods.
 * - Inventory at landing cost is shown beside cash and never added to it: it
 *   is not money that can buy new stock.
 */
import {
  CASH_FLOW_SETTING,
  CashFlowConfig,
  DEFAULT_CASH_FLOW_CONFIG,
  addMonths,
  normaliseCashFlowConfig,
  purchasingCapacity,
} from '@clothing-erp/shared';
import prisma from '../../config/database';
import { recordAudit } from '../../services/audit';
import { istThisMonth } from '../../utils/ist';
import { getSetting, setSetting } from '../settings/service';
import { stockReport } from '../reports/inventory-stock';
import { vendorOutstandingTotal } from '../vendors/service';
import { MonthCommitments, monthCommitments } from './commitments';

const r2 = (n: number): number => Math.round(n * 100) / 100;
const EPSILON = 0.005;

export async function cashFlowConfig(): Promise<CashFlowConfig> {
  return normaliseCashFlowConfig(await getSetting<unknown>(CASH_FLOW_SETTING, DEFAULT_CASH_FLOW_CONFIG));
}

export async function saveCashFlowConfig(input: Partial<CashFlowConfig>): Promise<CashFlowConfig> {
  const config = normaliseCashFlowConfig({ ...(await cashFlowConfig()), ...input });
  await setSetting(CASH_FLOW_SETTING, config);
  return config;
}

const shapePosition = (p: any) =>
  p && {
    ...p,
    cashInHand: Number(p.cashInHand),
    cashInBank: Number(p.cashInBank),
    total: r2(Number(p.cashInHand) + Number(p.cashInBank)),
  };

export async function recordCashPosition(
  input: { cashInHand: number; cashInBank: number; note?: string | null },
  actor: { userId: number; branchId: number }
) {
  return prisma.$transaction(async (tx: any) => {
    const row = await tx.cashPosition.create({
      data: {
        branchId: actor.branchId,
        cashInHand: r2(input.cashInHand),
        cashInBank: r2(input.cashInBank),
        note: input.note || null,
        createdBy: actor.userId,
      },
    });
    await recordAudit(tx, {
      action: 'cash_position.recorded',
      entityType: 'cash_position',
      entityId: row.id,
      userId: actor.userId,
      branchId: actor.branchId,
      data: input,
    });
    return shapePosition(row);
  });
}

export async function cashPositionHistory(branchId: number, limit = 20) {
  const rows = await prisma.cashPosition.findMany({
    where: { branchId },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.createdBy))] } },
    select: { id: true, firstName: true, lastName: true },
  });
  const byId = new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName ?? ''}`.trim()]));
  return rows.map((r) => ({ ...shapePosition(r), recordedBy: byId.get(r.createdBy) ?? null }));
}

/** Unpaid remainder of a month's fixed commitments, line by line. */
export function unpaidFixed(c: MonthCommitments) {
  const salaries = c.salaries.reduce((s, l) => s + Math.max(0, l.netPayable - l.paid), 0);
  const recurring = c.recurring.reduce((s, l) => s + Math.max(0, (l.billed ?? l.amount) - l.paid), 0);
  return { salaries: r2(salaries), recurring: r2(recurring), total: r2(salaries + recurring) };
}

export async function cashFlow(branchId: number) {
  const month = istThisMonth();
  const config = await cashFlowConfig();
  const ahead = Array.from({ length: config.reserveMonthsAhead }, (_, i) => addMonths(month, i + 1));

  const [position, current, future, openPayables, commissionPending, vendor, stock] = await Promise.all([
    prisma.cashPosition.findFirst({ where: { branchId }, orderBy: { createdAt: 'desc' } }),
    monthCommitments(month, branchId),
    Promise.all(ahead.map((m) => monthCommitments(m, branchId))),
    prisma.payable.findMany({
      where: { branchId, status: { in: ['pending', 'part_paid'] } },
      select: { source: true, periodMonth: true, amount: true, paidAmount: true },
    }),
    prisma.commission.aggregate({
      where: { status: 'pending', user: { branchId } },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    vendorOutstandingTotal(),
    stockReport(branchId),
  ]);

  // ─── Upcoming expense reserve ───
  const thisMonth = unpaidFixed(current);
  const futureMonths = future.map((c) => ({
    month: c.month,
    salaries: c.totals.salaryNetPayable,
    recurring: c.totals.recurring,
    total: c.totals.fixedAdjusted,
  }));
  const upcomingReserve = r2(thisMonth.total + futureMonths.reduce((s, m) => s + m.total, 0));

  // ─── Outstanding payables (not already in the reserve) ───
  let pastFixed = 0;
  let oneTime = 0;
  let commissionApproved = 0;
  for (const p of openPayables) {
    const owed = Number(p.amount) - Number(p.paidAmount);
    if (owed <= EPSILON) continue;
    const fixed = p.source === 'payroll' || p.source === 'recurring_expense';
    if (fixed && p.periodMonth && p.periodMonth >= month) continue; // in the reserve
    if (fixed) pastFixed += owed;
    else if (p.source === 'commission') commissionApproved += owed;
    else oneTime += owed;
  }
  const commissionUnapproved = Number(commissionPending._sum.amount ?? 0);
  const outstandingLines = [
    { key: 'past_fixed', label: 'Salaries and recurring bills from earlier months, unpaid', amount: r2(pastFixed) },
    { key: 'one_time', label: 'One-time expenses due', amount: r2(oneTime) },
    { key: 'commission_approved', label: 'Commission approved, not paid out', amount: r2(commissionApproved) },
    {
      key: 'commission_pending',
      label: 'Commission earned, not yet approved',
      amount: r2(commissionUnapproved),
      count: commissionPending._count._all,
    },
    {
      key: 'vendor',
      label: 'Vendor credit outstanding',
      amount: r2(vendor.totalOwed),
      count: vendor.vendorCount,
    },
  ];
  const outstandingPayables = r2(outstandingLines.reduce((s, l) => s + l.amount, 0));

  // ─── Inventory at landing cost (beside cash, never in it) ───
  const units = stock.rows.reduce((s, r) => s + r.qty, 0);
  const valued = stock.rows.filter((r) => r.stockValue != null);
  const inventory = {
    units,
    skus: stock.rows.length,
    valueAtCost: r2(valued.reduce((s, r) => s + (r.stockValue ?? 0), 0)),
    unitsWithoutCost: stock.rows.filter((r) => r.stockValue == null).reduce((s, r) => s + r.qty, 0),
  };

  const cashInHand = position ? Number(position.cashInHand) : 0;
  const cashInBank = position ? Number(position.cashInBank) : 0;
  const { totalCash, capacity } = purchasingCapacity({
    cashInHand,
    cashInBank,
    upcomingReserve,
    outstandingPayables,
    additionalReserve: config.additionalReserve,
  });

  return {
    month,
    config,
    cash: {
      cashInHand,
      cashInBank,
      totalCash,
      recordedAt: position?.createdAt ?? null,
      note: position?.note ?? null,
      declared: !!position,
    },
    inventory,
    fixed: {
      monthlyFixedExpenses: current.totals.fixedCommitment,
      monthlyFixedAdjusted: current.totals.fixedAdjusted,
      salaries: current.totals.salaryCommitment,
      recurring: current.totals.recurring,
    },
    reserve: { thisMonth, futureMonths, total: upcomingReserve },
    outstanding: { lines: outstandingLines, total: outstandingPayables },
    additionalReserve: config.additionalReserve,
    capacity,
  };
}
