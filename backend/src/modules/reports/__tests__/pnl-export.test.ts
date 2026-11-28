import * as XLSX from 'xlsx';
import { pnlFilename, pnlWorkbook } from '../pnl-export';

const row = (over: Record<string, unknown>) => ({
  sno: 1, billNo: 'W0489', customerName: 'SAHID', customerPhone: '0987654321', paymentMode: 'UPI', payments: [],
  itemName: 'Kurti 30 Black', sku: 'K-30', barcode: '100000001', quantity: 1, purchaseRate: 400, saleRate: 820,
  grossAmount: 820, netAmount: 700, totalPurchaseValue: 435, totalSaleValue: 700, gst: 0, profitLoss: 265,
  profitLossPct: 60.92, landingCost: 435, markupPct: 88.51, grossProfitMarginPct: 37.86, discountPct: 14.63,
  isReturn: false, costKnown: true, ...over,
});

const report = (showGst: boolean) =>
  ({
    period: { startDate: '2026-11-01', endDate: '2026-11-28' },
    showGst,
    rows: [
      row({}),
      row({ sno: 2, billNo: 'W0411', customerName: 'Walk-in', customerPhone: '', paymentMode: 'Cash 500 + UPI 338.19',
        netAmount: 838.19, totalPurchaseValue: null, profitLoss: null, landingCost: null, profitLossPct: null,
        markupPct: null, grossProfitMarginPct: null, costKnown: false }),
    ],
    totals: { quantity: 2, grossAmount: 1640, netAmount: 1538.19, totalPurchaseValue: 435, totalSaleValue: 1538.19,
      gst: 0, profitLoss: 265, profitLossPct: 60.92, markupPct: 88.51, grossProfitMarginPct: 37.86, discountPct: 6.2,
      costedNetAmount: 700, uncostedLines: 1 },
  }) as any;

const read = (buf: Buffer) => {
  const wb = XLSX.read(buf, { type: 'buffer' });
  return XLSX.utils.sheet_to_json<(string | number | null)[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: null });
};

describe('P&L Excel export (KAN-10)', () => {
  it('carries every row and column of the report, with the totals', () => {
    const sheet = read(pnlWorkbook(report(false)));
    expect(sheet[0][0]).toBe('Profit & Loss, 01-11-2026 to 28-11-2026');
    expect(sheet[1][0]).toMatch(/^1 line has no cost recorded/);
    const header = sheet[2];
    expect(header.slice(0, 5)).toEqual(['SNo', 'Bill No', 'Customer Name', 'Customer Mobile', 'Payment Mode']);
    expect(header).not.toContain('GST');
    const col = (name: string) => header.indexOf(name);

    const [first, second, totals] = sheet.slice(3);
    expect(first[col('Customer Mobile')]).toBe('0987654321'); // a string, leading zero kept
    expect(first[col('Gross Profit')]).toBe(265);
    expect(second[col('Customer Name')]).toBe('Walk-in');
    expect(second[col('Payment Mode')]).toBe('Cash 500 + UPI 338.19');
    expect(second[col('Gross Profit')]).toBeNull(); // no cost: empty, as the screen shows a dash
    expect(totals[0]).toBe('Grand Totals · Wtd Avg');
    expect(totals[col('Net Amount')]).toBe(1538.19);
    expect(totals[col('Gross Profit')]).toBe(265);
    expect(sheet).toHaveLength(6);
  });

  it('adds the GST columns only when the report shows them', () => {
    const header = read(pnlWorkbook(report(true)))[2];
    expect(header).toEqual(expect.arrayContaining(['Total Sale Value', 'GST']));
  });

  it('names the file after the dates', () => {
    expect(pnlFilename(report(false))).toBe('pnl-01-11-2026-to-28-11-2026.xlsx');
  });
});
