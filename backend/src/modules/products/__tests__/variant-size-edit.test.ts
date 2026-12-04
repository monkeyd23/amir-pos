import request from 'supertest';
import app from '../../../app';
import { prismaMock, testUsers, authHeader } from '../../../__tests__/setup';

/**
 * KAN-25: the shop can correct a variant's size on the product page. The SKU
 * and barcode never change (their tags are printed), and an article cannot
 * end up with two variants of the same size and colour.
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

const variant = { id: 7, productId: 3, sku: 'SAN-KUR-24-RED-1A2B', barcode: '891000007', size: '24', color: 'Red' };

const put = (body: Record<string, unknown>, user = testUsers.manager) => {
  prismaMock.productVariant.findFirst.mockResolvedValue(variant);
  prismaMock.productVariant.update.mockImplementation(async ({ data }: any) => ({ ...variant, ...data }));
  prismaMock.auditLog.create.mockResolvedValue({});
  return request(app)
    .put('/api/v1/products/3/variants/7')
    .set('Authorization', authHeader(user))
    .set('X-Branch-Id', '1')
    .send(body);
};

describe('editing a variant size (KAN-25)', () => {
  it('saves the new size and leaves SKU and barcode alone', async () => {
    prismaMock.productVariant.findMany.mockResolvedValue([{ size: '26', color: 'Red' }, { size: '28', color: 'Red' }]);
    const res = await put({ size: ' 30 ' });
    expect(res.status).toBe(200);
    const { data } = prismaMock.productVariant.update.mock.calls[0][0] as any;
    expect(data.size).toBe('30');
    expect(data).not.toHaveProperty('sku');
    expect(data).not.toHaveProperty('barcode');
    expect(res.body.data).toMatchObject({ size: '30', sku: variant.sku, barcode: variant.barcode });
  });

  it('records who changed it, from what to what', async () => {
    prismaMock.productVariant.findMany.mockResolvedValue([]);
    await put({ size: '30' });
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'product.variant_renamed',
        entityId: '7',
        data: expect.objectContaining({ from: { size: '24', color: 'Red' }, to: { size: '30', color: 'Red' } }),
      }),
    });
  });

  it('refuses a size the article already has in that colour, ignoring case', async () => {
    prismaMock.productVariant.findMany.mockResolvedValue([{ size: 'XL', color: 'red' }]);
    const res = await put({ size: 'xl' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already has size xl in Red/);
    expect(prismaMock.productVariant.update).not.toHaveBeenCalled();
  });

  it('allows the same size in a different colour', async () => {
    prismaMock.productVariant.findMany.mockResolvedValue([{ size: '30', color: 'Blue' }]);
    const res = await put({ size: '30' });
    expect(res.status).toBe(200);
  });

  it('refuses an empty size', async () => {
    const res = await put({ size: '   ' });
    expect(res.status).toBe(400);
    expect(prismaMock.productVariant.update).not.toHaveBeenCalled();
  });

  it('writes no audit row for a price-only edit', async () => {
    const res = await put({ priceOverride: 900 });
    expect(res.status).toBe(200);
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });

  it('is not open to a cashier', async () => {
    const res = await put({ size: '30' }, testUsers.cashier);
    expect(res.status).toBe(403);
  });
});
