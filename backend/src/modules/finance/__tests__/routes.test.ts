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
