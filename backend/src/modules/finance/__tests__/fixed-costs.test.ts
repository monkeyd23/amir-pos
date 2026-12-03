import {
  addMonths,
  employedDays,
  floorAddOn,
  floorPrice,
  floorRecovery,
  inForce,
  netSalary,
  normaliseCashFlowConfig,
  normaliseFloorPriceConfig,
  purchasingCapacity,
  recurringAmountFor,
  recurringDueDate,
  salaryCommitment,
  salaryDueDate,
} from '@clothing-erp/shared';
import { reserveFor } from '../cash-flow';

/** KAN-12 arithmetic: salaries, recurring expenses, the floor and capacity. */
describe('KAN-12 fixed costs', () => {
  describe('salary', () => {
    const fixed15k = [{ effectiveMonth: '2026-08', salaryType: 'fixed_monthly' as const, monthlySalary: 15000, perDayRate: 500 }];

    it("reproduces the ticket's example: 15,000 + 500 − 200 − 500 = 14,800", () => {
      const c = salaryCommitment({ month: '2026-11', revisions: fixed15k })!;
      expect(c.commitment).toBe(15000);
      const net = netSalary(c.commitment, [
        { kind: 'addition', amount: 500 },
        { kind: 'deduction', amount: '200' },
        { kind: 'deduction', amount: 500 },
      ]);
      expect(net).toEqual({ additions: 500, deductions: 700, netPayable: 14800, unrecovered: 0 });
    });

    it('records paid leave at zero without moving the pay', () => {
      expect(netSalary(15000, [{ kind: 'deduction', amount: 0 }]).netPayable).toBe(15000);
    });

    it('never pays below zero, and names what was not recovered', () => {
      expect(netSalary(1000, [{ kind: 'deduction', amount: 1500 }])).toEqual({
        additions: 0,
        deductions: 1500,
        netPayable: 0,
        unrecovered: 500,
      });
    });

    it('pays the full salary for a full month whatever its length', () => {
      expect(salaryCommitment({ month: '2027-02', revisions: fixed15k })!.commitment).toBe(15000);
      expect(salaryCommitment({ month: '2026-12', revisions: fixed15k })!.commitment).toBe(15000);
    });

    it('pro-rates by calendar days in the joining and leaving months', () => {
      // Joined 16 Nov: 15 of 30 days.
      expect(salaryCommitment({ month: '2026-11', revisions: fixed15k, joiningDate: '2026-11-16' })!.commitment).toBe(7500);
      // Left 15 Dec (inclusive): 15 of 31 days.
      const dec = salaryCommitment({ month: '2026-12', revisions: fixed15k, leavingDate: '2026-12-15' })!;
      expect(dec.employedDays).toBe(15);
      expect(dec.commitment).toBe(7258.06);
      // Nothing after the leaving month.
      expect(salaryCommitment({ month: '2027-01', revisions: fixed15k, leavingDate: '2026-12-15' })!.employedDays).toBe(0);
    });

    it('pays a per-day rate for every day on the books', () => {
      const daily = [{ effectiveMonth: '2026-08', salaryType: 'daily_wage' as const, perDayRate: 600 }];
      expect(salaryCommitment({ month: '2026-11', revisions: daily })!.commitment).toBe(18000);
      expect(salaryCommitment({ month: '2026-11', revisions: daily, joiningDate: '2026-11-21' })!.commitment).toBe(6000);
    });

    it('applies a revision from its month on and leaves earlier months alone', () => {
      const revisions = [...fixed15k, { effectiveMonth: '2026-12', salaryType: 'fixed_monthly' as const, monthlySalary: 18000 }];
      expect(salaryCommitment({ month: '2026-11', revisions })!.commitment).toBe(15000);
      expect(salaryCommitment({ month: '2026-12', revisions })!.commitment).toBe(18000);
      expect(salaryCommitment({ month: '2027-06', revisions })!.commitment).toBe(18000);
    });

    it('has no commitment before the first salary', () => {
      expect(salaryCommitment({ month: '2026-07', revisions: fixed15k })).toBeNull();
    });

    it('counts employed days inclusively and clips to the month', () => {
      expect(employedDays('2026-11', '2026-11-30', null)).toBe(1);
      expect(employedDays('2026-11', '2026-10-01', '2026-12-31')).toBe(30);
      expect(employedDays('2026-11', '2026-12-01', null)).toBe(0);
      expect(employedDays('2026-11', null, '2026-10-31')).toBe(0);
    });
  });

  describe('recurring expenses', () => {
    const rent = {
      startMonth: '2026-08',
      endMonth: null,
      revisions: [
        { effectiveMonth: '2026-08', amount: '20000' },
        { effectiveMonth: '2027-01', amount: 22000 },
      ],
    };

    it('carries forward until revised, then carries the new amount', () => {
      expect(recurringAmountFor(rent, '2026-08')).toBe(20000);
      expect(recurringAmountFor(rent, '2026-12')).toBe(20000);
      expect(recurringAmountFor(rent, '2027-01')).toBe(22000);
      expect(recurringAmountFor(rent, '2028-05')).toBe(22000);
    });

    it('applies only inside its period', () => {
      expect(recurringAmountFor(rent, '2026-07')).toBeNull();
      expect(recurringAmountFor({ ...rent, endMonth: '2026-10' }, '2026-10')).toBe(20000);
      expect(recurringAmountFor({ ...rent, endMonth: '2026-10' }, '2026-11')).toBeNull();
    });

    it('picks the latest revision on or before the month, in any order', () => {
      const shuffled = [
        { effectiveMonth: '2027-01', amount: 3 },
        { effectiveMonth: '2026-08', amount: 1 },
        { effectiveMonth: '2026-10', amount: 2 },
      ];
      expect(inForce(shuffled, '2026-11')!.amount).toBe(2);
      expect(inForce(shuffled, '2026-07')).toBeNull();
    });

    it('falls due in the same month, or the next one when paid in arrears', () => {
      expect(recurringDueDate({ dueDay: 10, dueNextMonth: false }, '2026-11')).toBe('2026-11-10');
      expect(recurringDueDate({ dueDay: 5, dueNextMonth: true }, '2026-11')).toBe('2026-12-05');
      expect(recurringDueDate({ dueDay: 31, dueNextMonth: true }, '2027-01')).toBe('2027-02-28');
      expect(recurringDueDate({ dueDay: null, dueNextMonth: true }, '2026-11')).toBeNull();
    });

    it('makes a month of salary due on the 5th of the next month', () => {
      expect(salaryDueDate('2026-11')).toBe('2026-12-05');
      expect(salaryDueDate('2026-12')).toBe('2027-01-05');
    });

    it('steps months across a year end', () => {
      expect(addMonths('2026-12', 1)).toBe('2027-01');
      expect(addMonths('2026-01', -1)).toBe('2025-12');
    });
  });

  describe('dynamic floor price', () => {
    it('spreads the fixed commitment over the expected articles', () => {
      const r = floorRecovery({
        monthlyFixedExpenses: 80000,
        config: { expectedMonthlyArticles: 400, variableCostPerArticle: 15 },
        articlesSoldLast30Days: 273,
      });
      expect(r.recoveryPerArticle).toBe(200);
      expect(r.articlesSource).toBe('configured');
      expect(floorAddOn(r)).toBe(215);
      // Landing 500 + 200 + 15 = 715 → 715.
      expect(floorPrice(500, floorAddOn(r))).toBe(715);
      // Landing 503 → 718 → 720.
      expect(floorPrice(503, floorAddOn(r))).toBe(720);
    });

    it('raises every floor when a third employee is hired', () => {
      const config = { expectedMonthlyArticles: 400, variableCostPerArticle: 0 };
      const before = floorRecovery({ monthlyFixedExpenses: 60000, config, articlesSoldLast30Days: 0 });
      const after = floorRecovery({ monthlyFixedExpenses: 60000 + 12000, config, articlesSoldLast30Days: 0 });
      expect(before.recoveryPerArticle).toBe(150);
      expect(after.recoveryPerArticle).toBe(180);
      expect(floorPrice(400, floorAddOn(after))! - floorPrice(400, floorAddOn(before))!).toBe(30);
    });

    it("falls back to the last 30 days' actual when no figure is set", () => {
      const r = floorRecovery({
        monthlyFixedExpenses: 79300,
        config: { expectedMonthlyArticles: null, variableCostPerArticle: 0 },
        articlesSoldLast30Days: 273,
      });
      expect(r.articlesSource).toBe('last_30_days');
      expect(r.expectedMonthlyArticles).toBe(273);
      expect(r.recoveryPerArticle).toBe(290.48);
    });

    it('recovers nothing rather than dividing by zero', () => {
      const r = floorRecovery({
        monthlyFixedExpenses: 79300,
        config: { expectedMonthlyArticles: null, variableCostPerArticle: 10 },
        articlesSoldLast30Days: 0,
      });
      expect(r.recoveryPerArticle).toBe(0);
      expect(floorAddOn(r)).toBe(10);
    });

    it('cleans up a stored config', () => {
      expect(normaliseFloorPriceConfig({ expectedMonthlyArticles: '350', variableCostPerArticle: '12.5' })).toEqual({
        expectedMonthlyArticles: 350,
        variableCostPerArticle: 12.5,
      });
      expect(normaliseFloorPriceConfig({ expectedMonthlyArticles: 0, variableCostPerArticle: -1 })).toEqual({
        expectedMonthlyArticles: null,
        variableCostPerArticle: 0,
      });
      expect(normaliseFloorPriceConfig(null)).toEqual({ expectedMonthlyArticles: null, variableCostPerArticle: 0 });
    });
  });

  describe('purchasing capacity', () => {
    it('takes reserve, payables and the extra reserve off total cash', () => {
      expect(
        purchasingCapacity({
          cashInHand: 45000,
          cashInBank: 210000,
          upcomingReserve: 157577.42,
          outstandingPayables: 83767.59,
          additionalReserve: 10000,
        })
      ).toEqual({ totalCash: 255000, capacity: 3654.99 });
    });

    it('goes negative when cash does not cover what is owed', () => {
      expect(
        purchasingCapacity({ cashInHand: 0, cashInBank: 1000, upcomingReserve: 5000, outstandingPayables: 0, additionalReserve: 0 })
          .capacity
      ).toBe(-4000);
    });

    const nov = {
      month: '2026-11',
      salaries: [
        { netPayable: 13300, paid: 0, dueDate: '2026-12-05' },
        { netPayable: 4500, paid: 4500, dueDate: '2026-12-05' },
      ] as any,
      recurring: [
        { amount: 1300, billed: 3000, paid: 0, dueDate: '2026-11-10' },
        { amount: 20000, billed: 20000, paid: 5000, dueDate: '2026-12-05' },
        { amount: 999, billed: null, paid: 0, dueDate: null },
      ] as any,
      totals: {} as any,
    };

    it("keeps last month's salaries and rent in the reserve until the 5th, using the edited bill", () => {
      // 1 December: November's salaries and rent are due 5 December, so upcoming.
      // The utilities bill was due 10 November: overdue, not reserved. A bill
      // with no due day falls due at the end of its month: past as well.
      expect(reserveFor(nov, '2026-12-01', '2027-01-31', '2026-11')).toEqual({
        month: '2026-11',
        salaries: 13300,
        recurring: 15000,
        total: 28300,
        firstDue: '2026-12-05',
        lastDue: '2026-12-05',
      });
      // From 6 December they are overdue and leave the reserve.
      expect(reserveFor(nov, '2026-12-06', '2027-01-31', '2026-11').total).toBe(0);
    });

    it('reserves a bill edited in Expenses at its edited amount', () => {
      expect(reserveFor(nov, '2026-11-01', '2026-12-31', '2026-11').recurring).toBe(3000 + 15000 + 999);
    });

    it('holds nothing back for a month cancelled in Expenses', () => {
      const cancelled = { ...nov, recurring: [{ amount: 20000, billed: null, paid: 0, dueDate: '2026-12-05', cancelled: true }] as any };
      expect(reserveFor(cancelled, '2026-12-01', '2027-01-31', '2026-11').recurring).toBe(0);
    });

    it('ignores salaries of months before salary payables began', () => {
      expect(reserveFor(nov, '2026-12-01', '2027-01-31', '2026-12').salaries).toBe(0);
    });

    it('leaves out what falls due after the reserve window', () => {
      expect(reserveFor(nov, '2026-11-01', '2026-11-30', '2026-11')).toMatchObject({ salaries: 0, recurring: 3000 + 999 });
    });

    it('cleans up a stored config', () => {
      expect(normaliseCashFlowConfig({ additionalReserve: '25000', reserveMonthsAhead: 2 })).toEqual({
        additionalReserve: 25000,
        reserveMonthsAhead: 2,
      });
      expect(normaliseCashFlowConfig({ reserveMonthsAhead: 9 }).reserveMonthsAhead).toBe(1);
      expect(normaliseCashFlowConfig({ reserveMonthsAhead: 0 }).reserveMonthsAhead).toBe(0);
    });
  });
});
