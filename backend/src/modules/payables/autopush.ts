/**
 * §6 auto-push: commission raises its own ledger rows. (Salaries used to be
 * pushed here by the payroll run; KAN-12 retired payroll and salary payables
 * now come from `finance/salary-payables.ts`.)
 *
 * Nothing in here opens a connection of its own. Every function takes the
 * caller's `tx`, so the Payable and the Commission rows are written in ONE
 * transaction. Amounts are COPIED onto the payable, never referenced.
 */
import { Ym, dateOnly, daysInMonth, monthLabel } from '../../utils/ist';
import { dedupeKeys, r2, statusFor } from './service';

/** The one system category payroll and commission both post to (§4.1). */
export const SALARY_CATEGORY = 'Salaries';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Salaries and commission for a month fall due on its last IST day. */
const monthEnd = (month: Ym): Date => dateOnly(`${month}-${pad2(daysInMonth(month))}`);

/**
 * Resolve the system "Salaries" category, creating it if the store never had
 * one. Never throws: a missing category must not block a payout, and
 * Payable.categoryId is nullable by design.
 */
export async function salaryCategoryId(tx: any): Promise<number | null> {
  const bySystem = await tx.expenseCategory.findFirst({
    where: { isSystem: true, name: { equals: SALARY_CATEGORY, mode: 'insensitive' } },
  });
  if (bySystem?.id) return bySystem.id;

  const byName = await tx.expenseCategory.findFirst({
    where: { name: { equals: SALARY_CATEGORY, mode: 'insensitive' } },
  });
  if (byName?.id) return byName.id;

  try {
    const created = await tx.expenseCategory.create({
      data: {
        name: SALARY_CATEGORY,
        isSystem: true,
        isRecurring: false,
        isActive: true,
        sortOrder: 0,
      },
    });
    return created?.id ?? null;
  } catch {
    // Lost a race, or the name is taken by something we can't see. Post the
    // payable uncategorised rather than refusing to pay anyone.
    return null;
  }
}

// ─── Commission (D3) ─────────────────────────────────────────────────────

export interface CommissionBatch {
  userId: number;
  month: Ym;
  /** The batch total — ADDED to any existing payable for this employee-month. */
  amount: number;
  branchId: number;
  name: string;
  createdBy: number;
}

/**
 * One payable per (employee, month), keyed `commission:{userId}:{month}`.
 *
 * Commission is paid in batches — "pay 01–05 Aug", then "pay 06–12 Aug" — and
 * both batches belong to the same monthly liability. So a second batch ADDS to
 * the existing row's amount instead of creating a duplicate, and the status is
 * re-derived from the new total against what has actually been paid: a row that
 * was `paid` drops back to `part_paid` when more commission lands on it.
 *
 * Find-then-update rather than `upsert`, because the new amount depends on the
 * old one. Safe under the caller's transaction; the unique dedupeKey is the
 * backstop.
 */
export async function pushCommissionPayable(tx: any, batch: CommissionBatch) {
  const dedupeKey = dedupeKeys.commission(batch.userId, batch.month);
  const title = `Commission – ${batch.name} – ${monthLabel(batch.month)}`;
  const existing = await tx.payable.findUnique({ where: { dedupeKey } });

  if (existing?.id) {
    const total = r2(Number(existing.amount ?? 0) + r2(batch.amount));
    const paid = r2(Number(existing.paidAmount ?? 0));
    return tx.payable.update({
      where: { id: existing.id },
      data: { title, amount: total, status: statusFor(total, paid) },
    });
  }

  const amount = r2(batch.amount);
  return tx.payable.create({
    data: {
      branchId: batch.branchId,
      source: 'commission',
      categoryId: await salaryCategoryId(tx),
      userId: batch.userId,
      periodMonth: batch.month,
      title,
      amount,
      dueDate: monthEnd(batch.month),
      status: statusFor(amount, 0),
      isSystem: true,
      sourceRefType: 'commission_batch',
      dedupeKey,
      createdBy: batch.createdBy,
    },
  });
}
