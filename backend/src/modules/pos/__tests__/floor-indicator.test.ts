import request from 'supertest';
import { floorGap } from '@clothing-erp/shared';
import app from '../../../app';
import { prismaMock, testUsers, authHeader } from '../../../__tests__/setup';
import { lineFloor } from '../floor-guidance';

/**
 * KAN-24: every scanned line is compared with its Floor Sale Price (landing +
 * this month's Floor Price add-on, rounded up to ₹5). Green at or above it,
 * otherwise the exact rupees below. Owner and Manager only, display only.
 */
jest.mock('../../finance/floor', () => ({
  currentFloorRecovery: jest.fn().mockResolvedValue({ recoveryPerArticle: 400, variableCostPerArticle: 50 }),
}));

beforeAll(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => {
  jest.restoreAllMocks();
});

describe('floor indicator at the till (KAN-24)', () => {
  it("reads the ticket's table: landing 750, add-on 450, floor 1,200", () => {
    const floor = lineFloor(750, 450, false)!;
    expect(floor).toBe(1200);
    expect(floorGap(1250, floor)).toEqual({ standing: 'above', difference: 50 });
    expect(floorGap(1200, floor)).toEqual({ standing: 'at', difference: 0 });
    expect(floorGap(1150, floor)).toEqual({ standing: 'below', difference: 50 });
    expect(floorGap(1100, floor)).toEqual({ standing: 'below', difference: 100 });
  });

  it('keeps paise exact on an apportioned bill discount', () => {
    // ₹100 off a ₹2,400 bill of two equal lines: each line takes ₹50 exactly.
    expect(floorGap(1250 - 50, 1200)).toEqual({ standing: 'at', difference: 0 });
    expect(floorGap(1200.004, 1200)).toEqual({ standing: 'at', difference: 0 });
    expect(floorGap(1187.4, 1200)).toEqual({ standing: 'below', difference: 12.6 });
  });

  it('gives no floor on a clearance line, without a landing price, or without an add-on', () => {
    expect(lineFloor(750, 450, true)).toBeNull();
    expect(lineFloor(null, 450, false)).toBeNull();
    expect(lineFloor(750, null, false)).toBeNull();
  });

  describe('on a scan', () => {
    const variant = {
      id: 11,
      productId: 1,
      sku: 'CRD-24-BLU',
      barcode: '1234567890123',
      size: '24',
      color: 'Blue',
      lotCode: null,
      mrpOverride: 1340,
      priceOverride: 1200,
      costOverride: 600,
      landingOverride: 750,
      clearanceFlag: false,
      clearancePrice: null,
      isActive: true,
      product: {
        name: 'Cordset', mrp: 1340, basePrice: 1200, costPrice: 600, landingPrice: null,
        cgstRate: 0, sgstRate: 0, priceIncludesTax: true,
        brand: { id: 1, name: 'House' }, category: { id: 1, name: 'Kids' },
      },
    };
    const scan = (user: any) => {
      prismaMock.productVariant.findFirst.mockResolvedValue(variant);
      prismaMock.inventory.findUnique.mockResolvedValue({ variantId: 11, branchId: 1, quantity: 5 });
      return request(app).get('/api/v1/pos/lookup/1234567890123').set('Authorization', authHeader(user)).set('X-Branch-Id', '1');
    };

    it('carries the live floor for the owner', async () => {
      const res = await scan(testUsers.owner);
      expect(res.status).toBe(200);
      expect(res.body.data.floorPrice).toBe(1200);
    });

    it('carries nothing for a cashier', async () => {
      const res = await scan(testUsers.cashier);
      expect(res.status).toBe(200);
      expect(res.body.data).not.toHaveProperty('floorPrice');
    });
  });
});
