import request from 'supertest';
import app from '../../../app';
import { prismaMock, testUsers, authHeader } from '../../../__tests__/setup';

/**
 * KAN-27: a bill rung up as a walk-in can be linked to a customer who is
 * already on file. Only the bill's customerId is written: the customer's own
 * record, points, tier and totals stay exactly as they were.
 */
beforeAll(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => {
  jest.restoreAllMocks();
});
beforeEach(() => {
  jest.clearAllMocks();
});

const walkIn = { id: 538, saleNumber: 'W0538', status: 'completed', customerId: null };
const customer = {
  id: 9, firstName: 'Sabiha', lastName: 'Khan', phone: '9876500000', email: null, address: null,
  loyaltyPoints: 420, loyaltyTier: 'gold', totalSpent: '18000', visitCount: 12,
};

const link = (body: Record<string, unknown>, user = testUsers.manager) =>
  request(app).put('/api/v1/sales/538/customer/link').set('Authorization', authHeader(user)).send(body);

describe('linking an existing customer to a walk-in bill (KAN-27)', () => {
  it("writes only the bill's customerId and leaves the customer untouched", async () => {
    prismaMock.sale.findUnique.mockResolvedValue(walkIn);
    prismaMock.customer.findUnique.mockResolvedValue(customer);
    prismaMock.sale.update.mockResolvedValue({ ...walkIn, customerId: 9 });
    prismaMock.auditLog.create.mockResolvedValue({});

    const res = await link({ customerId: 9 });

    expect(res.status).toBe(200);
    expect(res.body.data.customer).toMatchObject({ id: 9, phone: '9876500000' });
    expect(prismaMock.sale.update).toHaveBeenCalledWith({ where: { id: 538 }, data: { customerId: 9 } });
    // No new customer, no edit to the existing one, no points moved.
    expect(prismaMock.customer.create).not.toHaveBeenCalled();
    expect(prismaMock.customer.update).not.toHaveBeenCalled();
    expect(prismaMock.loyaltyTransaction.create).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'sale.customerLinked', entityId: '538' }),
    });
  });

  it('refuses a bill that already has a customer', async () => {
    prismaMock.sale.findUnique.mockResolvedValue({ ...walkIn, customerId: 4 });
    const res = await link({ customerId: 9 });
    expect(res.status).toBe(409);
    expect(prismaMock.sale.update).not.toHaveBeenCalled();
  });

  it('refuses a void bill and an unknown customer', async () => {
    prismaMock.sale.findUnique.mockResolvedValue({ ...walkIn, status: 'void' });
    expect((await link({ customerId: 9 })).status).toBe(400);

    prismaMock.sale.findUnique.mockResolvedValue(walkIn);
    prismaMock.customer.findUnique.mockResolvedValue(null);
    expect((await link({ customerId: 99 })).status).toBe(404);
    expect(prismaMock.sale.update).not.toHaveBeenCalled();
  });

  it('needs a customer id and is not open to a cashier', async () => {
    expect((await link({})).status).toBe(400);
    expect((await link({ customerId: 9 }, testUsers.cashier)).status).toBe(403);
  });
});
