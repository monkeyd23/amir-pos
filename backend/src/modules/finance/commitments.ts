/**
 * KAN-12: the monthly fixed expense commitment, computed live.
 *
 * Fixed commitment = every employee's salary in force for the month (joining
 * and leaving dates respected) + every recurring expense in its period. It is
 * read straight from the configuration tables on every request, never from a
 * stored total, so adding an employee or revising the rent moves it at once and
 * nothing can leave it stale (the same reasoning as the dashboard, §7d).
 *
 * Commitment is not payment. What was actually paid comes from the payables
 * the commitments are materialised into (`salary-payables.ts`, recurring
 * expenses in `payables/service.ts`), and is reported next to it.
 *
 * Commissions are variable, not fixed: they are read here from the existing
 * Commission rows for visibility only, never computed or written.
 */
import {
  NetSalary,
  SalaryCommitment,
  netSalary,
  recurringAmountFor,
  recurringDueDate,
  salaryCommitment,
  salaryDueDate,
} from '@clothing-erp/shared';
import prisma from '../../config/database';
import { fullName } from '../../utils/helpers';
import { Ym, istThisMonth, monthBounds, ymdOf } from '../../utils/ist';

const r2 = (n: number): number => Math.round(n * 100) / 100;

export const SALARY_PAYABLE_PREFIX = 'salary';
export const salaryDedupeKey = (userId: number, month: string) => `${SALARY_PAYABLE_PREFIX}:${userId}:${month}`;
export const recurringDedupeKey = (recurringExpenseId: number, month: string) =>
  `recurring-expense:${recurringExpenseId}:${month}`;

/** Everything about an employee the salary arithmetic needs. */
export const SALARY_EMPLOYEE_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  role: true,
  branchId: true,
  isActive: true,
  joiningDate: true,
  leavingDate: true,
  salaryRevisions: {
    select: { effectiveMonth: true, salaryType: true, monthlySalary: true, perDayRate: true },
    orderBy: { effectiveMonth: 'asc' as const },
  },
} as const;

export interface SalaryEmployee {
  id: number;
  firstName: string;
  lastName: string | null;
  role: string;
  branchId: number;
  isActive: boolean;
  joiningDate: Date | null;
  leavingDate: Date | null;
  salaryRevisions: Array<{ effectiveMonth: string; salaryType: any; monthlySalary: any; perDayRate: any }>;
}

/**
 * The commitment one employee carries in `month`. Switching someone off
 * stamps their last working day (`leavingDate`), so they count up to that day
 * and never after: the month they leave is pro-rated as a final settlement.
 * An employee switched off before that stamp existed has no date to pro-rate
 * to and is treated as gone, so an inactive person never inflates the floor.
 */
export function employeeCommitment(employee: SalaryEmployee, month: Ym): SalaryCommitment | null {
  if (!employee.isActive && !employee.leavingDate) return null;
  const result = salaryCommitment({
    month,
    revisions: employee.salaryRevisions,
    joiningDate: employee.joiningDate ? ymdOf(employee.joiningDate) : null,
    leavingDate: employee.leavingDate ? ymdOf(employee.leavingDate) : null,
  });
  if (!result || result.employedDays === 0) return null;
  return result;
}

export interface SalaryLine extends SalaryCommitment, NetSalary {
  userId: number;
  name: string;
  role: string;
  isActive: boolean;
  leavingDate: string | null;
  adjustmentCount: number;
  /** Paid so far against this month's salary payable, if one exists. */
  paid: number;
  payableId: number | null;
  /** The old payroll already settled this month: its figure stands. */
  legacyPayroll: boolean;
  /** When it falls due: the payable's own date, else the 5th of the next month. */
  dueDate: string;
}

export interface RecurringLine {
  id: number;
  title: string;
  category: string | null;
  /** The committed amount (the revision in force). */
  amount: number;
  /** This month's bill when one has been raised (the owner may have edited it). */
  billed: number | null;
  paid: number;
  payableId: number | null;
  /** When it falls due: the payable's own date, else from the expense's due day. */
  dueDate: string | null;
  dueNextMonth: boolean;
  /** This month's entry was cancelled in Expenses: nothing is owed for it. */
  cancelled: boolean;
}

export interface MonthCommitments {
  month: Ym;
  salaries: SalaryLine[];
  recurring: RecurringLine[];
  totals: {
    /** Configured salaries, before adjustments. */
    salaryCommitment: number;
    /** After the month's additions and deductions. */
    salaryNetPayable: number;
    /** Each recurring expense at this month's bill, else its configured amount. */
    recurring: number;
    /** Salaries (configured) + recurring: what the floor price recovers. */
    fixedCommitment: number;
    /** Salaries (net payable) + recurring. */
    fixedAdjusted: number;
    /** Paid so far against this month's fixed commitments. */
    fixedPaid: number;
  };
}

/**
 * The fixed commitments of one month for one branch, with what has been paid
 * against each. Reads 5 small tables; no payable is created here.
 */
export async function monthCommitments(month: Ym, branchId: number): Promise<MonthCommitments> {
  const { start, end } = monthBounds(month);
  const [employees, adjustments, recurring, payables, legacy] = await Promise.all([
    prisma.user.findMany({ where: { branchId }, select: SALARY_EMPLOYEE_SELECT, orderBy: { firstName: 'asc' } }),
    prisma.salaryAdjustment.findMany({
      where: { date: { gte: start, lt: end }, user: { branchId } },
      select: { userId: true, kind: true, amount: true },
    }),
    prisma.recurringExpense.findMany({
      where: { branchId },
      include: { revisions: true, category: { select: { name: true } } },
      orderBy: { title: 'asc' },
    }),
    prisma.payable.findMany({
      where: { branchId, periodMonth: month, source: { in: ['payroll', 'recurring_expense'] } },
      select: {
        id: true,
        source: true,
        userId: true,
        sourceRefId: true,
        sourceRefType: true,
        amount: true,
        paidAmount: true,
        dueDate: true,
        status: true,
      },
    }),
    prisma.salaryPeriod.findMany({
      where: { month, status: { in: ['finalised', 'paid'] } },
      select: { userId: true, netAmount: true },
    }),
  ]);

  const legacyByUser = new Map(legacy.map((l) => [l.userId, Number(l.netAmount)]));
  // One payroll payable per employee-month: the old payroll's (keyed on its
  // salary period) or the one raised here, never both (see salary-payables.ts).
  const salaryPayableByUser = new Map<number, (typeof payables)[number]>();
  const recurringPayableById = new Map<number, (typeof payables)[number]>();
  const cancelledRecurring = new Set<number>();
  for (const p of payables) {
    if (p.status === 'void') {
      if (p.source === 'recurring_expense' && p.sourceRefId != null) cancelledRecurring.add(p.sourceRefId);
      continue;
    }
    if (p.source === 'payroll' && p.userId != null) salaryPayableByUser.set(p.userId, p);
    if (p.source === 'recurring_expense' && p.sourceRefType === 'recurring_expense' && p.sourceRefId != null) {
      recurringPayableById.set(p.sourceRefId, p);
    }
  }

  const salaries: SalaryLine[] = [];
  for (const e of employees as SalaryEmployee[]) {
    const commitment = employeeCommitment(e, month);
    if (!commitment) continue;
    const own = adjustments.filter((a) => a.userId === e.id);
    const net = netSalary(commitment.commitment, own as any);
    const payable = salaryPayableByUser.get(e.id);
    const legacyNet = legacyByUser.get(e.id);
    salaries.push({
      ...commitment,
      ...net,
      // A month the old payroll finalised keeps the figure it settled on.
      ...(legacyNet != null ? { netPayable: legacyNet } : {}),
      userId: e.id,
      name: fullName(e),
      role: e.role,
      isActive: e.isActive,
      leavingDate: e.leavingDate ? ymdOf(e.leavingDate) : null,
      adjustmentCount: own.length,
      paid: payable ? Number(payable.paidAmount) : 0,
      payableId: payable?.id ?? null,
      legacyPayroll: legacyNet != null,
      dueDate: payable?.dueDate ? ymdOf(payable.dueDate) : salaryDueDate(month),
    });
  }

  const recurringLines: RecurringLine[] = [];
  for (const r of recurring) {
    const amount = recurringAmountFor(r as any, month);
    if (amount == null) continue;
    const payable = recurringPayableById.get(r.id);
    recurringLines.push({
      id: r.id,
      title: r.title,
      category: r.category?.name ?? null,
      amount,
      billed: payable ? Number(payable.amount) : null,
      paid: payable ? Number(payable.paidAmount) : 0,
      payableId: payable?.id ?? null,
      dueDate: payable?.dueDate ? ymdOf(payable.dueDate) : recurringDueDate(r, month),
      dueNextMonth: r.dueNextMonth,
      cancelled: !payable && cancelledRecurring.has(r.id),
    });
  }

  const sum = (xs: number[]) => r2(xs.reduce((a, b) => a + b, 0));
  const salaryCommitmentTotal = sum(salaries.map((s) => s.commitment));
  const salaryNet = sum(salaries.map((s) => s.netPayable));
  // The month's bill is what the month costs: an owner who corrects this
  // month's electricity in Expenses moves the commitment (and the floor) too.
  const recurringTotal = sum(recurringLines.map((r) => r.billed ?? r.amount));
  return {
    month,
    salaries,
    recurring: recurringLines,
    totals: {
      salaryCommitment: salaryCommitmentTotal,
      salaryNetPayable: salaryNet,
      recurring: recurringTotal,
      fixedCommitment: r2(salaryCommitmentTotal + recurringTotal),
      fixedAdjusted: r2(salaryNet + recurringTotal),
      fixedPaid: r2(sum(salaries.map((s) => s.paid)) + sum(recurringLines.map((r) => r.paid))),
    },
  };
}

/** The current month's fixed commitment: what the floor price recovers. */
export async function currentFixedCommitment(branchId: number): Promise<number> {
  return (await monthCommitments(istThisMonth(), branchId)).totals.fixedCommitment;
}

/**
 * Commissions for the month, straight off the existing Commission rows (by the
 * pay period they were calculated for). Read-only: the commission module
 * stays the only place they are calculated or paid. Active employees only:
 * someone who has left counts nowhere in the month's figures.
 */
export async function monthCommissions(month: Ym, branchId: number) {
  const { start, end } = monthBounds(month);
  const rows = await prisma.commission.groupBy({
    by: ['status'],
    where: { payPeriodStart: { gte: start, lt: end }, user: { branchId, isActive: true } },
    _sum: { amount: true },
    _count: { _all: true },
  });
  const pick = (status: string) => rows.find((r) => r.status === status);
  const pending = Number(pick('pending')?._sum.amount ?? 0);
  const paid = Number(pick('paid')?._sum.amount ?? 0);
  return {
    earned: r2(pending + paid),
    approved: r2(paid),
    pending: r2(pending),
    count: rows.reduce((n, r) => n + r._count._all, 0),
  };
}
