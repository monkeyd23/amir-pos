import request from 'supertest';
import { canSeeLandingCost } from '@clothing-erp/shared';
import app from '../../../app';
import { prismaMock, testUsers, authHeader } from '../../../__tests__/setup';
import { landingPriceOf } from '../pricing';

/**
 * KAN-23: the till shows each article's Landing Price for the Owner and the
 * Manager. The server decides: a cashier's scan or search never carries the
 * figure at all, so it cannot leak through the browser or a held bill.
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

const product = {
  name: 'Cordset',
  mrp: 1000,
  basePrice: 900,
  costPrice: 400,
  landingPrice: 520,
  cgstRate: 0,
  sgstRate: 0,
  priceIncludesTax: true,
  brand: { id: 1, name: 'House' },
  category: { id: 1, name: 'Kids' },
};

const variant = {
  id: 11,
  productId: 1,
  sku: 'CRD-24-BLU',
  barcode: '1234567890123',
  size: '24',
  color: 'Blue',
  lotCode: null,
  mrpOverride: 1200,
  priceOverride: 1080,
  costOverride: 500,
  landingOverride: 560,
  clearanceFlag: false,
  clearancePrice: null,
  isActive: true,
  product,
};

const asUser = (user: any, path: string) => {
  prismaMock.productVariant.findFirst.mockResolvedValue(variant);
  prismaMock.productVariant.findMany.mockResolvedValue([variant]);
  prismaMock.inventory.findUnique.mockResolvedValue({ variantId: 11, branchId: 1, quantity: 5 });
  prismaMock.inventory.findMany.mockResolvedValue([{ variantId: 11, branchId: 1, quantity: 5 }]);
  return request(app).get(path).set('Authorization', authHeader(user)).set('X-Branch-Id', '1');
};

describe('landing price at the till (KAN-23)', () => {
  it('reads the variant landing price first, then the article, never the purchase cost', () => {
    expect(landingPriceOf(variant)).toBe(560);
    expect(landingPriceOf({ ...variant, landingOverride: null })).toBe(520);
    expect(landingPriceOf({ ...variant, landingOverride: null, product: { ...product, landingPrice: null } })).toBeNull();
    expect(landingPriceOf({ ...variant, landingOverride: 0, product: { ...product, landingPrice: null } })).toBeNull();
  });

  it('is for the Owner and the Manager only', () => {
    expect(canSeeLandingCost('owner')).toBe(true);
    expect(canSeeLandingCost('manager')).toBe(true);
    for (const role of ['supervisor', 'cashier', 'staff', '', null, undefined]) {
      expect(canSeeLandingCost(role)).toBe(false);
    }
  });

  it('comes with a scan for the owner', async () => {
    const res = await asUser(testUsers.owner, '/api/v1/pos/lookup/1234567890123');
    expect(res.status).toBe(200);
    expect(res.body.data.landingCost).toBe(560);
  });

  it('is left off a cashier scan and a cashier search entirely', async () => {
    const scan = await asUser(testUsers.cashier, '/api/v1/pos/lookup/1234567890123');
    expect(scan.status).toBe(200);
    expect(scan.body.data).not.toHaveProperty('landingCost');

    const search = await asUser(testUsers.cashier, '/api/v1/pos/products/search?q=Cord');
    expect(search.status).toBe(200);
    expect(search.body.data[0]).not.toHaveProperty('landingCost');
  });

  it('comes with a search for the manager', async () => {
    const res = await asUser(testUsers.manager, '/api/v1/pos/products/search?q=Cord');
    expect(res.status).toBe(200);
    expect(res.body.data[0].landingCost).toBe(560);
  });
});
