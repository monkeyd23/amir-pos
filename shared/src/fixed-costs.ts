/**
 * KAN-12: the arithmetic behind fixed costs, salaries, the dynamic floor price
 * and purchasing capacity.
 *
 * Pure functions only. The server uses them to build the monthly commitment,
 * the floor every scan carries and the cash-flow view; the screens use the same
 * functions to show the working, so a figure on screen can never disagree with
 * the one the server stored or graded against.
 *
 * Months are IST calendar months written "YYYY-MM"; dates are "YYYY-MM-DD".
 * Both compare correctly as strings, which is all the date logic here needs.
 */

export type SalaryTypeValue = 'fixed_monthly' | 'daily_wage';
export type SalaryAdjustmentKindValue = 'addition' | 'deduction';
export type SalaryAdjustmentReasonValue =
  | 'absent'
  | 'paid_leave'
  | 'unpaid_leave'
  | 'late_coming'
  | 'penalty'
  | 'benefit'
  | 'incentive'
  | 'other';

/**
 * Reasons offered on each side of an adjustment. Paid leave is on both lists
 * because it is recorded for the record: it costs nothing unless the owner
 * types an amount, and nothing is ever deducted for it automatically.
 */
export const SALARY_ADJUSTMENT_REASONS: Record<
  SalaryAdjustmentReasonValue,
  { label: string; kinds: SalaryAdjustmentKindValue[] }
> = {
  absent: { label: 'Absent', kinds: ['deduction'] },
  paid_leave: { label: 'Paid Leave', kinds: ['deduction', 'addition'] },
  unpaid_leave: { label: 'Unpaid Leave', kinds: ['deduction'] },
  late_coming: { label: 'Late Coming', kinds: ['deduction'] },
  penalty: { label: 'Penalty', kinds: ['deduction'] },
  benefit: { label: 'Additional Benefit', kinds: ['addition'] },
  incentive: { label: 'Incentive', kinds: ['addition'] },
  other: { label: 'Other', kinds: ['deduction', 'addition'] },
};

export const SALARY_ADJUSTMENT_REASON_VALUES = Object.keys(
  SALARY_ADJUSTMENT_REASONS
) as SalaryAdjustmentReasonValue[];

export function salaryAdjustmentReasonLabel(reason: string): string {
  return SALARY_ADJUSTMENT_REASONS[reason as SalaryAdjustmentReasonValue]?.label ?? reason;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

// ─── Months ──────────────────────────────────────────────────────────────

export function daysInYm(month: string): number {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Day `day` of `month`, clamped into short months (a due day of 31 in February is the 28th or 29th). */
export function dayOfMonth(month: string, day: number): string {
  return `${month}-${String(Math.min(Math.max(Math.round(day), 1), daysInYm(month))).padStart(2, '0')}`;
}

// ─── Due dates ───────────────────────────────────────────────────────────

/**
 * Salaries are paid in arrears: a month's salary falls due on the 5th of the
 * following month (November's by 5 December).
 */
export const SALARY_DUE_DAY = 5;

export function salaryDueDate(month: string): string {
  return dayOfMonth(addMonths(month, 1), SALARY_DUE_DAY);
}

/**
 * When a recurring expense's bill for `month` falls due: its due day in the
 * same month, or in the following one when it is paid in arrears (rent for
 * November by 5 December). Null when it has no due day.
 */
export function recurringDueDate(
  recurring: { dueDay?: number | null; dueNextMonth?: boolean | null },
  month: string
): string | null {
  if (!recurring.dueDay) return null;
  return dayOfMonth(recurring.dueNextMonth ? addMonths(month, 1) : month, recurring.dueDay);
}

/** The latest entry whose effectiveMonth is on or before `month`, or null. */
export function inForce<T extends { effectiveMonth: string }>(entries: T[], month: string): T | null {
  let best: T | null = null;
  for (const e of entries) {
    if (e.effectiveMonth <= month && (!best || e.effectiveMonth > best.effectiveMonth)) best = e;
  }
  return best;
}

// ─── Salary ──────────────────────────────────────────────────────────────

export interface SalaryRevisionLike {
  effectiveMonth: string;
  salaryType: SalaryTypeValue;
  monthlySalary?: number | string | null;
  perDayRate?: number | string | null;
}

/**
 * Calendar days of `month` the employee was on the books: from the joining
 * date to the leaving date, both inclusive. No joining date means employed
 * since before the month; no leaving date means still employed.
 */
export function employedDays(month: string, joiningDate?: string | null, leavingDate?: string | null): number {
  const total = daysInYm(month);
  const first = `${month}-01`;
  const last = `${month}-${String(total).padStart(2, '0')}`;
  const from = joiningDate && joiningDate > first ? joiningDate : first;
  const to = leavingDate && leavingDate < last ? leavingDate : last;
  if (from > to) return 0;
  return Number(to.slice(8, 10)) - Number(from.slice(8, 10)) + 1;
}

export interface SalaryCommitment {
  salaryType: SalaryTypeValue;
  /** The configured monthly salary, or the per-day rate for a daily wage. */
  rate: number;
  employedDays: number;
  daysInMonth: number;
  /** What the month commits the shop to before any adjustment. */
  commitment: number;
}

/**
 * The salary a month commits the shop to.
 *
 * Fixed monthly: the full salary for a full month, pro-rated by calendar days
 * in a month the employee joined or left. Per-day: the rate for every day on
 * the books; days not worked are recorded as deductions, by hand, like any
 * other absence. Null when no salary is in force for the month.
 */
export function salaryCommitment(input: {
  month: string;
  revisions: SalaryRevisionLike[];
  joiningDate?: string | null;
  leavingDate?: string | null;
}): SalaryCommitment | null {
  const revision = inForce(input.revisions, input.month);
  if (!revision) return null;
  const days = employedDays(input.month, input.joiningDate, input.leavingDate);
  const total = daysInYm(input.month);
  if (revision.salaryType === 'daily_wage') {
    const rate = num(revision.perDayRate);
    return { salaryType: 'daily_wage', rate, employedDays: days, daysInMonth: total, commitment: round2(rate * days) };
  }
  const rate = num(revision.monthlySalary);
  const commitment = days >= total ? rate : round2((rate * days) / total);
  return { salaryType: 'fixed_monthly', rate, employedDays: days, daysInMonth: total, commitment };
}

export interface SalaryAdjustmentLike {
  kind: SalaryAdjustmentKindValue;
  amount: number | string;
}

export interface NetSalary {
  additions: number;
  deductions: number;
  /** Commitment + additions − deductions, never below zero. */
  netPayable: number;
  /** Deductions beyond what the month pays; shown, never carried forward. */
  unrecovered: number;
}

/** Net Fixed Salary Payable = configured salary + additions − deductions. */
export function netSalary(commitment: number, adjustments: SalaryAdjustmentLike[]): NetSalary {
  let additions = 0;
  let deductions = 0;
  for (const a of adjustments) {
    if (a.kind === 'addition') additions += num(a.amount);
    else deductions += num(a.amount);
  }
  const raw = round2(commitment + additions - deductions);
  return {
    additions: round2(additions),
    deductions: round2(deductions),
    netPayable: Math.max(0, raw),
    unrecovered: raw < 0 ? round2(-raw) : 0,
  };
}

// ─── Recurring expenses ──────────────────────────────────────────────────

export interface RecurringRevisionLike {
  effectiveMonth: string;
  amount: number | string;
}

/** What a recurring expense commits for `month`, or null outside its period. */
export function recurringAmountFor(
  recurring: { startMonth: string; endMonth?: string | null; revisions: RecurringRevisionLike[] },
  month: string
): number | null {
  if (month < recurring.startMonth) return null;
  if (recurring.endMonth && month > recurring.endMonth) return null;
  const revision = inForce(recurring.revisions, month);
  return revision ? round2(num(revision.amount)) : null;
}

// ─── Dynamic floor price ─────────────────────────────────────────────────

export const FLOOR_PRICE_SETTING = 'floorPriceConfig';
export const CASH_FLOW_SETTING = 'cashFlowConfig';

export interface FloorPriceConfig {
  /** Articles the shop expects to sell in a month. Null = use the last 30 days' actual. */
  expectedMonthlyArticles: number | null;
  /** Packaging, card charges and the like, per article sold (₹). */
  variableCostPerArticle: number;
}

export const DEFAULT_FLOOR_PRICE_CONFIG: FloorPriceConfig = {
  expectedMonthlyArticles: null,
  variableCostPerArticle: 0,
};

export function normaliseFloorPriceConfig(value: unknown): FloorPriceConfig {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const expected = Number(v['expectedMonthlyArticles']);
  const variable = Number(v['variableCostPerArticle']);
  return {
    expectedMonthlyArticles:
      v['expectedMonthlyArticles'] != null && Number.isFinite(expected) && expected >= 1
        ? Math.round(expected)
        : null,
    variableCostPerArticle: Number.isFinite(variable) && variable >= 0 ? round2(variable) : 0,
  };
}

/** What every article must carry on top of its landing cost this month. */
export interface FloorRecovery {
  monthlyFixedExpenses: number;
  expectedMonthlyArticles: number;
  /** Where the article count came from: the owner's figure or the last 30 days. */
  articlesSource: 'configured' | 'last_30_days';
  recoveryPerArticle: number;
  variableCostPerArticle: number;
}

/**
 * Fixed Expense Recovery Per Article = monthly fixed expenses ÷ expected
 * monthly articles sold. Zero when no article count is known at all, so the
 * floor falls back to landing cost plus variable cost rather than to infinity.
 */
export function floorRecovery(input: {
  monthlyFixedExpenses: number;
  config: FloorPriceConfig;
  articlesSoldLast30Days: number;
}): FloorRecovery {
  const configured = input.config.expectedMonthlyArticles;
  const articles = configured ?? Math.max(0, Math.round(input.articlesSoldLast30Days));
  const fixed = round2(input.monthlyFixedExpenses);
  return {
    monthlyFixedExpenses: fixed,
    expectedMonthlyArticles: articles,
    articlesSource: configured != null ? 'configured' : 'last_30_days',
    recoveryPerArticle: articles > 0 ? round2(fixed / articles) : 0,
    variableCostPerArticle: input.config.variableCostPerArticle,
  };
}

/** What a floor adds to the landing cost, per article. */
export function floorAddOn(recovery: Pick<FloorRecovery, 'recoveryPerArticle' | 'variableCostPerArticle'>): number {
  return round2(recovery.recoveryPerArticle + recovery.variableCostPerArticle);
}

/**
 * CEIL_TO_5(landing + add-on), worked in whole paise so a stray float tail
 * never pushes an exact multiple of ₹5 up to the next one. Null when there is
 * no usable landing cost.
 */
export function floorPrice(landingCost: number | null | undefined, addOnPerArticle: number): number | null {
  const landing = Number(landingCost);
  if (!Number.isFinite(landing) || landing <= 0) return null;
  const addOn = Number.isFinite(addOnPerArticle) && addOnPerArticle > 0 ? addOnPerArticle : 0;
  const paise = Math.round(landing * 100) + Math.round(addOn * 100);
  return Math.ceil(paise / 500) * 5;
}

// ─── Purchasing capacity ─────────────────────────────────────────────────

export interface CashFlowConfig {
  /** Money the owner always wants kept back (₹). */
  additionalReserve: number;
  /** Months of fixed commitments to hold back beyond the rest of this month. */
  reserveMonthsAhead: number;
}

export const DEFAULT_CASH_FLOW_CONFIG: CashFlowConfig = { additionalReserve: 0, reserveMonthsAhead: 1 };
export const MAX_RESERVE_MONTHS_AHEAD = 3;

export function normaliseCashFlowConfig(value: unknown): CashFlowConfig {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const reserve = Number(v['additionalReserve']);
  const months = Number(v['reserveMonthsAhead']);
  return {
    additionalReserve: Number.isFinite(reserve) && reserve >= 0 ? round2(reserve) : 0,
    reserveMonthsAhead:
      v['reserveMonthsAhead'] != null && Number.isInteger(months) && months >= 0 && months <= MAX_RESERVE_MONTHS_AHEAD
        ? months
        : DEFAULT_CASH_FLOW_CONFIG.reserveMonthsAhead,
  };
}

/**
 * Available Purchasing Capacity = Total Available Cash − Upcoming Expense
 * Reserve − Outstanding Payables − Additional Cash Reserve. Negative when the
 * cash on hand does not cover what is already owed: shown as a shortfall.
 */
export function purchasingCapacity(input: {
  cashInHand: number;
  cashInBank: number;
  upcomingReserve: number;
  outstandingPayables: number;
  additionalReserve: number;
}): { totalCash: number; capacity: number } {
  const totalCash = round2(input.cashInHand + input.cashInBank);
  return {
    totalCash,
    capacity: round2(totalCash - input.upcomingReserve - input.outstandingPayables - input.additionalReserve),
  };
}

/**
 * KAN-22: the shop prices an article so its usual 10% discount still lands on
 * the floor. Suggested MRP = Floor Sale Price ÷ 0.90, rounded UP to the whole
 * rupee, so 10% off the MRP never comes out below the floor (₹1,200 floor →
 * ₹1,333.33 → ₹1,334). Guidance only: nothing fills a price in from it.
 */
export const STANDARD_DISCOUNT_PCT = 10;

export function suggestedMrp(floorSalePrice: number | null | undefined): number | null {
  const floor = Number(floorSalePrice);
  if (!Number.isFinite(floor) || floor <= 0) return null;
  // Whole paise first, so an exact division (1,350 → 1,500) is not pushed up a rupee.
  const paise = Math.round((Math.round(floor * 100) * 100) / (100 - STANDARD_DISCOUNT_PCT));
  return Math.ceil(paise / 100);
}
