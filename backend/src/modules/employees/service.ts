import bcrypt from 'bcryptjs';
import prisma from '../../config/database';
import { AppError } from '../../middleware/errorHandler';
import { getPagination, buildPaginationMeta, fullName } from '../../utils/helpers';
import { getSetting } from '../settings/service';
import { Ym, dateOnly, istThisMonth, istToday, monthBounds, monthOf, toIstMonth, toIstYmd, ymdOf } from '../../utils/ist';

const IST_OFFSET_MS = 5.5 * 3600_000;
import { recordAudit } from '../../services/audit';
import { SalaryTypeValue } from '@clothing-erp/shared';
import { num, round2 } from './money';
import { pushCommissionPayable } from '../payables/autopush';
import { resyncEmployeeSalary, reviseSalary } from './salary';

/**
 * D3 — ONE payable per (employee, month), regardless of how the date range was
 * sliced. A range spanning a month boundary therefore yields two batches.
 */
function groupIntoMonthBatches(
  rows: Array<{ id: number; userId: number; amount: any; payPeriodStart: Date }>
) {
  const batches = new Map<
    string,
    { userId: number; month: Ym; ids: number[]; total: number }
  >();
  for (const c of rows) {
    const month = toIstMonth(c.payPeriodStart) as Ym;
    const key = `${c.userId}:${month}`;
    const batch = batches.get(key) ?? { userId: c.userId, month, ids: [], total: 0 };
    batch.ids.push(c.id);
    batch.total = round2(batch.total + num(c.amount));
    batches.set(key, batch);
  }
  return batches;
}

const EMPLOYEE_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  role: true,
  commissionRate: true,
  commissionThreshold: true,
  joiningDate: true,
  leavingDate: true,
  salaryType: true,
  monthlySalary: true,
  perDayRate: true,
  isActive: true,
  branch: { select: { id: true, name: true } },
  createdAt: true,
} as const;

function checkDates(joining?: string | null, leaving?: string | null) {
  if (joining && leaving && leaving < joining) {
    throw new AppError('The leaving date cannot be before the joining date', 400);
  }
}

export class EmployeeService {
  // ─── Employee CRUD ─────────────────────────────────

  /**
   * POS and mobile POS both call this to populate the per-line salesman picker,
   * so a cashier must be able to read it. What a cashier must NOT read is what
   * everyone earns — pay configuration is returned only to owner/manager.
   */
  async list(
    query: { page?: string; limit?: string; search?: string; status?: string },
    viewerRole?: string
  ) {
    const { page, limit, skip } = getPagination(query);
    const where: any = {};

    // Active / inactive tab filter ('active' | 'inactive'; anything else = all).
    if (query.status === 'active') where.isActive = true;
    else if (query.status === 'inactive') where.isActive = false;

    if (query.search) {
      where.OR = [
        { firstName: { contains: query.search, mode: 'insensitive' } },
        { lastName: { contains: query.search, mode: 'insensitive' } },
        { email: { contains: query.search, mode: 'insensitive' } },
        { phone: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [employees, total] = await Promise.all([
      prisma.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          role: true,
          isActive: true,
          branchId: true,
          branch: { select: { id: true, name: true } },
          commissionRate: true,
          commissionThreshold: true,
          joiningDate: true,
          salaryType: true,
          monthlySalary: true,
          perDayRate: true,
          leavingDate: true,
          createdAt: true,
        },
      }),
      prisma.user.count({ where }),
    ]);

    const canSeePay = viewerRole === 'owner' || viewerRole === 'manager';

    const data = employees.map((e) => {
      const row: any = { ...e, status: e.isActive ? 'active' : 'inactive' };
      if (!canSeePay) {
        delete row.commissionRate;
        delete row.commissionThreshold;
        delete row.salaryType;
        delete row.monthlySalary;
        delete row.perDayRate;
        delete row.joiningDate;
        delete row.leavingDate;
      }
      return row;
    });

    return { data, meta: buildPaginationMeta(page, limit, total) };
  }

  async create(
    body: {
      firstName: string;
      lastName?: string | null;
      email?: string | null;
      phone?: string | null;
      role: string;
      branchId?: number;
      commissionRate?: number;
      commissionThreshold?: number;
      password: string;
      // ─── Salary (KAN-12) ───
      joiningDate?: string | null;
      leavingDate?: string | null;
      salaryType?: SalaryTypeValue | null;
      monthlySalary?: number | null;
      perDayRate?: number | null;
      salaryEffectiveMonth?: Ym | null;
    },
    actor: { userId: number; branchId?: number } = { userId: 0 }
  ) {
    // Email is optional; only enforce uniqueness when one is provided.
    if (body.email) {
      const existing = await prisma.user.findUnique({ where: { email: body.email } });
      if (existing) throw new AppError('Email already in use', 400);
    }
    checkDates(body.joiningDate, body.leavingDate);

    // Password is set by whoever creates the account (no shared default).
    const passwordHash = await bcrypt.hash(body.password, 12);

    const id = await prisma.$transaction(async (tx: any) => {
      const user = await tx.user.create({
        data: {
          firstName: body.firstName,
          lastName: body.lastName ?? null,
          email: body.email ?? null,
          phone: body.phone || null,
          role: body.role as any,
          branchId: body.branchId || 1,
          passwordHash,
          commissionRate: body.commissionRate ?? 0,
          commissionThreshold: body.commissionThreshold ?? 0,
          // joiningDate is a @db.Date — store UTC midnight of the IST day.
          joiningDate: body.joiningDate ? dateOnly(body.joiningDate) : null,
          leavingDate: body.leavingDate ? dateOnly(body.leavingDate) : null,
        },
        select: { id: true },
      });
      if (body.salaryType) {
        // The first salary may start in the joining month, even a past one.
        await reviseSalary(
          tx,
          user.id,
          { salaryType: body.salaryType, monthlySalary: body.monthlySalary, perDayRate: body.perDayRate },
          body.salaryEffectiveMonth,
          actor,
          body.joiningDate ? monthOf(body.joiningDate) : istThisMonth()
        );
        await resyncEmployeeSalary(tx, user.id, actor.userId || user.id);
      }
      return user.id;
    });

    return prisma.user.findUnique({ where: { id }, select: EMPLOYEE_SELECT });
  }

  async update(
    id: number,
    body: {
      firstName?: string;
      lastName?: string | null;
      email?: string | null;
      phone?: string | null;
      role?: string;
      branchId?: number;
      commissionRate?: number;
      commissionThreshold?: number;
      isActive?: boolean;
      password?: string | null;
      joiningDate?: string | null;
      leavingDate?: string | null;
      salaryType?: SalaryTypeValue | null;
      monthlySalary?: number | null;
      perDayRate?: number | null;
      salaryEffectiveMonth?: Ym | null;
    },
    actor: { userId: number; branchId?: number } = { userId: 0 }
  ) {
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) throw new AppError('Employee not found', 404);

    if (body.email && body.email !== user.email) {
      const existing = await prisma.user.findUnique({ where: { email: body.email } });
      if (existing) throw new AppError('Email already in use', 400);
    }

    const joining = body.joiningDate !== undefined ? body.joiningDate : user.joiningDate ? ymdOf(user.joiningDate) : null;
    let leaving = body.leavingDate !== undefined ? body.leavingDate : user.leavingDate ? ymdOf(user.leavingDate) : null;

    // Switching someone off always stamps their last working day (today
    // unless one is given): salary counts up to it and never after, and the
    // Inactive list shows when they left. Switching them back on clears it.
    const disabling = body.isActive === false && user.isActive;
    const enabling = body.isActive === true && !user.isActive;
    if (disabling && !leaving) leaving = istToday();
    if (enabling && body.leavingDate === undefined) leaving = null;
    const staysInactive = body.isActive === false || (body.isActive === undefined && !user.isActive);
    if (staysInactive && !leaving && user.leavingDate) {
      throw new AppError('An inactive employee keeps their last working day; change it rather than clearing it', 400);
    }
    checkDates(joining, leaving);

    const data: any = {};
    if (body.firstName !== undefined) data.firstName = body.firstName;
    if (body.lastName !== undefined) data.lastName = body.lastName;
    if (body.email !== undefined) data.email = body.email;
    if (body.phone !== undefined) data.phone = body.phone;
    if (body.role !== undefined) data.role = body.role;
    if (body.branchId !== undefined) data.branchId = body.branchId;
    if (body.commissionRate !== undefined) data.commissionRate = body.commissionRate;
    if (body.commissionThreshold !== undefined) data.commissionThreshold = body.commissionThreshold;
    if (body.isActive !== undefined) data.isActive = body.isActive;
    if (body.joiningDate !== undefined) {
      data.joiningDate = body.joiningDate ? dateOnly(body.joiningDate) : null;
    }
    if (body.leavingDate !== undefined || disabling || enabling) {
      data.leavingDate = leaving ? dateOnly(leaving) : null;
    }
    // Only reset the password when a new one is supplied (blank = keep current).
    if (body.password) data.passwordHash = await bcrypt.hash(body.password, 12);

    await prisma.$transaction(async (tx: any) => {
      await tx.user.update({ where: { id }, data });
      if (disabling || enabling) {
        await recordAudit(tx, {
          action: disabling ? 'employee.disabled' : 'employee.enabled',
          entityType: 'user',
          entityId: id,
          userId: actor.userId || null,
          branchId: user.branchId,
          data: disabling ? { lastWorkingDay: leaving } : {},
        });
      }
      // A salary is never edited in place: a change is a revision from a
      // month on, so earlier months keep what they were (KAN-12).
      if (body.salaryType) {
        await reviseSalary(
          tx,
          id,
          { salaryType: body.salaryType, monthlySalary: body.monthlySalary, perDayRate: body.perDayRate },
          body.salaryEffectiveMonth,
          actor,
          joining ? monthOf(joining) : istThisMonth()
        );
      }
      // Dates, status and salary all move the salary payables.
      await resyncEmployeeSalary(tx, id, actor.userId || id);
    });

    return prisma.user.findUnique({ where: { id }, select: EMPLOYEE_SELECT });
  }

  // ─── Commissions ────────────────────────────────────


  /**
   * Build a Prisma `sale` relation filter that matches by the bill date
   * (`sale.businessDate ?? sale.createdAt`) for a [startDate, endDate] range.
   * businessDate is a @db.Date (day only); createdAt is the timestamp fallback
   * used only for the rare sale with no businessDate. Returns undefined when no
   * range is given.
   */
  private billDateSaleFilter(startDate?: string, endDate?: string): any | undefined {
    if (!startDate && !endDate) return undefined;
    const dateRange: any = {}; // sale.businessDate (date)
    const tsRange: any = {}; // sale.createdAt (timestamp) fallback
    if (startDate) {
      const s = new Date(startDate);
      dateRange.gte = s;
      tsRange.gte = s;
    }
    if (endDate) {
      const e = new Date(endDate);
      dateRange.lte = e;
      const eEnd = new Date(e);
      eEnd.setHours(23, 59, 59, 999); // include the whole end day for timestamps
      tsRange.lte = eEnd;
    }
    return {
      OR: [{ businessDate: dateRange }, { businessDate: null, createdAt: tsRange }],
    };
  }

  async listCommissions(query: {
    page?: string;
    limit?: string;
    userId?: string;
    status?: string;
    startDate?: string;
    endDate?: string;
  }) {
    const { page, limit, skip } = getPagination(query);
    const where: any = {};

    if (query.userId) where.userId = parseInt(query.userId);
    if (query.status) where.status = query.status;
    // Date range filters by the BILL date (sale.businessDate ?? sale.createdAt),
    // matching the Date column — not payPeriodStart (the calc-run window).
    const saleDate = this.billDateSaleFilter(query.startDate, query.endDate);
    if (saleDate) where.sale = saleDate;

    const [commissions, total, totalsAgg] = await Promise.all([
      prisma.commission.findMany({
        where,
        skip,
        take: limit,
        // Sort by bill date (desc). businessDate is the trading day; sale.createdAt
        // orders bills within a day; commission.createdAt is a final tiebreaker.
        orderBy: [
          { sale: { businessDate: 'desc' } },
          { sale: { createdAt: 'desc' } },
          { createdAt: 'desc' },
        ],
        include: {
          user: { select: { id: true, firstName: true, lastName: true } },
          // businessDate/createdAt = the actual bill date, shown in the table.
          // (commission.createdAt is just when the calc run inserted the row.)
          sale: { select: { id: true, saleNumber: true, total: true, businessDate: true, createdAt: true } },
        },
      }),
      prisma.commission.count({ where }),
      // Money KPIs must cover the WHOLE filtered set, not just the current page —
      // otherwise the cards (page subtotal) disagree with the statement/record count.
      prisma.commission.groupBy({ by: ['status'], where, _sum: { amount: true } }),
    ]);

    let totalAmount = 0;
    let pendingAmount = 0;
    let paidAmount = 0;
    for (const g of totalsAgg) {
      const amt = Number(g._sum.amount || 0);
      totalAmount += amt;
      if (g.status === 'paid') paidAmount += amt;
      else if (g.status === 'pending') pendingAmount += amt;
    }
    const round2 = (n: number) => Math.round(n * 100) / 100;

    return {
      data: commissions,
      meta: {
        ...buildPaginationMeta(page, limit, total),
        totals: {
          total: round2(totalAmount),
          pending: round2(pendingAmount),
          paid: round2(paidAmount),
        },
      },
    };
  }

  /**
   * One month of commission, day by day, for the Commissions page. Active
   * employees only: someone who has been switched off counts nowhere. Each
   * day carries its bills, so opening a day needs no second request. Days are
   * BILL dates (sale.businessDate, else when the sale was made), like the list.
   * Read-only: calculating and paying stay where they were.
   */
  async commissionDays(month: Ym, branchId?: number) {
    const { start, end } = monthBounds(month);
    const [rows, staff] = await Promise.all([
      prisma.commission.findMany({
        where: {
          user: { isActive: true, ...(branchId ? { branchId } : {}) },
          sale: {
            OR: [
              { businessDate: { gte: start, lt: end } },
              {
                businessDate: null,
                createdAt: { gte: new Date(start.getTime() - IST_OFFSET_MS), lt: new Date(end.getTime() - IST_OFFSET_MS) },
              },
            ],
          },
        },
        select: {
          id: true,
          userId: true,
          amount: true,
          rate: true,
          status: true,
          sale: { select: { id: true, saleNumber: true, total: true, businessDate: true, createdAt: true } },
        },
      }),
      prisma.user.findMany({
        where: { isActive: true, ...(branchId ? { branchId } : {}) },
        select: { id: true, firstName: true, lastName: true, commissionRate: true },
        orderBy: { firstName: 'asc' },
      }),
    ]);

    type Bill = { id: number; userId: number; amount: number; rate: number; status: string; saleId: number; saleNumber: string; saleTotal: number };
    type Day = { date: string; total: number; pending: number; paid: number; byUser: Record<number, number>; bills: Bill[] };
    const days = new Map<string, Day>();
    const byUser = new Map<number, { total: number; pending: number; paid: number }>();
    for (const c of rows) {
      const date = c.sale.businessDate ? ymdOf(c.sale.businessDate) : toIstYmd(c.sale.createdAt);
      const amount = num(c.amount);
      let day = days.get(date);
      if (!day) {
        day = { date, total: 0, pending: 0, paid: 0, byUser: {}, bills: [] };
        days.set(date, day);
      }
      day.total += amount;
      if (c.status === 'paid') day.paid += amount;
      else if (c.status === 'pending') day.pending += amount;
      day.byUser[c.userId] = (day.byUser[c.userId] ?? 0) + amount;
      day.bills.push({
        id: c.id,
        userId: c.userId,
        amount,
        rate: num(c.rate),
        status: c.status,
        saleId: c.sale.id,
        saleNumber: c.sale.saleNumber,
        saleTotal: num(c.sale.total),
      });
      const u = byUser.get(c.userId) ?? { total: 0, pending: 0, paid: 0 };
      u.total += amount;
      if (c.status === 'paid') u.paid += amount;
      else if (c.status === 'pending') u.pending += amount;
      byUser.set(c.userId, u);
    }

    // Columns: everyone active who earns commission, or earned some this month.
    const employees = staff
      .filter((e) => num(e.commissionRate) > 0 || byUser.has(e.id))
      .map((e) => {
        const t = byUser.get(e.id) ?? { total: 0, pending: 0, paid: 0 };
        return { id: e.id, name: fullName(e), total: round2(t.total), pending: round2(t.pending), paid: round2(t.paid) };
      });

    const list = [...days.values()]
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((d) => ({
        ...d,
        total: round2(d.total),
        pending: round2(d.pending),
        paid: round2(d.paid),
        byUser: Object.fromEntries(Object.entries(d.byUser).map(([k, v]) => [k, round2(v)])),
        bills: d.bills.sort((a, b) => a.saleNumber.localeCompare(b.saleNumber)),
      }));
    const sum = (k: 'total' | 'pending' | 'paid') => round2(list.reduce((s, d) => s + d[k], 0));
    return { month, employees, days: list, totals: { total: sum('total'), pending: sum('pending'), paid: sum('paid') } };
  }

  /**
   * Calculate commissions for a date range.
   *
   * Reads the global `commissionMode` setting:
   *
   * - **item_level** (default): groups SaleItems by agentId, computes
   *   commission on each agent's line totals × their commissionRate.
   *   One sale can generate multiple Commission rows (one per agent).
   *
   * - **bill_level**: one Commission row per sale for the cashier
   *   (sale.userId) based on sale.total × cashier.commissionRate.
   */
  async calculateCommissions(query: {
    startDate: string;
    endDate: string;
    branchId?: string;
  }) {
    const mode = await getSetting<string>('commissionMode', 'item_level');

    // Fetch every real sale whose BILL date (businessDate ?? createdAt) is in
    // range, so each business day is COMPLETE and the daily threshold is measured
    // against the whole day. Commission is paid on GROSS sold value — the
    // salesperson did their part at the point of sale, so returns/exchanges never
    // reduce it. Hence we include returned + partially-returned sales too (their
    // original sold value still earns).
    const salesWhere: any = {
      ...this.billDateSaleFilter(query.startDate, query.endDate),
      status: { in: ['completed', 'partially_returned', 'returned'] },
    };
    if (query.branchId) salesWhere.branchId = parseInt(query.branchId);

    const sales = await prisma.sale.findMany({
      where: salesWhere,
      include: {
        user: { select: { id: true, commissionRate: true, commissionThreshold: true } },
        items: {
          include: {
            agent: { select: { id: true, commissionRate: true, commissionThreshold: true } },
          },
        },
      },
    });

    // saleId -> business day (YYYY-MM-DD)
    const dayOf = new Map<number, string>();
    for (const s of sales) dayOf.set(s.id, (s.businessDate ?? s.createdAt).toISOString().slice(0, 10));

    // §commission — minimum DAILY-sales target, now PER-EMPLOYEE (each employee's
    // `commissionThreshold`). Commission is earned only on the portion of that
    // employee's own daily sales ABOVE their target. 0 = off for that employee
    // (every rupee earns commission). There is no store-wide threshold.
    const userThreshold = new Map<number, number>();

    // First collect every (employee, sale) commission base, tagged with the
    // trading day, WITHOUT applying the rate yet — we need each employee's full
    // daily total before we know how much of it clears the threshold.
    type Entry = { userId: number; saleId: number; base: number; rate: number; day: string };
    const entries: Entry[] = [];

    for (const sale of sales) {
      const day = dayOf.get(sale.id)!;

      if (mode === 'bill_level') {
        // ── Bill-level: commission on the whole sale for the cashier ──
        // GROSS: returns don't reduce it (the cashier rang up the sale).
        const rate = Number(sale.user.commissionRate);
        if (rate <= 0) continue;
        const grossTotal = Number(sale.total);
        if (grossTotal <= 0) continue;
        userThreshold.set(sale.userId, Number(sale.user.commissionThreshold) || 0);
        entries.push({ userId: sale.userId, saleId: sale.id, base: grossTotal, rate, day });
      } else {
        // ── Item-level: commission per agent per line item ──
        // GROSS: the full sold line value, NOT netted for returns — the agent
        // sold it; a later return/exchange is not their problem.
        const agentTotals = new Map<number, number>();
        for (const item of sale.items) {
          if (!item.agentId || !item.agent) continue;
          const grossLine = Number(item.total);
          if (grossLine <= 0) continue;
          agentTotals.set(item.agentId, (agentTotals.get(item.agentId) ?? 0) + grossLine);
        }
        for (const [agentId, lineTotal] of agentTotals) {
          const agent = sale.items.find((i) => i.agentId === agentId)?.agent;
          if (!agent) continue;
          const rate = Number(agent.commissionRate);
          if (rate <= 0) continue;
          userThreshold.set(agentId, Number(agent.commissionThreshold) || 0);
          entries.push({ userId: agentId, saleId: sale.id, base: lineTotal, rate, day });
        }
      }
    }

    // Sum each employee's sales per trading day → how much clears the threshold.
    const dailyBase = new Map<string, number>();
    for (const e of entries) {
      const k = `${e.userId}|${e.day}`;
      dailyBase.set(k, (dailyBase.get(k) ?? 0) + e.base);
    }

    // Existing commissions for these sales. A (employee, business-day) group that
    // already has a PAID row is LOCKED — never touched (recomputing would change a
    // settled payout). Every other group is recomputed: stale PENDING rows are
    // deleted and replaced, so re-running is safe/idempotent.
    const scopeSaleIds = sales.map((s) => s.id);
    const existing = scopeSaleIds.length
      ? await prisma.commission.findMany({
          where: { saleId: { in: scopeSaleIds } },
          select: { id: true, saleId: true, userId: true, status: true },
        })
      : [];

    const lockedGroups = new Set<string>();
    for (const c of existing) {
      if (c.status === 'paid') {
        const day = dayOf.get(c.saleId);
        if (day) lockedGroups.add(`${c.userId}|${day}`);
      }
    }

    const pendingIdsToDelete: number[] = [];
    for (const c of existing) {
      if (c.status === 'paid') continue;
      const day = dayOf.get(c.saleId);
      if (day && !lockedGroups.has(`${c.userId}|${day}`)) pendingIdsToDelete.push(c.id);
    }

    const newCommissions: Array<{
      userId: number;
      saleId: number;
      amount: number;
      rate: number;
      payPeriodStart: Date;
      payPeriodEnd: Date;
    }> = [];
    let lockedSkipped = 0;

    for (const e of entries) {
      const group = `${e.userId}|${e.day}`;
      if (lockedGroups.has(group)) {
        lockedSkipped++;
        continue;
      }
      const base = dailyBase.get(group) ?? 0;
      const threshold = userThreshold.get(e.userId) ?? 0;
      // Only the employee's OWN daily sales ABOVE their threshold earn commission;
      // spread that across the day's bills in proportion to each bill's base.
      const factor = base > 0 ? Math.max(0, base - threshold) / base : 0;
      const amount = Math.round(e.base * factor * (e.rate / 100) * 100) / 100;
      if (amount <= 0) continue; // whole day below the threshold → no commission
      const day = new Date(e.day); // payPeriod = the business day this bill belongs to
      newCommissions.push({
        userId: e.userId,
        saleId: e.saleId,
        amount,
        rate: e.rate,
        payPeriodStart: day,
        payPeriodEnd: day,
      });
    }

    await prisma.$transaction([
      ...(pendingIdsToDelete.length
        ? [prisma.commission.deleteMany({ where: { id: { in: pendingIdsToDelete } } })]
        : []),
      ...(newCommissions.length
        ? [prisma.commission.createMany({ data: newCommissions })]
        : []),
    ]);

    return {
      mode,
      created: newCommissions.length,
      deleted: pendingIdsToDelete.length,
      skipped: lockedSkipped, // left untouched because the day has a paid payout
      period: { startDate: query.startDate, endDate: query.endDate },
    };
  }

  /**
   * D3 — paying a commission stamps the settlement metadata AND pushes the
   * "Commission – <Name> – <Month>" payable, so commission money appears in
   * the same ledger salary does. The month comes from the commission's own
   * pay period, not from today.
   *
   * `actor` is optional so the existing controller keeps compiling; pass it and
   * the payable is attributed to the person who clicked Pay.
   */
  async payCommission(id: number, actor?: { userId: number; branchId?: number }) {
    const commission = await prisma.commission.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, firstName: true, lastName: true, branchId: true } },
      },
    });
    if (!commission) {
      throw new AppError('Commission not found', 404);
    }

    if (commission.status === 'paid') {
      throw new AppError('Commission is already paid', 400);
    }

    const month = toIstMonth(commission.payPeriodStart) as Ym;
    const branchId = commission.user?.branchId ?? actor?.branchId ?? null;
    const paidAt = new Date();

    return prisma.$transaction(async (tx: any) => {
      // CLAIM FIRST, then push. The status check above is outside the
      // transaction, so two concurrent clicks would both reach here; the
      // `status: 'pending'` precondition means only one of them claims the row.
      // Pushing the payable before claiming would add the amount twice.
      const claim = await tx.commission.updateMany({
        where: { id, status: 'pending' },
        data: { status: 'paid', paidAt, paidBy: actor?.userId ?? null },
      });
      if (!claim || claim.count === 0) {
        throw new AppError('Commission is already paid', 409);
      }

      // branchId is non-null in the schema; the guard only stops a payout being
      // blocked by a half-populated row.
      const payable =
        branchId == null
          ? null
          : await pushCommissionPayable(tx, {
              userId: commission.userId,
              month,
              amount: num(commission.amount),
              branchId,
              name: fullName(commission.user ?? { firstName: `Employee #${commission.userId}` }),
              createdBy: actor?.userId ?? commission.userId,
            });

      return tx.commission.update({
        where: { id },
        data: { payableId: payable?.id ?? null },
        include: {
          user: { select: { id: true, firstName: true, lastName: true } },
          sale: { select: { id: true, saleNumber: true, total: true, businessDate: true, createdAt: true } },
        },
      });
    });
  }

  /**
   * Mark all pending commissions in a date range as paid. Optionally filter by employee.
   */
  async payCommissionsBulk(
    query: {
      startDate: string;
      endDate: string;
      userId?: number;
      /** Leave out anyone who has since been switched off (the day-wise page). */
      activeOnly?: boolean;
    },
    actor?: { userId: number; branchId?: number }
  ) {
    // Match by the BILL date (sale.businessDate ?? sale.createdAt), same as the
    // list — so "pay 01–05 Aug" pays commissions for bills from those days, not
    // whenever the calc run happened to insert the rows.
    const where: any = {
      status: 'pending',
      sale: this.billDateSaleFilter(query.startDate, query.endDate),
    };
    if (query.userId) where.userId = query.userId;
    if (query.activeOnly) where.user = { isActive: true };

    // updateMany can't filter on a relation, so resolve the rows first. This
    // read is repeated INSIDE the transaction below — a read out here could go
    // stale between the two, and paying on stale rows doubles the payable.
    const preview =
      (await prisma.commission.findMany({
        where,
        select: { id: true },
      })) || [];
    if (preview.length === 0) return { paidCount: 0, payables: [] as any[] };

    const paidAt = new Date();

    return prisma.$transaction(async (tx: any) => {
      // Re-read inside the transaction so the rows we group are the rows we
      // claim. A concurrent "pay bulk" that got here first will already have
      // flipped them out of `pending`.
      const rows =
        (await tx.commission.findMany({
          where,
          select: { id: true, userId: true, amount: true, payPeriodStart: true },
        })) || [];
      if (rows.length === 0) return { paidCount: 0, payables: [] as any[] };

      const batches = groupIntoMonthBatches(rows);

      const employees =
        (await tx.user.findMany({
          where: { id: { in: [...new Set(rows.map((c: any) => c.userId))] } },
          select: { id: true, firstName: true, lastName: true, branchId: true },
        })) || [];
      const byId = new Map<number, any>(employees.map((u: any) => [u.id, u]));

      let paidCount = 0;
      const payables: any[] = [];

      for (const batch of batches.values()) {
        // CLAIM the rows before pushing the payable. `status: 'pending'` is the
        // precondition that makes a double-click a no-op instead of doubling
        // what the shop owes: the second caller claims 0 rows and skips.
        const claimed = await tx.commission.updateMany({
          where: { id: { in: batch.ids }, status: 'pending' },
          data: { status: 'paid', paidAt, paidBy: actor?.userId ?? null },
        });
        const claimedCount =
          typeof claimed?.count === 'number' ? claimed.count : batch.ids.length;
        if (claimedCount === 0) continue;

        // Bill the payable for what we ACTUALLY claimed, not for what the read
        // saw. `paidAt` identifies this call's rows precisely.
        const settled =
          (await tx.commission.findMany({
            where: { id: { in: batch.ids }, status: 'paid', paidAt },
            select: { id: true, amount: true },
          })) || [];
        const settledIds = settled.length ? settled.map((c: any) => c.id) : batch.ids;
        const settledTotal = settled.length
          ? round2(settled.reduce((sum: number, c: any) => sum + num(c.amount), 0))
          : batch.total;

        const employee = byId.get(batch.userId);
        const branchId = employee?.branchId ?? actor?.branchId ?? null;
        const payable =
          branchId == null
            ? null
            : await pushCommissionPayable(tx, {
                userId: batch.userId,
                month: batch.month,
                amount: settledTotal,
                branchId,
                name: fullName(employee ?? { firstName: `Employee #${batch.userId}` }),
                createdBy: actor?.userId ?? batch.userId,
              });

        if (payable?.id) {
          await tx.commission.updateMany({
            where: { id: { in: settledIds } },
            data: { payableId: payable.id },
          });
        }
        paidCount += claimedCount;

        if (payable?.id) {
          payables.push({
            id: payable.id,
            userId: batch.userId,
            month: batch.month,
            amount: num(payable.amount),
            added: settledTotal,
          });
        }
      }

      return { paidCount, payables };
    });
  }

  /**
   * §9.2 — commission statement per employee. Commission is paid on GROSS sold
   * value, so returns/exchanges never reduce it: there are no return deductions.
   * `original` therefore equals `net` (the actual commission earned, after the
   * daily threshold) and `deductions` is always 0 — kept for API/UI shape.
   */
  async getCommissionStatement(query: { startDate: string; endDate: string; branchId?: string }) {
    const where: any = {
      payPeriodStart: { gte: new Date(query.startDate) },
      payPeriodEnd: { lte: new Date(query.endDate) },
    };
    if (query.branchId) where.sale = { branchId: parseInt(query.branchId) };

    const commissions = await prisma.commission.findMany({
      where,
      include: { user: { select: { id: true, firstName: true, lastName: true } } },
    });

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const byUser = new Map<number, { user: any; net: number }>();
    for (const c of commissions) {
      let u = byUser.get(c.userId);
      if (!u) {
        u = { user: c.user, net: 0 };
        byUser.set(c.userId, u);
      }
      u.net += Number(c.amount);
    }

    const rows = [...byUser.values()].map((u) => ({
      userId: u.user?.id,
      name: u.user ? `${u.user.firstName} ${u.user.lastName ?? ''}`.trim() : '',
      original: round2(u.net),
      deductions: 0,
      net: round2(u.net),
    }));

    return { period: { startDate: query.startDate, endDate: query.endDate }, rows };
  }

  async getCommissionSummary(query: {
    startDate: string;
    endDate: string;
    branchId?: string;
  }) {
    const startDate = new Date(query.startDate);
    const endDate = new Date(query.endDate);

    const where: any = {
      payPeriodStart: { gte: startDate },
      payPeriodEnd: { lte: endDate },
    };

    const commissions = await prisma.commission.groupBy({
      by: ['userId', 'status'],
      where,
      _sum: { amount: true },
      _count: { id: true },
    });

    const userIds = [...new Set(commissions.map((c) => c.userId))];
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, firstName: true, lastName: true, commissionRate: true },
    });

    const userMap = new Map(users.map((u) => [u.id, u]));

    // Aggregate by user
    const summaryMap = new Map<number, {
      user: any;
      totalAmount: number;
      pendingAmount: number;
      paidAmount: number;
      totalCount: number;
    }>();

    for (const c of commissions) {
      if (!summaryMap.has(c.userId)) {
        summaryMap.set(c.userId, {
          user: userMap.get(c.userId),
          totalAmount: 0,
          pendingAmount: 0,
          paidAmount: 0,
          totalCount: 0,
        });
      }
      const entry = summaryMap.get(c.userId)!;
      const amount = Number(c._sum.amount || 0);
      entry.totalAmount += amount;
      entry.totalCount += c._count.id;
      if (c.status === 'paid') {
        entry.paidAmount += amount;
      } else {
        entry.pendingAmount += amount;
      }
    }

    return {
      period: { startDate: query.startDate, endDate: query.endDate },
      summary: Array.from(summaryMap.values()),
    };
  }
}

export const employeeService = new EmployeeService();
