/**
 * KAN-12: recurring expenses (rent, software, utilities, shop sundries).
 *
 * Configured once and carried into every month of their period. The amount
 * lives in revisions: a revision applies from its effective month until the
 * next one, so changing the rent from December leaves November's figure as it
 * was. Each month is materialised as one pending payable when Expenses opens
 * it (`payables/service.ts` → ensureMonth); a revision re-prices the months
 * already materialised from its effective month on, unless money has been paid
 * against them, in which case the paid figure stands.
 */
import { recurringAmountFor, recurringDueDate } from '@clothing-erp/shared';
import prisma from '../../config/database';
import { AppError } from '../../middleware/errorHandler';
import { recordAudit } from '../../services/audit';
import { Ym, dateOnly, istThisMonth, monthLabel } from '../../utils/ist';
import { recurringDedupeKey } from './commitments';

const EPSILON = 0.005;
const r2 = (n: number): number => Math.round(n * 100) / 100;

export interface RecurringInput {
  title: string;
  categoryId?: number | null;
  description?: string | null;
  dueDay?: number | null;
  dueNextMonth?: boolean;
  startMonth: Ym;
  endMonth?: Ym | null;
  amount: number;
}

export interface RecurringUpdate {
  title?: string;
  categoryId?: number | null;
  description?: string | null;
  dueDay?: number | null;
  dueNextMonth?: boolean;
  endMonth?: Ym | null;
}

interface Actor {
  userId: number;
  branchId: number;
}

const include = {
  revisions: { orderBy: { effectiveMonth: 'asc' as const } },
  category: { select: { id: true, name: true } },
};

function shape(r: any) {
  const month = istThisMonth();
  return {
    ...r,
    revisions: r.revisions.map((v: any) => ({ ...v, amount: Number(v.amount) })),
    currentAmount: recurringAmountFor(r, month),
    active: !r.endMonth || r.endMonth >= month,
  };
}

async function checkCategory(categoryId?: number | null) {
  if (!categoryId) return;
  const category = await prisma.expenseCategory.findUnique({ where: { id: categoryId } });
  if (!category) throw new AppError('Expense category not found', 404);
  if (category.isSystem) {
    throw new AppError(`"${category.name}" is kept by the system (salaries come from Employees)`, 409);
  }
}

export async function listRecurring(branchId: number) {
  const rows = await prisma.recurringExpense.findMany({ where: { branchId }, include, orderBy: { title: 'asc' } });
  return rows.map(shape);
}

export async function getRecurring(id: number, branchId: number) {
  const row = await prisma.recurringExpense.findUnique({ where: { id }, include });
  if (!row || row.branchId !== branchId) throw new AppError('Recurring expense not found', 404);
  const payables = await prisma.payable.findMany({
    where: { sourceRefType: 'recurring_expense', sourceRefId: id },
    select: { id: true, periodMonth: true, amount: true, paidAmount: true, status: true },
    orderBy: { periodMonth: 'desc' },
  });
  return {
    ...shape(row),
    months: payables.map((p) => ({ ...p, amount: Number(p.amount), paidAmount: Number(p.paidAmount) })),
  };
}

export async function createRecurring(input: RecurringInput, actor: Actor) {
  await checkCategory(input.categoryId);
  if (input.endMonth && input.endMonth < input.startMonth) {
    throw new AppError('The last month cannot be before the first month', 400);
  }
  const row = await prisma.$transaction(async (tx: any) => {
    const created = await tx.recurringExpense.create({
      data: {
        branchId: actor.branchId,
        categoryId: input.categoryId ?? null,
        title: input.title,
        description: input.description || null,
        dueDay: input.dueDay ?? null,
        dueNextMonth: input.dueNextMonth ?? false,
        startMonth: input.startMonth,
        endMonth: input.endMonth ?? null,
        createdBy: actor.userId,
        revisions: {
          create: { effectiveMonth: input.startMonth, amount: r2(input.amount), createdBy: actor.userId },
        },
      },
      include,
    });
    await recordAudit(tx, {
      action: 'recurring_expense.created',
      entityType: 'recurring_expense',
      entityId: created.id,
      userId: actor.userId,
      branchId: actor.branchId,
      data: input,
    });
    return created;
  });
  return shape(row);
}

export async function updateRecurring(id: number, input: RecurringUpdate, actor: Actor) {
  const existing = await prisma.recurringExpense.findUnique({ where: { id }, include });
  if (!existing || existing.branchId !== actor.branchId) throw new AppError('Recurring expense not found', 404);
  if (input.categoryId !== undefined) await checkCategory(input.categoryId);
  if (input.endMonth && input.endMonth < existing.startMonth) {
    throw new AppError('The last month cannot be before the first month', 400);
  }
  const row = await prisma.$transaction(async (tx: any) => {
    const updated = await tx.recurringExpense.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(input.description !== undefined ? { description: input.description || null } : {}),
        ...(input.dueDay !== undefined ? { dueDay: input.dueDay } : {}),
        ...(input.dueNextMonth !== undefined ? { dueNextMonth: input.dueNextMonth } : {}),
        ...(input.endMonth !== undefined ? { endMonth: input.endMonth } : {}),
      },
      include,
    });
    await recordAudit(tx, {
      action: 'recurring_expense.updated',
      entityType: 'recurring_expense',
      entityId: id,
      userId: actor.userId,
      branchId: actor.branchId,
      data: input,
    });
    await resyncMonths(tx, updated, existing.startMonth);
    return updated;
  });
  return shape(row);
}

/**
 * Change the amount from `effectiveMonth` on. Revising the same month twice
 * replaces that month's revision; the earlier ones stay as history.
 */
export async function reviseRecurring(id: number, input: { effectiveMonth: Ym; amount: number }, actor: Actor) {
  const existing = await prisma.recurringExpense.findUnique({ where: { id }, include });
  if (!existing || existing.branchId !== actor.branchId) throw new AppError('Recurring expense not found', 404);
  if (input.effectiveMonth < existing.startMonth) {
    throw new AppError(`This expense starts in ${monthLabel(existing.startMonth)}; a change cannot apply before that`, 400);
  }
  if (existing.endMonth && input.effectiveMonth > existing.endMonth) {
    throw new AppError(`This expense ended in ${monthLabel(existing.endMonth)}`, 400);
  }
  const row = await prisma.$transaction(async (tx: any) => {
    await tx.recurringExpenseRevision.upsert({
      where: { recurringExpenseId_effectiveMonth: { recurringExpenseId: id, effectiveMonth: input.effectiveMonth } },
      update: { amount: r2(input.amount), createdBy: actor.userId },
      create: { recurringExpenseId: id, effectiveMonth: input.effectiveMonth, amount: r2(input.amount), createdBy: actor.userId },
    });
    const updated = await tx.recurringExpense.findUnique({ where: { id }, include });
    await recordAudit(tx, {
      action: 'recurring_expense.revised',
      entityType: 'recurring_expense',
      entityId: id,
      userId: actor.userId,
      branchId: actor.branchId,
      data: input,
    });
    await resyncMonths(tx, updated, input.effectiveMonth);
    return updated;
  });
  return shape(row);
}

function dueDateOf(recurring: { dueDay: number | null; dueNextMonth: boolean }, month: Ym): Date | null {
  const due = recurringDueDate(recurring, month);
  return due ? dateOnly(due) : null;
}

/**
 * Re-price the already materialised months from `fromMonth` on. A month with
 * money against it keeps its figure; a month now outside the period is voided
 * if nothing was paid.
 */
async function resyncMonths(tx: any, recurring: any, fromMonth: Ym) {
  const rows = await tx.payable.findMany({
    where: {
      sourceRefType: 'recurring_expense',
      sourceRefId: recurring.id,
      periodMonth: { gte: fromMonth },
      status: { not: 'void' },
    },
  });
  for (const p of rows) {
    if (Number(p.paidAmount) > EPSILON) continue;
    const amount = recurringAmountFor(recurring, p.periodMonth);
    await tx.payable.update({
      where: { id: p.id },
      data:
        amount == null
          ? { status: 'void' }
          : {
              amount,
              title: `${recurring.title} – ${monthLabel(p.periodMonth)}`,
              categoryId: recurring.categoryId,
              dueDate: dueDateOf(recurring, p.periodMonth),
            },
    });
  }
}

/**
 * One pending payable per recurring expense in its period, for `month`.
 * Idempotent and race-free: a single upsert on the dedupe key, and
 * `update: {}` so a row the owner already edited or paid is never reset.
 */
export async function materialiseRecurring(month: Ym, branchId: number, userId: number) {
  const recurring = await prisma.recurringExpense.findMany({ where: { branchId }, include });
  let created = 0;
  for (const r of recurring) {
    const amount = recurringAmountFor(r as any, month);
    if (amount == null) continue;
    const dedupeKey = recurringDedupeKey(r.id, month);
    const before = await prisma.payable.findUnique({ where: { dedupeKey }, select: { id: true } });
    if (before) continue;
    await prisma.payable.upsert({
      where: { dedupeKey },
      update: {},
      create: {
        branchId,
        source: 'recurring_expense',
        categoryId: r.categoryId,
        periodMonth: month,
        title: `${r.title} – ${monthLabel(month)}`,
        description: r.description,
        amount,
        dueDate: dueDateOf(r, month),
        sourceRefType: 'recurring_expense',
        sourceRefId: r.id,
        dedupeKey,
        isSystem: false,
        createdBy: userId,
      },
    });
    created++;
  }
  return created;
}
