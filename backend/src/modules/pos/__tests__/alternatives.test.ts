import request from 'supertest';
import { alternativesGrid, canSeeAlternatives, AlternativeVariant } from '@clothing-erp/shared';
import app from '../../../app';
import { fallbackSizeRank } from '../alternatives';
import { prismaMock, testUsers, authHeader } from '../../../__tests__/setup';

/**
 * KAN-34: from a line on the bill, the Owner and Manager see every other size
 * and colour of the same article (matched on the article code) with stock.
 * Stock viewing only, and nobody else gets the list.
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
  id: 1,
  articleCode: '042',
  name: 'Anarkali',
  mrp: 1000,
  basePrice: 900,
  cgstRate: 0,
  sgstRate: 0,
  priceIncludesTax: true,
};

const variant = (id: number, size: string, color: string, inventory: { branchId: number; quantity: number }[], extra = {}) => ({
  id,
  productId: 1,
  size,
  color,
  barcode: `10000${id}`,
  sku: `ANK-${size}-${color}`,
  mrpOverride: null,
  priceOverride: null,
  clearanceFlag: false,
  clearancePrice: null,
  isActive: true,
  product,
  inventory,
  ...extra,
});

const variants = [
  variant(3, 'L', 'Red', [{ branchId: 1, quantity: 0 }]),
  variant(1, 'M', 'Red', [{ branchId: 1, quantity: 2 }, { branchId: 2, quantity: 4 }]),
  variant(2, 'S', 'Red', [{ branchId: 1, quantity: 1 }]),
  variant(4, 'M', 'Blue', [], { clearanceFlag: true, clearancePrice: 499, priceOverride: 850 }),
];

const ask = (user: any) => {
  prismaMock.productVariant.findUnique.mockResolvedValue({ product: { articleCode: '042', name: 'Anarkali' } });
  prismaMock.productVariant.findMany.mockResolvedValue(variants);
  prismaMock.size.findMany.mockResolvedValue([
    { name: 'S', sortOrder: 1 },
    { name: 'M', sortOrder: 2 },
    { name: 'L', sortOrder: 3 },
  ]);
  return request(app)
    .get('/api/v1/pos/variants/1/alternatives')
    .set('Authorization', authHeader(user))
    .set('X-Branch-Id', '1');
};

describe('GET /pos/variants/:variantId/alternatives', () => {
  it('lists every size and colour of the article, smallest size first, with stock here and elsewhere', async () => {
    const res = await ask(testUsers.owner);
    expect(res.status).toBe(200);
    expect(prismaMock.productVariant.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { isActive: true, product: { articleCode: '042' } } })
    );
    const d = res.body.data;
    expect(d.articleCode).toBe('042');
    expect(d.variantId).toBe(1);
    expect(d.variants.map((v: any) => `${v.size}/${v.color}`)).toEqual(['S/Red', 'M/Red', 'M/Blue', 'L/Red']);
    const mRed = d.variants.find((v: any) => v.variantId === 1);
    expect(mRed).toMatchObject({ stock: 2, stockElsewhere: 4, price: 900, mrp: 1000, clearance: false });
  });

  it('prices a clearance piece at its clearance price', async () => {
    const res = await ask(testUsers.manager);
    expect(res.status).toBe(200);
    expect(res.body.data.variants.find((v: any) => v.variantId === 4)).toMatchObject({ price: 499, clearance: true, stock: 0 });
  });

  it('is refused to a cashier', async () => {
    const res = await ask(testUsers.cashier);
    expect(res.status).toBe(403);
    expect(prismaMock.productVariant.findMany).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown variant', async () => {
    prismaMock.productVariant.findUnique.mockResolvedValue(null);
    const res = await request(app)
      .get('/api/v1/pos/variants/999/alternatives')
      .set('Authorization', authHeader(testUsers.owner));
    expect(res.status).toBe(404);
  });
});

describe('sizes the Settings list does not name', () => {
  it('fall in garment order: letters, then numbers, then Free', () => {
    const sizes = ['Free', 'XL', '32', 'M', 'XXL', '28', 'S', '2XL', 'XS'];
    expect([...sizes].sort((a, b) => fallbackSizeRank(a) - fallbackSizeRank(b))).toEqual(
      ['XS', 'S', 'M', 'XL', 'XXL', '2XL', '28', '32', 'Free']
    );
  });

  it('come after the sizes the list does name', async () => {
    prismaMock.productVariant.findUnique.mockResolvedValue({ product: { articleCode: '042', name: 'Anarkali' } });
    prismaMock.productVariant.findMany.mockResolvedValue([
      variant(1, 'Free', 'Red', []),
      variant(2, 'M', 'Red', []),
      variant(3, '24', 'Red', []),
      variant(4, 'S', 'Red', []),
    ]);
    prismaMock.size.findMany.mockResolvedValue([{ name: '24', sortOrder: 70 }]);
    const res = await request(app)
      .get('/api/v1/pos/variants/1/alternatives')
      .set('Authorization', authHeader(testUsers.owner));
    expect(res.body.data.variants.map((v: any) => v.size)).toEqual(['24', 'S', 'M', 'Free']);
  });
});

describe('who sees alternatives', () => {
  it('is the Owner and the Manager only', () => {
    expect(canSeeAlternatives('owner')).toBe(true);
    expect(canSeeAlternatives('manager')).toBe(true);
    for (const role of ['supervisor', 'cashier', 'staff', null, undefined]) {
      expect(canSeeAlternatives(role)).toBe(false);
    }
  });
});

describe('alternativesGrid', () => {
  const v = (variantId: number, size: string, color: string, stock: number): AlternativeVariant => ({
    variantId, size, color, stock, stockElsewhere: 0, barcode: '', price: 0, mrp: null, clearance: false,
  });

  it('puts colours down and sizes across, keeping the size order it is given', () => {
    const g = alternativesGrid([v(1, 'S', 'Red', 1), v(2, 'M', 'Red', 0), v(3, 'M', 'Blue', 3)]);
    expect(g.sizes).toEqual(['S', 'M']);
    expect(g.colors).toEqual(['Red', 'Blue']);
    expect(g.cells[0].map((c) => c?.variantId ?? null)).toEqual([1, 2]);
    expect(g.cells[1].map((c) => c?.variantId ?? null)).toEqual([null, 3]);
  });

  it('treats two spellings of one colour as the same row, adding their stock', () => {
    const g = alternativesGrid([v(1, 'M', 'Rani Pink', 1), v(2, 'M', 'rani  pink', 2)]);
    expect(g.colors).toEqual(['Rani Pink']);
    expect(g.cells[0][0]?.stock).toBe(3);
  });
});
