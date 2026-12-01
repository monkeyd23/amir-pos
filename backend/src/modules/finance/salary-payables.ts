/**
 * KAN-12: each employee's month of salary as one payable in Expenses.
 *
 * Payroll runs are gone. The salary still has to show up where money owed and
 * money paid live, so for every month from `salaryPayablesFromMonth` on, each
 * employee with a commitment gets one system payable, "Salary – <Name> –
 * <Month>", keyed `salary:{userId}:{month}`. Its amount is the net payable
 * (configured salary ± the month's adjustments) and follows every change to
 * the salary, the dates or the adjustments until money is paid against it.
 * From the first payment on it is frozen: adjustments to that month are
 * refused (`assertMonthOpen`), so the books never move under a payment.
 *
 * It falls due on the 5th of the following month: salaries are paid in
 * arrears (`salaryDueDate`).
 *
 * A month the old payroll already finalised is left alone: it has its own
 * payable keyed on the salary period, and a second one would pay twice.
 */
import prisma from '../../config/database';
import { AppError } from '../../middleware/errorHandler';
import { fullName } from '../../utils/helpers';
import { Ym, dateOnly, istThisMonth, monthBounds, monthLabel } from '../../utils/ist';
import { getSetting } from '../settings/service';
import { salaryCategoryId } from '../payables/autopush';
import { netSalary, salaryDueDate } from '@clothing-erp/shared';
import {
  SALARY_EMPLOYEE_SELECT,
  SalaryEmployee,
  employeeCommitment,
  salaryDedupeKey,
} from './commitments';

const EPSILON = 0.005;
const r2 = (n: number): number => Math.round(n * 100) / 100;

export const SALARY_PAYABLES_FROM_SETTING = 'salaryPayablesFromMonth';

/** The first month salary payables are raised for (set by the KAN-12 migration). */
export async function salaryPayablesFrom(): Promise<Ym> {
  const value = await getSetting<unknown>(SALARY_PAYABLES_FROM_SETTING, null);
  return typeof value === 'string' && /^\d{4}-\d{2}$/.test(value) ? value : istThisMonth();
}

async function netPayableFor(tx: any, employee: SalaryEmployee, month: Ym) {
  const commitment = employeeCommitment(employee, month);
  if (!commitment) return null;
  const { start, end } = monthBounds(month);
  const adjustments = await tx.salaryAdjustment.findMany({
    where: { userId: employee.id, date: { gte: start, lt: end } },
    select: { kind: true, amount: true },
  });
  return netSalary(commitment.commitment, adjustments).netPayable;
}

async function hasLegacyPayroll(tx: any, userId: number, month: Ym): Promise<boolean> {
  const period = await tx.salaryPeriod.findUnique({
    where: { userId_month: { userId, month } },
    select: { status: true },
  });
  return !!period && period.status !== 'open';
}

/**
 * Bring one employee-month's salary payable in line with the configuration.
 * Creates it when `create` is set and the month is due one; otherwise only
 * updates (or voids) a row that already exists. Never touches a row with
 * money against it.
 */
export async function syncSalaryPayable(
  tx: any,
  employee: SalaryEmployee,
  month: Ym,
  opts: { create: boolean; actorId: number }
) {
  const dedupeKey = salaryDedupeKey(employee.id, month);
  const existing = await tx.payable.findUnique({ where: { dedupeKey } });
  if (existing && Number(existing.paidAmount) > EPSILON) return existing;

  const net = await netPayableFor(tx, employee, month);
  if (net == null) {
    // No longer employed that month (a leaving date moved back, say): an
    // unpaid row is cancelled, not left owing.
    if (existing && existing.status !== 'void') {
      return tx.payable.update({ where: { id: existing.id }, data: { status: 'void' } });
    }
    return existing;
  }

  const title = `Salary – ${fullName(employee)} – ${monthLabel(month)}`;
  const amount = r2(net);
  if (existing) {
    return tx.payable.update({
      where: { id: existing.id },
      data: { title, amount, dueDate: dateOnly(salaryDueDate(month)), status: amount > EPSILON ? 'pending' : 'paid' },
    });
  }
  if (!opts.create) return null;
  if (month < (await salaryPayablesFrom()) || month > istThisMonth()) return null;
  if (await hasLegacyPayroll(tx, employee.id, month)) return null;

  return tx.payable.upsert({
    where: { dedupeKey },
    update: {},
    create: {
      branchId: employee.branchId,
      source: 'payroll',
      categoryId: await salaryCategoryId(tx),
      userId: employee.id,
      periodMonth: month,
      title,
      amount,
      dueDate: dateOnly(salaryDueDate(month)),
      status: amount > EPSILON ? 'pending' : 'paid',
      isSystem: true,
      sourceRefType: 'salary_month',
      sourceRefId: employee.id,
      dedupeKey,
      createdBy: opts.actorId,
    },
  });
}

/** Raise (or refresh) every employee's salary payable for `month` in a branch. */
export async function ensureSalaryPayables(month: Ym, branchId: number, actorId: number) {
  const employees = await prisma.user.findMany({ where: { branchId }, select: SALARY_EMPLOYEE_SELECT });
  for (const employee of employees as SalaryEmployee[]) {
    await syncSalaryPayable(prisma, employee, month, { create: true, actorId });
  }
}

/**
 * After a change to one employee's salary, dates or adjustments: refresh every
 * unpaid salary payable they already have, and raise this month's.
 */
export async function resyncEmployeeSalary(tx: any, userId: number, actorId: number) {
  const employee = await tx.user.findUnique({ where: { id: userId }, select: SALARY_EMPLOYEE_SELECT });
  if (!employee) return;
  const rows = await tx.payable.findMany({
    where: { userId, source: 'payroll', sourceRefType: 'salary_month' },
    select: { periodMonth: true },
  });
  const months = new Set<string>(rows.map((r: any) => r.periodMonth).filter(Boolean));
  months.add(istThisMonth());
  for (const month of months) {
    await syncSalaryPayable(tx, employee, month, { create: month === istThisMonth(), actorId });
  }
}

/**
 * A month whose salary has been paid (or settled by the old payroll) is
 * closed to adjustments: the payment was made against the figure as it stood.
 */
export async function assertMonthOpen(tx: any, userId: number, month: Ym) {
  if (await hasLegacyPayroll(tx, userId, month)) {
    throw new AppError(`${monthLabel(month)} was settled under the old payroll and can no longer be adjusted`, 409);
  }
  const payable = await tx.payable.findUnique({
    where: { dedupeKey: salaryDedupeKey(userId, month) },
    select: { paidAmount: true },
  });
  if (payable && Number(payable.paidAmount) > EPSILON) {
    throw new AppError(
      `The ${monthLabel(month)} salary has already been paid, so that month can no longer be adjusted`,
      409
    );
  }
}
