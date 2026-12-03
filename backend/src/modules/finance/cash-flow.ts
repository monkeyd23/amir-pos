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
 * - Upcoming expense reserve: every fixed cost still unpaid that falls due
 *   from today to the end of the month N months ahead (Settings:
 *   reserveMonthsAhead). Salaries and rent are paid in arrears, by the 5th of
 *   the next month, so early in a month last month's are still upcoming.
 * - Outstanding payables: recorded liabilities NOT already in the reserve:
 *   fixed payables past their due date, one-time expenses due,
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
  dayOfMonth,
  normaliseCashFlowConfig,
  purchasingCapacity,
} from '@clothing-erp/shared';
import prisma from '../../config/database';
import { recordAudit } from '../../services/audit';
import { istThisMonth, istToday, ymdOf } from '../../utils/ist';
import { getSetting, setSetting } from '../settings/service';
import { stockReport } from '../reports/inventory-stock';
import { vendorOutstandingTotal } from '../vendors/service';
import { MonthCommitments, monthCommitments } from './commitments';
import { salaryPayablesFrom } from './salary-payables';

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

export interface ReserveMonth {
  /** The month the salaries and bills belong to. */
  month: string;
  salaries: number;
  recurring: number;
  total: number;
  /** Earliest and latest due date among what is still unpaid. */
  firstDue: string | null;
  lastDue: string | null;
}

/**
 * What is still unpaid of one month's fixed commitments and falls due between
 * `from` and `to` (inclusive). Salaries and rent are paid in arrears, so on
 * 1 December November's salaries and rent (due 5 December) are upcoming, not
 * overdue. A bill with no due day falls due on the last day of its month.
 */
export function reserveFor(c: MonthCommitments, from: string, to: string, salariesFrom: string): ReserveMonth {
  const lastDay = dayOfMonth(c.month, 31);
  let salaries = 0;
  let recurring = 0;
  const dues: string[] = [];
  const add = (owed: number, due: string) => {
    if (owed <= EPSILON || due < from || due > to) return 0;
    dues.push(due);
    return owed;
  };
  // Months before salary payables began were paid outside this screen.
  if (c.month >= salariesFrom) {
    for (const l of c.salaries) salaries += add(l.netPayable - l.paid, l.dueDate);
  }
  for (const l of c.recurring) {
    // A month cancelled in Expenses is not owed.
    if (!l.cancelled) recurring += add((l.billed ?? l.amount) - l.paid, l.dueDate ?? lastDay);
  }
  dues.sort();
  return {
    month: c.month,
    salaries: r2(salaries),
    recurring: r2(recurring),
    total: r2(salaries + recurring),
    firstDue: dues[0] ?? null,
    lastDue: dues[dues.length - 1] ?? null,
  };
}

export async function cashFlow(branchId: number) {
  const month = istThisMonth();
  const today = istToday();
  const config = await cashFlowConfig();
  // Last month's salaries and rent fall due this month; then this month and
  // the N months the owner holds back for.
  const months = Array.from({ length: config.reserveMonthsAhead + 2 }, (_, i) => addMonths(month, i - 1));
  const reserveUntil = dayOfMonth(addMonths(month, config.reserveMonthsAhead), 31);

  const [position, commitments, salariesFrom, openPayables, commissionPending, vendor, stock] = await Promise.all([
    prisma.cashPosition.findFirst({ where: { branchId }, orderBy: { createdAt: 'desc' } }),
    Promise.all(months.map((m) => monthCommitments(m, branchId))),
    salaryPayablesFrom(),
    prisma.payable.findMany({
      where: { branchId, status: { in: ['pending', 'part_paid'] } },
      select: { source: true, periodMonth: true, dueDate: true, amount: true, paidAmount: true },
    }),
    // Commission earned by someone who has since left counts nowhere.
    prisma.commission.aggregate({
      where: { status: 'pending', user: { branchId, isActive: true } },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    vendorOutstandingTotal(),
    stockReport(branchId),
  ]);
  const current = commitments[1];

  // ─── Upcoming expense reserve: unpaid fixed costs due from today on ───
  const reserveMonths = commitments
    .map((c) => reserveFor(c, today, reserveUntil, salariesFrom))
    .filter((m) => m.total > EPSILON);
  const upcomingReserve = r2(reserveMonths.reduce((s, m) => s + m.total, 0));

  // ─── Outstanding payables (not already in the reserve) ───
  const covered = new Set(months);
  let overdueFixed = 0;
  let oneTime = 0;
  let commissionApproved = 0;
  for (const p of openPayables) {
    const owed = Number(p.amount) - Number(p.paidAmount);
    if (owed <= EPSILON) continue;
    const fixed = p.source === 'payroll' || p.source === 'recurring_expense';
    if (fixed) {
      const due = p.dueDate ? ymdOf(p.dueDate) : p.periodMonth ? dayOfMonth(p.periodMonth, 31) : null;
      // Not yet due and inside the months the reserve looks at: already counted there.
      if (due && due >= today && p.periodMonth && covered.has(p.periodMonth)) continue;
      overdueFixed += owed;
    } else if (p.source === 'commission') commissionApproved += owed;
    else oneTime += owed;
  }
  const commissionUnapproved = Number(commissionPending._sum.amount ?? 0);
  const outstandingLines = [
    { key: 'overdue_fixed', label: 'Salaries and recurring bills past their due date, unpaid', amount: r2(overdueFixed) },
    { key: 'one_time', label: 'One-time expenses due', amount: r2(oneTime) },
    { key: 'commission_approved', label: 'Commission approved, not paid out', amount: r2(commissionApproved) },
    {
      key: 'commission_pending',
      label: 'Commission earned, not yet approved (active employees)',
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
    reserve: { months: reserveMonths, until: reserveUntil, total: upcomingReserve },
    outstanding: { lines: outstandingLines, total: outstandingPayables },
    additionalReserve: config.additionalReserve,
    capacity,
  };
}
