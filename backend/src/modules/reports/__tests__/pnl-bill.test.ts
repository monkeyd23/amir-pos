import { customerName, refundTenders, refundText, saleTenders, tenderText } from '../pnl-bill';

const paid = (method: string, amount: number, status = 'completed') => ({ method, amount, status });

describe('P&L bill payment mode (KAN-10)', () => {
  it('names the single mode of a bill paid one way', () => {
    expect(tenderText(saleTenders([paid('upi', 1050.43)], 0))).toBe('UPI');
    expect(tenderText(saleTenders([paid('cash', 500), paid('cash', 200)], 0))).toBe('Cash');
  });

  it('lists every part of a split bill, Cash, UPI, Card in that order', () => {
    const parts = saleTenders([paid('card', 300), paid('upi', 700), paid('cash', 500)], 0);
    expect(tenderText(parts)).toBe('Cash 500 + UPI 700 + Card 300');
    expect(parts.map((p) => p.amount)).toEqual([500, 700, 300]);
  });

  it('keeps paise and Indian grouping in a split', () => {
    expect(tenderText(saleTenders([paid('cash', 12500.5), paid('upi', 100000)], 0))).toBe('Cash 12,500.50 + UPI 1,00,000');
  });

  it('ignores payments that did not go through', () => {
    expect(tenderText(saleTenders([paid('upi', 900, 'failed'), paid('cash', 900)], 0))).toBe('Cash');
  });

  it('shows an exchange credit as its own part, so the parts add up to the bill', () => {
    expect(tenderText(saleTenders([paid('upi', 300.08)], 900.39))).toBe('UPI 300.08 + Exchange credit 900.39');
    expect(tenderText(saleTenders([], 850))).toBe('Exchange credit');
  });

  it('reads a refund as money going back', () => {
    expect(refundText(refundTenders([{ method: 'upi', amount: 1450.07 }]))).toBe('Refund: UPI');
    expect(refundText(refundTenders([{ method: 'cash', amount: 500 }, { method: 'upi', amount: 200 }]))).toBe(
      'Refund: Cash 500 + UPI 200'
    );
    expect(refundText(refundTenders(null))).toBe('');
  });

  it('calls a bill with no customer a walk-in', () => {
    expect(customerName(null)).toBe('Walk-in');
    expect(customerName({ firstName: ' ', lastName: null })).toBe('Walk-in');
    expect(customerName({ firstName: 'Zakiya', lastName: 'Shaikh' })).toBe('Zakiya Shaikh');
    expect(customerName({ firstName: 'SAHID', lastName: null })).toBe('SAHID');
  });
});
