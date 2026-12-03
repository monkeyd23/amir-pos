/**
 * KAN-12: one month on one screen, with commitment, actual expense and
 * payment kept apart.
 *
 * - Commitment: the fixed costs the configuration commits the month to
 *   (`commitments.ts`), salaries shown both as configured and as adjusted.
 * - Actual expense incurred: the month's payables (what was billed), split
 *   into fixed and one-time.
 * - Actual payment made: payments whose date falls in the month, by source.
 * - Commission: variable, read from the commission module, never mixed into
 *   the fixed figures.
 */
import prisma from '../../config/database';
import { Ym, monthBounds } from '../../utils/ist';
import { monthCommissions, monthCommitments } from './commitments';

const r2 = (n: number): number => Math.round(n * 100) / 100;
const IST_OFFSET_MS = 5.5 * 3600_000;

export async function monthOverview(month: Ym, branchId: number) {
  const { start, end } = monthBounds(month);
  const [commitments, commissions, billed, payments] = await Promise.all([
    monthCommitments(month, branchId),
    monthCommissions(month, branchId),
    prisma.payable.groupBy({
      by: ['source'],
      where: { branchId, periodMonth: month, status: { not: 'void' } },
      _sum: { amount: true, paidAmount: true },
      _count: { _all: true },
    }),
    prisma.payablePayment.findMany({
      where: {
        paidAt: { gte: new Date(start.getTime() - IST_OFFSET_MS), lt: new Date(end.getTime() - IST_OFFSET_MS) },
        payable: { branchId, status: { not: 'void' } },
      },
      select: { amount: true, payable: { select: { source: true } } },
    }),
  ]);

  const bySource = (source: string) => billed.find((b) => b.source === source);
  const amountOf = (source: string) => Number(bySource(source)?._sum.amount ?? 0);
  const paidOf = (source: string) => Number(bySource(source)?._sum.paidAmount ?? 0);
  const paidIn = (sources: string[]) =>
    r2(payments.filter((p) => sources.includes(p.payable.source)).reduce((s, p) => s + Number(p.amount), 0));

  return {
    month,
    commitments,
    actual: {
      salaries: { billed: r2(amountOf('payroll')), paid: r2(paidOf('payroll')) },
      recurring: { billed: r2(amountOf('recurring_expense')), paid: r2(paidOf('recurring_expense')) },
      oneTime: {
        billed: r2(amountOf('adhoc_expense')),
        paid: r2(paidOf('adhoc_expense')),
        count: bySource('adhoc_expense')?._count._all ?? 0,
      },
    },
    paymentsMade: {
      fixed: paidIn(['payroll', 'recurring_expense']),
      oneTime: paidIn(['adhoc_expense']),
      commission: paidIn(['commission']),
      total: paidIn(['payroll', 'recurring_expense', 'adhoc_expense', 'commission']),
    },
    commissions,
  };
}
