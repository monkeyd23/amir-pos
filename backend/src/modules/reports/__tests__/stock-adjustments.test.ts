import request from 'supertest';
import * as XLSX from 'xlsx';
import app from '../../../app';
import { prismaMock, testUsers, authHeader } from '../../../__tests__/setup';

/** KAN-28: the Stock Adjustments report's access and its Excel download. */
beforeAll(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => {
  jest.restoreAllMocks();
});
beforeEach(() => {
  jest.clearAllMocks();
});

const row = {
  id: 5, createdAt: new Date('2026-12-06T09:30:00Z'), quantity: -2, notes: 'Item lost', later: 0, current_qty: 0,
  articleCode: '109', name: '1328 WHITE', barcode: '891000109', sku: 'SAN-132-16-CHI', size: '16', color: 'CHIKU',
  purchase_price: '400', landing_price: '450', sale_price: '900', mrp: '1000', user_name: 'Aamir Sayed',
};

describe('GET /reports/stock-adjustments (KAN-28)', () => {
  it('lists rows with stock before and after for the owner', async () => {
    prismaMock.$queryRaw.mockResolvedValue([row]);
    const res = await request(app).get('/api/v1/reports/stock-adjustments').set('Authorization', authHeader(testUsers.owner));
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ removed: 2, stockBefore: 2, stockAfter: 0, valueRemoved: 900, user: 'Aamir Sayed', reason: 'Item lost' });
  });

  it('downloads an Excel workbook with the same rows', async () => {
    prismaMock.$queryRaw.mockResolvedValue([row]);
    const res = await request(app)
      .get('/api/v1/reports/stock-adjustments?format=xlsx&zeroOnly=true')
      .set('Authorization', authHeader(testUsers.manager))
      .buffer(true)
      .parse((r, cb) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    const sheet = XLSX.read(res.body).Sheets['Stock Adjustments'];
    const aoa = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1 });
    expect(aoa[0][0]).toBe('Stock adjustments: all dates, went to zero');
    expect(aoa[2]).toContain('Qty Removed');
    expect(aoa[3]).toEqual(expect.arrayContaining(['1328 WHITE', '891000109', 2, 0, 'Item lost', 'Aamir Sayed']));
  });

  it('is not open to a cashier', async () => {
    const res = await request(app).get('/api/v1/reports/stock-adjustments').set('Authorization', authHeader(testUsers.cashier));
    expect(res.status).toBe(403);
  });
});
