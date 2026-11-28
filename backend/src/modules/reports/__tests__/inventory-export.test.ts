import * as XLSX from 'xlsx';
import { StockRow } from '@clothing-erp/shared';
import { inventoryFilename, inventoryWorkbook } from '../inventory-export';

const row = (over: Partial<StockRow>): StockRow => ({
  variantId: 1, articleCode: '001', name: 'Kurti', category: 'Kurtis', size: '30', color: 'Black', barcode: '100000001',
  sku: 'K-30-BLA', qty: 2, costPrice: 400, landingCost: 435, sellingPrice: 800, mrp: 890, purchaseDate: '2026-07-20',
  lastSaleDate: null, ageDays: 131, bucket: '91+', stockValue: 870, ...over,
});

const report = {
  asOf: '2026-11-28',
  rows: [
    row({}),
    row({ variantId: 2, articleCode: '002', size: '2-3(18)', qty: 1, lastSaleDate: '2026-11-20', ageDays: 8, bucket: '0-30', stockValue: 435 }),
    row({ variantId: 3, articleCode: '003', qty: 3, landingCost: null, stockValue: null, ageDays: 40, bucket: '31-45' }),
  ],
};

const book = XLSX.read(inventoryWorkbook(report), { type: 'buffer' });
const sheet = (name: string) => XLSX.utils.sheet_to_json<(string | number | null)[]>(book.Sheets[name], { header: 1, defval: null });

describe('Inventory Excel download (KAN-11)', () => {
  it('has one tab per view, and the missing-landing tab only when needed', () => {
    expect(book.SheetNames).toEqual(['Summary', 'Current Stock', 'Dead Stock (91+)', 'Stock Count', 'Missing Landing Cost']);
    const none = XLSX.read(inventoryWorkbook({ asOf: '2026-11-28', rows: [row({})] }), { type: 'buffer' });
    expect(none.SheetNames).not.toContain('Missing Landing Cost');
  });

  it('totals match the report: pieces of every row, value only with a landing cost', () => {
    const s = sheet('Summary');
    expect(s[0][0]).toBe('Inventory as of 28-11-2026');
    expect(s.find((r) => r[0] === 'Total pieces')![1]).toBe(6);
    expect(s.find((r) => r[0] === 'Stock Value at Landing Cost')![1]).toBe(1305);
    expect(s.find((r) => r[0] === 'Articles missing Landing Cost')![1]).toBe(1);
    expect(s.find((r) => r[0] === '91+ days (dead stock)')!.slice(1, 3)).toEqual([2, 870]);
    expect(s.find((r) => r[0] === 'Other sizes')).toBeDefined();
  });

  it('lists every variant on Current Stock and only 91+ on Dead Stock', () => {
    const cur = sheet('Current Stock');
    expect(cur).toHaveLength(1 + 3 + 1);
    expect(cur[cur.length - 1][0]).toBe('Total');
    const head = cur[0];
    expect(cur[2][head.indexOf('Last Sale Date')]).toBe('20-11-2026');
    expect(cur[1][head.indexOf('Last Sale Date')]).toBe('Never sold');
    expect(cur[3][head.indexOf('Stock Value at Landing Cost')]).toBeNull();
    const dead = sheet('Dead Stock (91+)');
    expect(dead.slice(1, -1).map((r) => r[0])).toEqual(['001']);
  });

  it('gives the count sheet an empty Counted Qty and a difference that fills in', () => {
    const ws = book.Sheets['Stock Count'];
    expect(sheet('Stock Count')[0].slice(7, 10)).toEqual(['System Qty', 'Counted Qty', 'Difference']);
    expect(ws.I2).toBeUndefined();
    expect(ws.J2.f).toBe('IF(I2="","",I2-H2)');
  });

  it('puts Barcode and SKU right after the article name on every tab', () => {
    for (const name of ['Current Stock', 'Dead Stock (91+)', 'Stock Count', 'Missing Landing Cost']) {
      expect(sheet(name)[0].slice(0, 4)).toEqual(['Article Code', 'Article Name', 'Barcode', 'SKU']);
    }
    const dead = sheet('Dead Stock (91+)');
    expect(dead[1].slice(2, 4)).toEqual(['100000001', 'K-30-BLA']);
  });

    it('names the file after the day', () => {
    expect(inventoryFilename('2026-11-28')).toBe('inventory-28-11-2026.xlsx');
  });
});
