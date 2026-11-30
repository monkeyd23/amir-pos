/**
 * KAN-12: an employee's salary, its revisions, and the manual dated
 * adjustments that replace attendance and payroll runs.
 *
 * - A salary is configured once and kept until changed. A change is a
 *   SalaryRevision effective from a month, so it moves that month and later
 *   ones and never rewrites an earlier month. Only the first salary an
 *   employee gets may start in the past (their joining month); after that a
 *   revision starts this month or later.
 * - An adjustment is an addition or a deduction on a date, with an amount the
 *   owner types and a reason. Nothing is ever deducted automatically: Paid
 *   Leave is recorded at whatever amount is entered, normally zero.
 * - Every write re-syncs the employee's unpaid salary payables in the same
 *   transaction (`finance/salary-payables.ts`), so Expenses always shows the
 *   current net payable.
 */
import { SALARY_ADJUSTMENT_REASONS, SalaryTypeValue, inForce } from '@clothing-erp/shared';
import prisma from '../../config/database';
import { AppError } from '../../middleware/errorHandler';
import { recordAudit } from '../../services/audit';
import { Ym, dateOnly, istThisMonth, monthBounds, monthOf, ymdOf } from '../../utils/ist';
import { monthCommitments } from '../finance/commitments';
import { assertMonthOpen, resyncEmployeeSalary } from '../finance/salary-payables';

export interface SalaryInput {
  salaryType: SalaryTypeValue;
  monthlySalary?: number | null;
  perDayRate?: number | null;
}

const money = (v: unknown): number | null => (v == null || v === '' ? null : Math.round(Number(v) * 100) / 100);

/** The salary fields a revision needs, validated against its type. */
export function normaliseSalary(input: SalaryInput) {
  const monthlySalary = money(input.monthlySalary);
  const perDayRate = money(input.perDayRate);
  if (input.salaryType === 'fixed_monthly' && !(monthlySalary != null && monthlySalary > 0)) {
    throw new AppError('Enter the fixed monthly salary', 400);
  }
  if (input.salaryType === 'daily_wage' && !(perDayRate != null && perDayRate > 0)) {
    throw new AppError('Enter the per-day salary rate', 400);
  }
  return {
    salaryType: input.salaryType,
    monthlySalary: input.salaryType === 'fixed_monthly' ? monthlySalary : null,
    perDayRate,
  };
}

const sameSalary = (a: any, b: ReturnType<typeof normaliseSalary>) =>
  a &&
  a.salaryType === b.salaryType &&
  money(a.monthlySalary) === b.monthlySalary &&
  money(a.perDayRate) === b.perDayRate;

/** Copy the revision in force this month onto the user row, for display. */
async function mirrorCurrentSalary(tx: any, userId: number) {
  const revisions = await tx.salaryRevision.findMany({ where: { userId } });
  const current = inForce<any>(revisions, istThisMonth()) ?? null;
  if (!current) return;
  await tx.user.update({
    where: { id: userId },
    data: { salaryType: current.salaryType, monthlySalary: current.monthlySalary, perDayRate: current.perDayRate },
  });
}

/**
 * Record a salary from `effectiveMonth` on. A no-op when it matches what is
 * already in force for that month. Runs on the caller's transaction.
 */
export async function reviseSalary(
  tx: any,
  userId: number,
  input: SalaryInput,
  effectiveMonth: Ym | null | undefined,
  actor: { userId: number; branchId?: number },
  fallbackMonth: Ym
) {
  const salary = normaliseSalary(input);
  const revisions = await tx.salaryRevision.findMany({ where: { userId }, orderBy: { effectiveMonth: 'asc' } });
  const month = effectiveMonth || (revisions.length ? istThisMonth() : fallbackMonth);

  if (sameSalary(inForce<any>(revisions, month), salary)) return null;
  if (revisions.length && month < istThisMonth()) {
    throw new AppError(
      'A salary change applies from this month or a later one; earlier months keep the salary they had',
      400
    );
  }
  await assertMonthOpen(tx, userId, month);

  const revision = await tx.salaryRevision.upsert({
    where: { userId_effectiveMonth: { userId, effectiveMonth: month } },
    update: { ...salary, createdBy: actor.userId },
    create: { userId, effectiveMonth: month, ...salary, createdBy: actor.userId },
  });
  await mirrorCurrentSalary(tx, userId);
  await recordAudit(tx, {
    action: 'employee.salary_revised',
    entityType: 'user',
    entityId: userId,
    userId: actor.userId,
    branchId: actor.branchId ?? null,
    data: { effectiveMonth: month, ...salary },
  });
  return revision;
}

export async function listRevisions(userId: number) {
  const rows = await prisma.salaryRevision.findMany({ where: { userId }, orderBy: { effectiveMonth: 'desc' } });
  return rows.map((r) => ({
    ...r,
    monthlySalary: r.monthlySalary == null ? null : Number(r.monthlySalary),
    perDayRate: r.perDayRate == null ? null : Number(r.perDayRate),
  }));
}

// ─── Adjustments ─────────────────────────────────────────────────────────

export interface AdjustmentInput {
  date: string;
  kind: 'addition' | 'deduction';
  reason: keyof typeof SALARY_ADJUSTMENT_REASONS;
  amount: number;
  remarks?: string | null;
}

function checkReason(input: AdjustmentInput) {
  const reason = SALARY_ADJUSTMENT_REASONS[input.reason];
  if (!reason || !reason.kinds.includes(input.kind)) {
    throw new AppError(`"${reason?.label ?? input.reason}" cannot be recorded as an ${input.kind}`, 400);
  }
  if (input.reason !== 'paid_leave' && !(Number(input.amount) > 0)) {
    throw new AppError('Enter the amount', 400);
  }
}

const shapeAdjustment = (a: any) => ({ ...a, date: ymdOf(a.date), amount: Number(a.amount) });

async function requireEmployee(userId: number) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, branchId: true, joiningDate: true, leavingDate: true },
  });
  if (!user) throw new AppError('Employee not found', 404);
  return user;
}

function checkDateInEmployment(user: { joiningDate: Date | null; leavingDate: Date | null }, date: string) {
  if (user.joiningDate && date < ymdOf(user.joiningDate)) {
    throw new AppError('That date is before the employee joined', 400);
  }
  if (user.leavingDate && date > ymdOf(user.leavingDate)) {
    throw new AppError('That date is after the employee left', 400);
  }
}

export async function createAdjustment(userId: number, input: AdjustmentInput, actor: { userId: number; branchId?: number }) {
  checkReason(input);
  const user = await requireEmployee(userId);
  checkDateInEmployment(user, input.date);
  return prisma.$transaction(async (tx: any) => {
    await assertMonthOpen(tx, userId, monthOf(input.date));
    const row = await tx.salaryAdjustment.create({
      data: {
        userId,
        date: dateOnly(input.date),
        kind: input.kind,
        reason: input.reason,
        amount: Math.round(Number(input.amount) * 100) / 100,
        remarks: input.remarks || null,
        createdBy: actor.userId,
      },
    });
    await recordAudit(tx, {
      action: 'employee.salary_adjusted',
      entityType: 'salary_adjustment',
      entityId: row.id,
      userId: actor.userId,
      branchId: actor.branchId ?? null,
      data: { employeeId: userId, ...input },
    });
    await resyncEmployeeSalary(tx, userId, actor.userId);
    return shapeAdjustment(row);
  });
}

export async function updateAdjustment(
  userId: number,
  id: number,
  input: AdjustmentInput,
  actor: { userId: number; branchId?: number }
) {
  checkReason(input);
  const user = await requireEmployee(userId);
  checkDateInEmployment(user, input.date);
  return prisma.$transaction(async (tx: any) => {
    const existing = await tx.salaryAdjustment.findUnique({ where: { id } });
    if (!existing || existing.userId !== userId) throw new AppError('Adjustment not found', 404);
    await assertMonthOpen(tx, userId, monthOf(ymdOf(existing.date)));
    await assertMonthOpen(tx, userId, monthOf(input.date));
    const row = await tx.salaryAdjustment.update({
      where: { id },
      data: {
        date: dateOnly(input.date),
        kind: input.kind,
        reason: input.reason,
        amount: Math.round(Number(input.amount) * 100) / 100,
        remarks: input.remarks || null,
      },
    });
    await recordAudit(tx, {
      action: 'employee.salary_adjustment_changed',
      entityType: 'salary_adjustment',
      entityId: id,
      userId: actor.userId,
      branchId: actor.branchId ?? null,
      data: { employeeId: userId, before: shapeAdjustment(existing), after: input },
    });
    await resyncEmployeeSalary(tx, userId, actor.userId);
    return shapeAdjustment(row);
  });
}

export async function deleteAdjustment(userId: number, id: number, actor: { userId: number; branchId?: number }) {
  return prisma.$transaction(async (tx: any) => {
    const existing = await tx.salaryAdjustment.findUnique({ where: { id } });
    if (!existing || existing.userId !== userId) throw new AppError('Adjustment not found', 404);
    await assertMonthOpen(tx, userId, monthOf(ymdOf(existing.date)));
    await tx.salaryAdjustment.delete({ where: { id } });
    await recordAudit(tx, {
      action: 'employee.salary_adjustment_deleted',
      entityType: 'salary_adjustment',
      entityId: id,
      userId: actor.userId,
      branchId: actor.branchId ?? null,
      data: { employeeId: userId, removed: shapeAdjustment(existing) },
    });
    await resyncEmployeeSalary(tx, userId, actor.userId);
    return { id };
  });
}

/**
 * One employee's month: the salary in force, the working down to net payable,
 * every adjustment, and the revision history.
 */
export async function salaryMonth(userId: number, month: Ym) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, firstName: true, lastName: true, branchId: true, joiningDate: true, leavingDate: true, isActive: true },
  });
  if (!user) throw new AppError('Employee not found', 404);
  const { start, end } = monthBounds(month);
  const [commitments, adjustments, revisions] = await Promise.all([
    monthCommitments(month, user.branchId),
    prisma.salaryAdjustment.findMany({
      where: { userId, date: { gte: start, lt: end } },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    }),
    listRevisions(userId),
  ]);
  const line = commitments.salaries.find((s) => s.userId === userId) ?? null;
  let locked: string | null = null;
  try {
    await assertMonthOpen(prisma, userId, month);
  } catch (e: any) {
    locked = e.message;
  }
  return {
    employee: {
      ...user,
      joiningDate: user.joiningDate ? ymdOf(user.joiningDate) : null,
      leavingDate: user.leavingDate ? ymdOf(user.leavingDate) : null,
    },
    month,
    salary: line,
    adjustments: adjustments.map(shapeAdjustment),
    revisions,
    locked,
  };
}

export { resyncEmployeeSalary };
