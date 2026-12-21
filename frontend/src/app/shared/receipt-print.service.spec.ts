import { ReceiptPrintService } from './receipt-print.service';

/** KAN-39: the thermal bill is compact. */
describe('ReceiptPrintService compact bill', () => {
  const receipt = (extra: Record<string, unknown> = {}) => ({
    saleNumber: 'W0412',
    date: '2026-12-20T10:30:00Z',
    cashier: 'Aamir',
    customer: null,
    branchName: "SABIHA'S ETHNIC",
    branchAddress: 'Pune',
    branchPhone: null,
    receiptHeader: null,
    items: [{ name: 'KURTA', variant: 'M / Red', sku: 'x', quantity: 1, unitPrice: 899, mrp: 999, discount: 0, taxAmount: 0, total: 899 }],
    subtotal: 899,
    discountAmount: 0,
    taxAmount: 0,
    total: 899,
    payments: [{ method: 'cash', amount: 899 }],
    loyaltyPointsEarned: 0,
    loyaltyPointsRedeemed: 0,
    loyaltyPointsBalance: null,
    upiQr: 'data:image/png;base64,AAAA',
    upiVpa: 'shop@upi',
    upiAmount: 899,
    receiptFooter: 'See You Soon: Because One Visit is Not Enough',
    returnPolicy: 'Exchange within 15 days.',
    ...extra,
  });
  const html = (extra?: Record<string, unknown>): string =>
    (new ReceiptPrintService({} as any) as any).buildReceiptHtml(receipt(extra));
  const body = (h: string) => h.slice(h.indexOf('<div class="receipt">'), h.indexOf('<div class="actions">')).trimEnd();

  it('prints a 72px QR beside the UPI id and amount', () => {
    const h = html();
    expect(h).toContain('width: 72px; height: 72px');
    expect(body(h)).toContain('shop@upi');
    expect(body(h)).toContain('Amount:');
  });

  it('underlines each line amount, the subtotal, the total and You Saved', () => {
    const b = body(html());
    expect(b).toMatch(/1 x ₹899\.00\s+<u>₹899\.00<\/u>/);
    expect(b).toMatch(/Subtotal:\s+<u>₹999\.00<\/u>/);
    expect(b).toMatch(/TOTAL:\s+<u>₹899\.00<\/u>/);
    expect(b).toContain('You Saved <u>₹100.00</u>');
  });

  it('drops the footer box and the thank-you line, keeps the policy', () => {
    const b = body(html());
    expect(b).not.toContain('See You Soon');
    expect(b).not.toContain('Thank you for shopping');
    expect(b).toContain('Exchange within 15 days.');
  });

  it('leaves no blank lines between sections', () => {
    const b = body(html());
    expect(b).not.toMatch(/\n\s*\n/);
    expect(b).toMatch(/<\/div>Sale #: W0412/);
    expect(b).toContain('\nITEMS:\n');
    expect(b).toContain('\nPAYMENT:\n');
  });

  it('ends cleanly with neither a QR nor a policy', () => {
    const b = body(html({ upiQr: null, returnPolicy: null }));
    expect(b).not.toMatch(/\n\s*\n/);
    expect(b.trimEnd().endsWith('</div>')).toBeTrue();
  });
});
