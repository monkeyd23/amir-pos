import request from 'supertest';
import app from '../../../app';
import { authHeader, prismaMock, testUsers } from '../../../__tests__/setup';

beforeAll(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => {
  jest.restoreAllMocks();
});
beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
});

const saif = { id: 4, branchId: 1, joiningDate: new Date('2026-08-01'), leavingDate: null };

describe('KAN-12 access', () => {
  it.each([
    ['get', '/api/v1/finance/cash-flow'],
    ['get', '/api/v1/finance/floor-price'],
    ['get', '/api/v1/finance/floor-price/add-on'],
    ['get', '/api/v1/finance/month'],
    ['get', '/api/v1/finance/recurring'],
    ['get', '/api/v1/employees/4/salary'],
    ['post', '/api/v1/employees/4/salary/adjustments'],
  ])('a cashier cannot reach %s %s', async (method, path) => {
    const res = await (request(app) as any)[method](path).set('Authorization', authHeader(testUsers.cashier)).send({});
    expect(res.status).toBe(403);
  });

  it('only the owner moves the floor-price settings', async () => {
    const res = await request(app)
      .put('/api/v1/finance/floor-price/config')
      .set('Authorization', authHeader(testUsers.manager))
      .send({ expectedMonthlyArticles: 300 });
    expect(res.status).toBe(403);
  });

  it('only the owner moves the cash reserve settings', async () => {
    const res = await request(app)
      .put('/api/v1/finance/cash-flow/config')
      .set('Authorization', authHeader(testUsers.manager))
      .send({ additionalReserve: 1000 });
    expect(res.status).toBe(403);
  });

  it('payroll and attendance endpoints are gone', async () => {
    for (const path of ['/api/v1/employees/payroll?month=2026-11', '/api/v1/employees/attendance?month=2026-11']) {
      const res = await request(app).get(path).set('Authorization', authHeader(testUsers.owner));
      expect(res.status).toBe(404);
    }
  });
});

describe('salary adjustments', () => {
  const post = (body: any) =>
    request(app)
      .post('/api/v1/employees/4/salary/adjustments')
      .set('Authorization', authHeader(testUsers.owner))
      .send(body);

  it('refuses a reason on the wrong side', async () => {
    prismaMock.user.findUnique.mockResolvedValue(saif);
    const res = await post({ date: '2026-11-10', kind: 'addition', reason: 'absent', amount: 450 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Absent/);
  });

  it('wants an amount for anything but paid leave', async () => {
    prismaMock.user.findUnique.mockResolvedValue(saif);
    expect((await post({ date: '2026-11-10', kind: 'deduction', reason: 'absent', amount: 0 })).status).toBe(400);
  });

  it('refuses a date before the employee joined', async () => {
    prismaMock.user.findUnique.mockResolvedValue(saif);
    const res = await post({ date: '2026-07-31', kind: 'deduction', reason: 'absent', amount: 450 });
    expect(res.status).toBe(400);
  });

  it('refuses to adjust a month whose salary has been paid', async () => {
    prismaMock.user.findUnique.mockResolvedValue(saif);
    prismaMock.salaryPeriod.findUnique.mockResolvedValue(null);
    prismaMock.payable.findUnique.mockResolvedValue({ paidAmount: '13300' });
    const res = await post({ date: '2026-11-10', kind: 'deduction', reason: 'penalty', amount: 100 });
    expect(res.status).toBe(409);
    expect(prismaMock.salaryAdjustment.create).not.toHaveBeenCalled();
  });

  it('refuses to adjust a month the old payroll settled', async () => {
    prismaMock.user.findUnique.mockResolvedValue(saif);
    prismaMock.salaryPeriod.findUnique.mockResolvedValue({ status: 'paid' });
    const res = await post({ date: '2026-08-10', kind: 'deduction', reason: 'penalty', amount: 100 });
    expect(res.status).toBe(409);
    expect(prismaMock.salaryAdjustment.create).not.toHaveBeenCalled();
  });

  it('records an open month and audits it', async () => {
    prismaMock.user.findUnique.mockResolvedValue(saif);
    prismaMock.salaryPeriod.findUnique.mockResolvedValue(null);
    prismaMock.payable.findUnique.mockResolvedValue(null);
    prismaMock.payable.findMany.mockResolvedValue([]);
    prismaMock.salaryAdjustment.create.mockResolvedValue({
      id: 9,
      userId: 4,
      date: new Date('2026-11-10T00:00:00Z'),
      kind: 'deduction',
      reason: 'late_coming',
      amount: '200',
    });
    const res = await post({ date: '2026-11-10', kind: 'deduction', reason: 'late_coming', amount: 200 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ date: '2026-11-10', amount: 200 });
    expect(prismaMock.auditLog.create.mock.calls[0][0].data.action).toBe('employee.salary_adjusted');
  });
});

describe('switching an employee off', () => {
  const put = (body: any) =>
    request(app).put('/api/v1/employees/4').set('Authorization', authHeader(testUsers.owner)).send(body);
  const active = { ...saif, isActive: true, email: 'saif@example.com' };

  beforeEach(() => {
    prismaMock.payable.findMany.mockResolvedValue([]);
    prismaMock.payable.findUnique.mockResolvedValue(null);
    prismaMock.salaryAdjustment.findMany.mockResolvedValue([]);
  });

  it('stamps today as the last working day when none is given, and audits it', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...active, salaryRevisions: [] });
    const res = await put({ isActive: false });
    expect(res.status).toBe(200);
    const data = prismaMock.user.update.mock.calls[0][0].data;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    expect(data.isActive).toBe(false);
    expect(data.leavingDate.toISOString().slice(0, 10)).toBe(today);
    const audit = prismaMock.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({ action: 'employee.disabled', data: { lastWorkingDay: today } });
  });

  it('keeps the last working day the owner picked', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...active, salaryRevisions: [] });
    await put({ isActive: false, leavingDate: '2026-11-20' });
    expect(prismaMock.user.update.mock.calls[0][0].data.leavingDate.toISOString().slice(0, 10)).toBe('2026-11-20');
  });

  it('clears the date when they are switched back on', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      ...active,
      isActive: false,
      leavingDate: new Date('2026-11-20'),
      salaryRevisions: [],
    });
    await put({ isActive: true });
    expect(prismaMock.user.update.mock.calls[0][0].data).toMatchObject({ isActive: true, leavingDate: null });
    expect(prismaMock.auditLog.create.mock.calls[0][0].data.action).toBe('employee.enabled');
  });

  it('refuses to clear the date while they stay inactive', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...active, isActive: false, leavingDate: new Date('2026-11-20') });
    const res = await put({ leavingDate: null });
    expect(res.status).toBe(400);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });
});

describe('commissions day by day', () => {
  const row = (id: number, userId: number, day: string, amount: number, status = 'pending') => ({
    id,
    userId,
    amount: String(amount),
    rate: '1',
    status,
    sale: { id: id + 100, saleNumber: `W${id}`, total: '1000', businessDate: new Date(`${day}T00:00:00Z`), createdAt: new Date() },
  });

  it('groups a month by bill date for active employees only', async () => {
    prismaMock.commission.findMany.mockResolvedValue([
      row(1, 4, '2026-11-02', 10),
      row(2, 5, '2026-11-02', 5.5, 'paid'),
      row(3, 4, '2026-11-03', 7),
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      { id: 5, firstName: 'Hima', lastName: null, commissionRate: '1' },
      { id: 4, firstName: 'Saif', lastName: 'Shaikh', commissionRate: '1' },
      { id: 2, firstName: 'Aamir', lastName: 'Sayed', commissionRate: '0' },
    ]);
    const res = await request(app)
      .get('/api/v1/employees/commissions/days?month=2026-11')
      .set('Authorization', authHeader(testUsers.owner));
    expect(res.status).toBe(200);
    const where = prismaMock.commission.findMany.mock.calls[0][0].where;
    expect(where.user.isActive).toBe(true);
    expect(prismaMock.user.findMany.mock.calls[0][0].where.isActive).toBe(true);
    const d = res.body.data;
    // Nobody without a rate or a commission gets a column.
    expect(d.employees.map((e: any) => e.name)).toEqual(['Hima', 'Saif Shaikh']);
    expect(d.days.map((x: any) => x.date)).toEqual(['2026-11-03', '2026-11-02']);
    expect(d.days[1]).toMatchObject({ total: 15.5, pending: 10, paid: 5.5, byUser: { 4: 10, 5: 5.5 } });
    expect(d.days[1].bills).toHaveLength(2);
    expect(d.totals).toEqual({ total: 22.5, pending: 17, paid: 5.5 });
  });

  it('wants a month', async () => {
    const res = await request(app)
      .get('/api/v1/employees/commissions/days?month=2026-13')
      .set('Authorization', authHeader(testUsers.owner));
    expect(res.status).toBe(400);
  });
});
