import { Injectable } from '@angular/core';
import { formatIstDateTime } from '@clothing-erp/shared';
import { ApiService } from '../core/services/api.service';
import { firstValueFrom } from 'rxjs';

interface ReceiptItem {
  name: string;
  variant: string;
  sku: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  taxAmount: number;
  total: number;
  /** Loyalty points redeemed against this line (this line's proportional
   *  share of the bill's total redemption). Undefined/0 when none redeemed. */
  loyaltyPointsRedeemed?: number;
  nonReturnable?: boolean;
  exchangeOnly?: boolean;
  /** §2.4 — line was sold from clearance; show original MRP struck against the
   *  fixed clearance price. */
  isClearance?: boolean;
  /** Original MRP for a clearance line ("was …"). */
  mrp?: number;
}

interface ExchangedItem {
  name: string;
  variant: string;
  sku: string;
  quantity: number;
  unitPrice: number;
  mrp?: number;
  total: number;
}

interface ReceiptPayment {
  method: string;
  amount: number;
  referenceNumber?: string;
}

interface ReceiptData {
  receiptHeader: string | null;
  receiptFooter: string | null;
  returnPolicy: string | null;
  branchName: string;
  branchAddress: string;
  branchPhone: string;
  saleNumber: string;
  date: string;
  cashier: string;
  customer: { name: string; phone: string } | null;
  items: ReceiptItem[];
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  total: number;
  payments: ReceiptPayment[];
  loyaltyPointsEarned: number;
  loyaltyPointsRedeemed: number;
  /** Points the customer can spend once this bill is settled — the wallet
   *  balance AFTER this sale, rewound from the live wallet server-side so a
   *  reprint shows the same number the original print did. Null on a walk-in
   *  bill, which prints no balance line at all. */
  loyaltyPointsBalance?: number | null;
  exchangeCredit?: number;
  exchangeRefund?: number;
  exchangeOriginalSaleNumber?: string | null;
  /** §bug13 — items returned/exchanged against this bill, shown alongside the
   *  newly sold items on the same receipt. */
  exchangedItems?: ExchangedItem[];
  /** §upi — scan-to-pay QR (PNG data URL) with the payable amount pre-filled,
   *  plus its VPA and amount. Null/absent when no store VPA is configured. */
  upiQr?: string | null;
  upiVpa?: string | null;
  upiAmount?: number;
}

interface ReceiptResponse {
  success: boolean;
  data: ReceiptData;
}

@Injectable({ providedIn: 'root' })
export class ReceiptPrintService {
  constructor(private api: ApiService) {}

  // ── Paper geometry ──────────────────────────────────────────────
  // The store runs a 2-inch (58mm) thermal printer. The receipt MUST be laid
  // out natively at this width: if it's designed for 80mm, the printer scales
  // the whole page down to 58mm, which both shrinks the text and blurs it. At
  // 58mm the nominal grid is 32 monospace columns, but this printer's actual
  // imaging area is a bit narrower — 32 cols clipped the right-hand prices, so
  // the grid is trimmed to 27 cols (pulls the price column left, into view, and
  // closes the wide middle gap). Paper width (58mm) is also set in each
  // template's @page / .receipt CSS below.
  private readonly COLS = 27;
  private readonly divider = '='.repeat(this.COLS);
  private readonly thin = '-'.repeat(this.COLS);

  // §bug2 — the printed receipt hides the Tax line until GST compliance is turned
  // on. Resolved per-print from the gstComplianceEnabled setting (default hidden).
  private showGst = false;

  private async fetchGstEnabled(): Promise<boolean> {
    try {
      const res = await firstValueFrom(
        this.api.get<{ data: { enabled: boolean } }>('/settings/gst-compliance')
      );
      return !!res.data?.enabled;
    } catch {
      return false;
    }
  }

  async printReceipt(saleId: number): Promise<void> {
    const res = await firstValueFrom(
      this.api.get<ReceiptResponse>(`/sales/${saleId}/receipt`)
    );
    const receipt = res.data;
    this.showGst = await this.fetchGstEnabled();

    const printWindow = window.open('', '_blank', 'width=420,height=700');
    if (!printWindow) {
      throw new Error('Pop-up blocked. Please allow pop-ups for receipt printing.');
    }

    const html = this.buildReceiptHtml(receipt);
    printWindow.document.write(html);
    printWindow.document.close();
  }

  /**
   * §1.3a — print/show the customer-facing refund/exchange breakup receipt for
   * a completed return. Opens the same print window as a sale receipt.
   */
  async printRefundReceipt(returnId: number): Promise<void> {
    const res = await firstValueFrom(
      this.api.get<{ success: boolean; data: any }>(`/sales/returns/${returnId}/receipt`)
    );
    const r = res.data;
    const printWindow = window.open('', '_blank', 'width=420,height=700');
    if (!printWindow) {
      throw new Error('Pop-up blocked. Please allow pop-ups for receipt printing.');
    }
    printWindow.document.write(this.buildRefundReceiptHtml(r));
    printWindow.document.close();
  }

  private buildRefundReceiptHtml(r: any): string {
    const divider = this.divider;
    const thin = this.thin;
    const line = (l: string, v: string) => l + this.pad(l, v) + v;

    const itemsHtml = (r.items || [])
      .map((it: any) => {
        const head = `${this.esc(it.name)}\n  ${this.esc(it.variant)}  x${it.quantity}`;
        const mrp = line('  Tag/MRP:', this.formatCurrency(it.mrpUnit));
        const adj =
          it.perUnitAdjustment > 0
            ? `\n<span class="discount">${line('  Less adj:', '-' + this.formatCurrency(it.perUnitAdjustment))}</span>`
            : '';
        const net = line('  Net paid:', this.formatCurrency(it.netUnit));
        const ref = `<strong>${line('  Refund:', this.formatCurrency(it.refund))}</strong>`;
        return `<div class="item">${head}\n${mrp}${adj}\n${net}\n${ref}</div>`;
      })
      .join('');

    const breakupHtml = (r.refundBreakup || [])
      .map((b: any) => line(this.formatPaymentMethod(b.method) + ':', this.formatCurrency(b.amount)))
      .join('\n');

    const loyaltyLine =
      r.loyaltyPointsRestored > 0
        ? `\n${line('Points returned:', String(r.loyaltyPointsRestored))}`
        : '';
    const customerLine = r.customer
      ? `Customer: ${this.esc(r.customer.name)}${r.customer.phone ? ' (' + this.esc(r.customer.phone) + ')' : ''}\n`
      : '';
    const title = String(r.type || 'return').toUpperCase() === 'EXCHANGE' ? 'EXCHANGE' : 'REFUND';

    // Same store-identity block as the sale bill: title, store name, address,
    // phone and the Receipt Header (WhatsApp / Instagram), all from Store Settings.
    const headerBlock = [
      divider,
      `<strong>${this.esc(title)} RECEIPT</strong>`,
      `<span class="store-name">${this.esc(r.branchName)}</span>`,
      r.branchAddress ? this.esc(r.branchAddress) : '',
      r.branchPhone ? 'Phone: ' + this.esc(r.branchPhone) : '',
      r.receiptHeader ? this.esc(r.receiptHeader) : '',
      divider,
    ]
      .filter((l) => l)
      .join('\n');

    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>${title} - ${this.esc(r.returnNumber)}</title>
<style>
* { margin:0; padding:0; box-sizing:border-box; }
body { font-family:'Courier New',monospace; font-size:12px; line-height:1.35; color:#000; background:#f5f5f5; display:flex; flex-direction:column; align-items:center; padding:20px; }
.receipt { width:58mm; background:#fff; padding:2mm; white-space:pre-wrap; overflow-wrap:anywhere; box-shadow:0 2px 8px rgba(0,0,0,0.15); }
.center { text-align:center; } .store-name { font-size:15px; font-weight:bold; }
.item { margin:4px 0; } .discount { color:#888; } .mrp { color:#888; } strong { font-weight:bold; }
.actions { margin-top:16px; display:flex; gap:8px; }
.actions button { padding:8px 20px; font-size:13px; border:none; border-radius:4px; cursor:pointer; font-family:'Inter',Arial,sans-serif; }
.btn-print { background:#1a1a2e; color:#fff; } .btn-close { background:#e0e0e0; color:#333; }
@media print { html,body { background:none; padding:0; display:block; color:#000; -webkit-font-smoothing:none; text-rendering:geometricPrecision; -webkit-print-color-adjust:exact; print-color-adjust:exact; } .receipt { box-shadow:none; width:58mm; max-width:58mm; padding:1mm; font-weight:bold; color:#000; } .receipt .discount, .receipt .mrp { color:#000 !important; } .actions { display:none !important; } @page { size:58mm auto; margin:0; } }
</style></head><body>
<div class="receipt"><div class="center">${headerBlock}</div>
${title} #: ${this.esc(r.returnNumber)}
Against Bill: ${this.esc(r.originalSaleNumber)}
Date: ${this.formatDate(r.date)}
Cashier: ${this.esc(r.cashier)}
${customerLine}${thin}

ITEMS RETURNED:
${itemsHtml}
${thin}
<strong>${line('TOTAL ' + title + ':', this.formatCurrency(r.refundTotal))}</strong>
${thin}
REFUNDED VIA:
${breakupHtml}${loyaltyLine}
${thin}
${r.receiptFooter ? '<div class="center">' + this.esc(r.receiptFooter) + '</div>' : ''}
<div class="center">Refund value is derived from the net price paid,
not the tag price.
${divider}</div></div>
<div class="actions">
  <button class="btn-print" onclick="window.print()">Print</button>
  <button class="btn-close" onclick="window.close()">Close</button>
</div>
<script>setTimeout(function(){ window.print(); }, 500);<\/script>
</body></html>`;
  }

  private buildReceiptHtml(r: ReceiptData): string {
    const divider = this.divider;
    const thinDivider = this.thin;

    // Top identity block, all driven by Store Settings (the branch record):
    // a compulsory document title (BILL OF SUPPLY, or TAX INVOICE once GST is
    // turned on), the store name, address, phone and the free-text Receipt
    // Header (used for WhatsApp / Instagram lines). Built as a filtered list so
    // blank fields never leave empty lines.
    const billTitle = this.showGst ? 'TAX INVOICE' : 'BILL OF SUPPLY';
    const headerBlock = [
      divider,
      `<strong>${this.esc(billTitle)}</strong>`,
      `<span class="store-name">${this.esc(r.branchName)}</span>`,
      r.branchAddress ? this.esc(r.branchAddress) : '',
      r.branchPhone ? 'Phone: ' + this.esc(r.branchPhone) : '',
      r.receiptHeader ? this.esc(r.receiptHeader) : '',
      divider,
    ]
      .filter((l) => l)
      .join('\n');

    // Editable Return & Exchange policy (Store Settings → branch.returnPolicy),
    // printed at the very bottom under a bold heading that's larger than the
    // policy lines below it.
    const policyBlock = r.returnPolicy
      ? `${thinDivider}
<div class="policy-title center">Please read the Return &amp; Exchange Policy</div>
<div class="policy-body">${this.esc(r.returnPolicy)}</div>`
      : '';

    const itemsHtml = r.items
      .map((item) => {
        const variantLine = item.variant ? `  ${this.esc(item.variant)}` : '';
        const priceLine = `  ${item.quantity} x ${this.formatCurrency(item.unitPrice)}`;
        const totalStr = this.formatCurrency(item.total);
        // KAN-39: the line's final amount is underlined for a quick read of the bill.
        const padded = priceLine + this.pad(priceLine, totalStr) + `<u>${totalStr}</u>`;
        // Print the tag MRP against what was actually charged whenever the two
        // differ — not only on clearance, which is all this used to do.
        //
        // Since the POS began charging the Sale Price (MRP − 10%) rather than
        // the MRP, an ordinary line printed its price twice —
        // "1 x ₹550.00   ₹550.00" — and the ₹60 the customer saved appeared
        // nowhere until the bill total. Show it on the line that earned it.
        let mrpLine = '';
        if (item.mrp && item.mrp > item.unitPrice) {
          const mrpLabel = item.isClearance ? '  MRP (clearance):' : '  MRP:';
          const mrpStr = this.formatCurrency(item.mrp);
          mrpLine = `\n<span class="mrp">${mrpLabel}${this.pad(mrpLabel, mrpStr)}${mrpStr}</span>`;
        }
        // §2.4/bug8 — a clearance line is still flagged as such; the MRP it was
        // marked down from is now on the line above rather than repeated here.
        let clearanceLine = '';
        if (item.isClearance && !mrpLine) {
          clearanceLine = `\n<span class="discount">  CLEARANCE</span>`;
        }
        let discountLine = '';
        if (item.discount > 0) {
          const discStr = `-${this.formatCurrency(item.discount)}`;
          const discLabel = '    Disc:';
          discountLine = `\n<span class="discount">${discLabel}${this.pad(discLabel, discStr)}${discStr}</span>`;
        }
        // Per-item loyalty points redeemed — this line's share of the bill's
        // redemption, so the customer sees which items the points came off.
        let loyaltyLine = '';
        if (item.loyaltyPointsRedeemed && item.loyaltyPointsRedeemed > 0) {
          const lpStr = `-${item.loyaltyPointsRedeemed} pts`;
          const lpLabel = '    Loyalty:';
          loyaltyLine = `\n<span class="discount">${lpLabel}${this.pad(lpLabel, lpStr)}${lpStr}</span>`;
        }
        // §1.2 — flag non-returnable / exchange-only goods on the printed bill.
        let flagLine = '';
        if (item.nonReturnable) {
          flagLine = `\n<span class="flag">  ** NON-RETURNABLE **</span>`;
        } else if (item.exchangeOnly) {
          flagLine = `\n<span class="flag">  ** EXCHANGE ONLY **</span>`;
        }
        // MRP sits ABOVE the rate/amount line, the order an Indian bill reads in.
        return `<div class="item">${this.esc(item.name)}${variantLine ? '\n' + variantLine : ''}${mrpLine}\n${padded}${clearanceLine}${discountLine}${loyaltyLine}${flagLine}</div>`;
      })
      .join('');

    // §bug13 — items returned/exchanged against this bill. Printed as their own
    // block right under the sold items so the customer sees both halves of the
    // swap on one receipt (e.g. bill W0019). Values are the net credit given.
    let exchangedBlock = '';
    if (r.exchangedItems && r.exchangedItems.length > 0) {
      const rows = r.exchangedItems
        .map((it) => {
          const variantLine = it.variant ? `  ${this.esc(it.variant)}` : '';
          const mrpLine = it.mrp ? `\n  MRP ${this.formatCurrency(it.mrp)}` : '';
          const priceLine = `  ${it.quantity} x ${this.formatCurrency(it.unitPrice)}`;
          const totalStr = `-${this.formatCurrency(it.total)}`;
          const padded = priceLine + this.pad(priceLine, totalStr) + totalStr;
          return `<div class="item">${this.esc(it.name)}${variantLine ? '\n' + variantLine : ''}${mrpLine}\n${padded}</div>`;
        })
        .join('');
      const heading = r.exchangeOriginalSaleNumber
        ? `EXCHANGED (vs ${this.esc(r.exchangeOriginalSaleNumber)}):`
        : 'ITEMS EXCHANGED (returned):';
      exchangedBlock = `${thinDivider}\n${heading}\n${rows}`;
    }

    // §1.2 — legend below the items if any line carries a sale-policy flag.
    const hasNonReturnable = r.items.some((i) => i.nonReturnable);
    const hasExchangeOnly = r.items.some((i) => !i.nonReturnable && i.exchangeOnly);
    let policyNote = '';
    if (hasNonReturnable || hasExchangeOnly) {
      const notes: string[] = [];
      if (hasNonReturnable) notes.push('** NON-RETURNABLE items cannot be returned or exchanged.');
      if (hasExchangeOnly) notes.push('** EXCHANGE ONLY items can be exchanged but not refunded.');
      policyNote = `\n${thinDivider}\n<span class="flag">${notes.map((t) => this.esc(t)).join('\n')}</span>`;
    }

    // Total quantity of items across all lines, shown on the bill.
    const totalQty = r.items.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0);
    const qtyLabel = 'Total Qty:';
    const qtyVal = String(totalQty);
    const totalQtyLine = qtyLabel + this.pad(qtyLabel, qtyVal) + qtyVal;

    // Aggregate tag MRP (Σ mrp × qty), each line floored at its charged price so
    // a missing or stale MRP can never show as a negative saving. This is the
    // subtotal the bill prints: an Indian retail bill starts at MRP and works
    // down, so `Subtotal − Price saving` lands on what was actually charged
    // (`r.subtotal`, the stored gross), and the discount rows carry on from there.
    const totalMrpAmt = r.items.reduce(
      (sum, i) =>
        sum + Math.max(Number(i.mrp) || 0, Number(i.unitPrice) || 0) * (Number(i.quantity) || 0),
      0
    );
    const mrpSaving = Math.max(0, Math.round((totalMrpAmt - Number(r.subtotal)) * 100) / 100);

    const subtotalLabel = 'Subtotal:';
    const subtotalVal = this.formatCurrency(totalMrpAmt);
    const subtotalLine = subtotalLabel + this.pad(subtotalLabel, subtotalVal) + `<u>${subtotalVal}</u>`;

    // Only printed when there is a gap, so a bill charged at MRP reads as before.
    let priceSavingLine = '';
    if (mrpSaving > 0) {
      const psLabel = 'Price saving:';
      const psVal = `-${this.formatCurrency(mrpSaving)}`;
      priceSavingLine = `\n<span class="discount">${psLabel}${this.pad(psLabel, psVal)}${psVal}</span>`;
    }

    let discountLine = '';
    if (r.discountAmount > 0) {
      const discLabel = 'Discount:';
      const discVal = `-${this.formatCurrency(r.discountAmount)}`;
      discountLine = `\n${discLabel}${this.pad(discLabel, discVal)}${discVal}`;
    }

    // Tax line only when GST compliance is on. Carries its own leading newline so
    // that when hidden it leaves no blank line on the receipt.
    const taxLabel = 'Tax:';
    const taxVal = this.formatCurrency(r.taxAmount);
    const taxLine = this.showGst ? `\n${taxLabel}${this.pad(taxLabel, taxVal)}${taxVal}` : '';

    const totalLabel = 'TOTAL:';
    const totalVal = this.formatCurrency(r.total);
    const totalLine = `<strong>${totalLabel}${this.pad(totalLabel, totalVal)}<u>${totalVal}</u></strong>`;

    // "You Saved" = aggregate tag MRP (Σ mrp × qty) − the bill total (after all
    // item- and bill-level discounts). Shown prominently when there's a saving.
    // Bigger than the "Price saving" line above, which stops at the Sale Price.
    const savedAmount = Math.max(0, Math.round((totalMrpAmt - Number(r.total)) * 100) / 100);
    const savedLine =
      savedAmount > 0
        ? `\n<div class="saved">You Saved <u>${this.formatCurrency(savedAmount)}</u></div>`
        : '';

    // Exchange: goods returned and credited against this bill.
    const exchangeCredit = r.exchangeCredit || 0;
    const exchangeRefund = r.exchangeRefund || 0;
    let exchangeLines = '';
    if (exchangeCredit > 0) {
      const cLabel = 'Exchange credit:';
      const cVal = `-${this.formatCurrency(exchangeCredit)}`;
      let block = `\n${cLabel}${this.pad(cLabel, cVal)}${cVal}`;
      if (r.exchangeOriginalSaleNumber) {
        block += `\n  vs ${this.esc(r.exchangeOriginalSaleNumber)}`;
      }
      if (exchangeRefund > 0) {
        const rLabel = 'REFUND:';
        const rVal = this.formatCurrency(exchangeRefund);
        block += `\n<strong>${rLabel}${this.pad(rLabel, rVal)}${rVal}</strong>`;
      } else {
        const nLabel = 'Net Payable:';
        const nVal = this.formatCurrency(Math.max(0, r.total - exchangeCredit));
        block += `\n<strong>${nLabel}${this.pad(nLabel, nVal)}${nVal}</strong>`;
      }
      exchangeLines = block;
    }

    const paymentsHtml = r.payments
      .map((p) => {
        const methodLabel = this.formatPaymentMethod(p.method);
        const amtStr = this.formatCurrency(p.amount);
        let line = methodLabel + this.pad(methodLabel, amtStr) + amtStr;
        if (p.referenceNumber) {
          line += `\n  Ref: ${this.esc(p.referenceNumber)}`;
        }
        return line;
      })
      .join('\n');

    const amountDue = Math.max(0, r.total - exchangeCredit);
    const changeAmount = r.payments.reduce((sum, p) => sum + p.amount, 0) - amountDue;
    let changeLine = '';
    if (changeAmount > 0.01) {
      const changeLabel = 'Change:';
      const changeVal = this.formatCurrency(changeAmount);
      changeLine = `\n${changeLabel}${this.pad(changeLabel, changeVal)}${changeVal}`;
    }

    // Loyalty block. Mirrors `loyaltyReceiptRows()` in the backend's
    // `sales/receipt-loyalty.ts` so the thermal bill and the shared PDF always
    // quote the same points. A walk-in bill has no balance at all (null), and a
    // customer bill with nothing earned, redeemed or saved up prints no block
    // rather than a row of zeroes — but once the block shows, the balance is
    // printed even at zero: "none left" is the honest answer to a bill that
    // just spent the lot.
    const balance = r.loyaltyPointsBalance == null ? null : Number(r.loyaltyPointsBalance);
    let loyaltySection = '';
    if (r.loyaltyPointsEarned > 0 || r.loyaltyPointsRedeemed > 0 || (balance !== null && balance > 0)) {
      let lines = '';
      const addLine = (label: string, value: string) => {
        if (lines) lines += '\n';
        lines += label + this.pad(label, value) + value;
      };
      if (r.loyaltyPointsEarned > 0) {
        addLine('Points Earned:', String(r.loyaltyPointsEarned));
      }
      if (r.loyaltyPointsRedeemed > 0) {
        addLine('Points Redeemed:', String(r.loyaltyPointsRedeemed));
      }
      if (balance !== null) {
        addLine('Points Balance:', String(balance));
      }
      loyaltySection = `\n${thinDivider}\n${lines}`;
    }

    const customerLine = r.customer
      ? `Customer: ${this.esc(r.customer.name)}${r.customer.phone ? ' (' + this.esc(r.customer.phone) + ')' : ''}\n`
      : '';

    // §upi — scan-to-pay QR (amount pre-filled). Server sends it as a PNG data
    // URL only when a store VPA is set, so this block is empty otherwise.
    // KAN-39: compact. The lines under the QR carry no leading newline, which
    // after the image would print as a blank line.
    // KAN-39: the QR sits beside its text rather than above it, at 72px
    // (about 19 mm), which still scans from a phone held near the bill.
    const upiBlock = r.upiQr
      ? `${thinDivider}\n<div class="upi"><img src="${r.upiQr}" class="upi-qr" alt="UPI QR" /><div class="upi-text">SCAN TO PAY · UPI${
          r.upiVpa ? '\n' + this.esc(r.upiVpa) : ''
        }\nAmount: ${this.formatCurrency(r.upiAmount || 0)}</div></div>`
      : '';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Receipt - ${this.esc(r.saleNumber)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }

    body {
      font-family: 'Courier New', Courier, monospace;
      font-size: 12px;
      line-height: 1.2;
      color: #000;
      background: #f5f5f5;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 20px;
    }

    .receipt {
      width: 58mm;
      background: #fff;
      padding: 2mm;
      white-space: pre-wrap;
      word-wrap: break-word;
      overflow-wrap: anywhere;
      box-shadow: 0 2px 8px rgba(0,0,0,0.15);
    }

    .center { text-align: center; }
    .store-name { font-size: 15px; font-weight: bold; }
    .item { margin: 1px 0; }
    .discount { color: #888; }
    .mrp { color: #888; }
    .flag { font-weight: bold; }
    .saved { text-align: center; font-weight: bold; font-size: 14px; margin: 1px 0 0; }
    .upi { display: flex; align-items: center; gap: 6px; font-weight: bold; margin: 2px 0; }
    .upi-text { font-size: 10px; min-width: 0; }
    .upi-qr { flex: none; width: 72px; height: 72px; image-rendering: pixelated; }
    strong { font-weight: bold; }
    /* Return & Exchange policy: heading larger than the fine-print body. */
    .policy-title { font-size: 13px; font-weight: bold; margin-top: 1mm; }
    .policy-body { font-size: 10px; line-height: 1.2; }

    .actions {
      margin-top: 16px;
      display: flex;
      gap: 8px;
    }

    .actions button {
      padding: 8px 20px;
      font-size: 13px;
      border: none;
      border-radius: 4px;
      cursor: pointer;
      font-family: 'Inter', Arial, sans-serif;
    }

    .btn-print {
      background: #1a1a2e;
      color: #fff;
    }
    .btn-print:hover { background: #16213e; }

    .btn-close {
      background: #e0e0e0;
      color: #333;
    }
    .btn-close:hover { background: #ccc; }

    @media print {
      /* Thermal heads are 1-bit: grayscale anti-aliased strokes get dithered
         into an unreadable stipple. Force pure black and a heavier weight so
         every glyph survives as solid dots (the bold TOTAL line already prints
         cleanly — this lifts the rest to the same legibility). Kept as real
         text so the on-screen/PDF copy stays crisp and resolution-independent. */
      html, body {
        background: none;
        padding: 0;
        display: block;
        color: #000;
        -webkit-font-smoothing: none;
        text-rendering: geometricPrecision;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      .receipt {
        box-shadow: none;
        width: 58mm;
        max-width: 58mm;
        padding: 1mm;
        font-weight: bold;
        color: #000;
      }
      .receipt .discount, .receipt .mrp { color: #000 !important; }
      .actions { display: none !important; }

      @page {
        size: 58mm auto;
        margin: 0;
      }
    }
  </style>
</head>
<body>

<!-- KAN-39: compact bill. In pre-wrap a newline straight after a block prints
     as a blank line, so text that follows a </div> starts on the same line. -->
<div class="receipt"><div class="center">${headerBlock}</div>Sale #: ${this.esc(r.saleNumber)}
Date: ${this.formatDate(r.date)}
Cashier: ${this.esc(r.cashier)}
${customerLine}${thinDivider}
ITEMS:
${itemsHtml}${exchangedBlock}${thinDivider}
${totalQtyLine}
${subtotalLine}${priceSavingLine}${discountLine}${taxLine}
${thinDivider}
${totalLine}${exchangeLines}${savedLine || '\n'}${thinDivider}
PAYMENT:
${paymentsHtml}${changeLine}${loyaltySection}${policyNote}${upiBlock || policyBlock ? '\n' + upiBlock + policyBlock : ''}
</div>

<div class="actions">
  <button class="btn-print" onclick="window.print()">Print Receipt</button>
  <button class="btn-close" onclick="window.close()">Close</button>
</div>

<script>
  setTimeout(function() { window.print(); }, 500);
<\/script>

</body>
</html>`;
  }

  private formatCurrency(amount: number): string {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 2,
    }).format(amount || 0);
  }

  /** DD-MM-YYYY, h:mm am in India time, whatever the device's clock says. */
  private formatDate(date: string): string {
    return formatIstDateTime(date);
  }

  private formatPaymentMethod(method: string): string {
    if (!method) return 'Payment';
    return method.charAt(0).toUpperCase() + method.slice(1).toLowerCase();
  }

  /** Pad with spaces to right-align value on a 40-char wide receipt line */
  private pad(left: string, right: string, width: number = this.COLS): string {
    const gap = width - left.length - right.length;
    return gap > 0 ? ' '.repeat(gap) : ' ';
  }

  /** Escape HTML entities */
  private esc(str: string): string {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
