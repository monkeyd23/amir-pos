import {
  agingBreakdown,
  agingBucket,
  bucketTotals,
  byAgeDescending,
  OTHER_SIZES,
  SIZE_ROWS,
  sizeRow,
  StockRow,
  stockTotals,
} from '@clothing-erp/shared';

const row = (over: Partial<StockRow>): StockRow => ({
  variantId: 1, articleCode: '001', name: 'Kurti', category: 'Kurtis', size: '30', color: 'Black', barcode: '100000001', sku: 'K-30-BLA', qty: 1,
  costPrice: 400, landingCost: 435, sellingPrice: 800, mrp: 890, purchaseDate: '2026-11-01', lastSaleDate: null,
  ageDays: 10, bucket: '0-30', stockValue: 435, ...over,
});

describe('Inventory report rules (KAN-11)', () => {
  it('puts each age in its fixed bucket, edges included', () => {
    expect([0, 30, 31, 45, 46, 60, 61, 90, 91, 400].map(agingBucket)).toEqual([
      '0-30', '0-30', '31-45', '31-45', '46-60', '46-60', '61-90', '61-90', '91+', '91+',
    ]);
  });

  it('groups sizes 12 to 40 by name and everything else as Other sizes', () => {
    expect(SIZE_ROWS[0]).toBe('12');
    expect(SIZE_ROWS[SIZE_ROWS.length - 1]).toBe('40');
    expect(sizeRow('26')).toBe('26');
    expect(sizeRow(' 40 ')).toBe('40');
    expect(['2-3(18)', '10-12Y (32)', '18/20', 'Free', '42', ''].map(sizeRow)).toEqual(Array(6).fill(OTHER_SIZES));
  });

  it('counts pieces of every row but value only where there is a landing cost', () => {
    const rows = [row({ qty: 2, stockValue: 870 }), row({ variantId: 2, qty: 3, landingCost: null, stockValue: null })];
    expect(stockTotals(rows)).toEqual({ pieces: 5, value: 870, missingLandingCost: 1, rows: 2 });
  });

  it('totals pieces and value per bucket', () => {
    const t = bucketTotals([
      row({ bucket: '91+', qty: 2, stockValue: 900 }),
      row({ bucket: '91+', qty: 1, stockValue: null }),
      row({ bucket: '31-45', qty: 1, stockValue: 435 }),
    ]);
    expect(t['91+']).toEqual({ pieces: 3, value: 900 });
    expect(t['31-45']).toEqual({ pieces: 1, value: 435 });
    expect(t['0-30']).toEqual({ pieces: 0, value: 0 });
  });

  it('lists every size row, empty or not, and categories A to Z', () => {
    const rows = [row({ size: '26', category: 'Suits' }), row({ size: '2-3(18)', category: 'Frocks', bucket: '91+' })];
    const bySize = agingBreakdown(rows, 'size');
    expect(bySize.map((r) => r.key)).toEqual([...SIZE_ROWS, OTHER_SIZES]);
    expect(bySize.find((r) => r.key === OTHER_SIZES)!.cells['91+'].pieces).toBe(1);
    expect(agingBreakdown(rows, 'category').map((r) => r.key)).toEqual(['Frocks', 'Suits']);
    expect(agingBreakdown(rows, 'overall')).toEqual([expect.objectContaining({ key: 'Overall', total: { pieces: 2, value: 870 } })]);
  });

  it('sorts the detail oldest first', () => {
    const sorted = [row({ variantId: 1, ageDays: 5 }), row({ variantId: 2, ageDays: 200 }), row({ variantId: 3, ageDays: 40 })].sort(byAgeDescending);
    expect(sorted.map((r) => r.ageDays)).toEqual([200, 40, 5]);
  });
});
