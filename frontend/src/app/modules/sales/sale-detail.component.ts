import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { StatusBadgeComponent } from '../../shared/status-badge/status-badge.component';
import { LoadingSpinnerComponent } from '../../shared/loading-spinner/loading-spinner.component';
import { ReturnDialogComponent } from './return-dialog.component';
import { ReceiptPrintService } from '../../shared/receipt-print.service';
import { AuthService } from '../../core/services/auth.service';
import { ReturnWindow, formatDdMmYyyy, formatIstDateTime, refundRule, returnWindowClosedMessage } from '@clothing-erp/shared';

interface SaleItem {
  id: number;
  variant?: {
    product?: { name: string; nonReturnable?: boolean; exchangeOnly?: boolean };
    size?: string;
    color?: string;
    sku?: string;
  };
  productName?: string;
  name?: string;
  quantity: number;
  unitPrice: number;
  subtotal?: number;
  returnedQuantity?: number;
  agentId?: number | null;
  agent?: { id: number; firstName: string; lastName: string } | null;
  // §1.2 / Bug#4 — per-line "sold as-is" flag set at billing. Blocks refund/
  // return (exchange is still allowed at the POS counter).
  nonReturnable?: boolean;
  // §2.4 — sold from clearance. Carries nonReturnable too, but unlike a
  // cashier's as-is sale it CAN be refunded once a Manager or Owner enters the
  // Owner PIN, so it stays on the refund list.
  isClearance?: boolean;
}

interface SaleReturn {
  id: number;
  items: any[];
  reason?: string;
  condition?: string;
  refundAmount: number;
  createdAt: string;
}

interface ExchangeReturn {
  id: number;
  returnNumber: string;
  total: number | string;
  originalSale?: { id: number; saleNumber: string } | null;
  items: Array<{
    quantity: number;
    unitPrice: number | string;
    condition?: string;
    variant?: { size?: string; color?: string; product?: { name?: string } };
  }>;
}

interface Sale {
  id: number;
  saleNumber: string;
  customer: {
    id: number;
    firstName: string;
    lastName: string;
    email?: string;
    phone?: string;
    address?: string;
  } | null;
  user: { firstName: string; lastName: string } | null;
  items: SaleItem[];
  returns: SaleReturn[];
  total: number;
  subtotal?: number;
  taxAmount?: number | string;
  discountAmount?: number | string;
  manualDiscountAmount?: number | string;
  specialDiscountAmount?: number | string;
  loyaltyDiscountAmount?: number | string;
  loyaltyPointsRedeemed?: number;
  payments?: { id?: number; method: string; amount: string | number; referenceNumber?: string; identifier?: string }[];
  paymentMethod?: string;
  status: string;
  createdAt: string;
  notes?: string;
  exchangeCreditAmount?: number | string | null;
  exchangeReturnId?: number | null;
  exchangeReturn?: ExchangeReturn | null;
  returnWindow?: ReturnWindow | null;
}

interface SaleResponse {
  success: boolean;
  data: Sale;
}

@Component({
  selector: 'app-sale-detail',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    StatusBadgeComponent,
    LoadingSpinnerComponent,
    ReturnDialogComponent,
  ],
  templateUrl: './sale-detail.component.html',
})
export class SaleDetailComponent implements OnInit {
  sale: Sale | null = null;
  loading = true;
  showReturnDialog = false;
  agents: Array<{ id: number; name: string }> = [];
  gstEnabled = false;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private api: ApiService,
    private notify: NotificationService,
    private receiptPrint: ReceiptPrintService,
    private auth: AuthService
  ) {}

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.loadSale(id);
    }
    this.loadAgents();
    this.loadGstCompliance();
  }

  private loadGstCompliance(): void {
    this.api.get<{ success: boolean; data: { enabled: boolean } }>('/settings/gst-compliance').subscribe({
      next: (res) => {
        this.gstEnabled = res.data.enabled;
      },
      error: () => {
        this.gstEnabled = false;
      },
    });
  }

  private loadAgents(): void {
    this.api.get<any>('/employees').subscribe({
      next: (res: any) => {
        this.agents = (res.data ?? [])
          .filter((e: any) => e.isActive)
          .map((e: any) => ({
            id: e.id,
            name: `${e.firstName} ${e.lastName}`.trim(),
          }));
      },
    });
  }

  onAgentChange(item: SaleItem, agentId: number | null): void {
    if (!this.sale) return;
    this.api
      .put<any>(`/sales/${this.sale.id}/agents`, {
        items: [{ saleItemId: item.id, agentId }],
      })
      .subscribe({
        next: () => {
          item.agentId = agentId;
          this.notify.success('Agent updated');
        },
        error: () => this.notify.error('Failed to update agent'),
      });
  }

  // Salesperson for the WHOLE bill selected in the header dropdown.
  bulkAgentId: number | null = null;

  /**
   * Assign one salesperson to every line of the sale in a single call. Uses the
   * bulk mode of PUT /sales/:id/agents ({ agentId }) which the backend applies
   * to all sale items at once.
   */
  applyBulkAgent(): void {
    if (!this.sale || this.bulkAgentId == null) return;
    const agentId = this.bulkAgentId;
    this.api
      .put<any>(`/sales/${this.sale.id}/agents`, { agentId })
      .subscribe({
        next: () => {
          this.sale!.items.forEach((it) => (it.agentId = agentId));
          const name = this.agents.find((a) => a.id === agentId)?.name ?? 'agent';
          this.notify.success(`All lines assigned to ${name}`);
        },
        error: () => this.notify.error('Failed to assign salesperson'),
      });
  }

  loadSale(id: string): void {
    this.loading = true;
    this.api.get<SaleResponse>(`/sales/${id}`).subscribe({
      next: (res) => {
        this.sale = res.data;
        this.loading = false;
      },
      error: () => {
        this.notify.error('Failed to load sale details');
        this.loading = false;
      },
    });
  }

  goBack(): void {
    this.router.navigate(['/sales']);
  }

  printReceipt(): void {
    if (this.sale) {
      this.receiptPrint.printReceipt(this.sale.id);
    }
  }

  formatCurrency(amount: number): string {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 0,
    }).format(amount || 0);
  }

  formatDate(dateStr: string): string {
    return dateStr ? formatIstDateTime(dateStr) : '-';
  }

  formatStatus(value: string): string {
    if (!value) return '';
    return value
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(' ');
  }

  getPaymentMethod(): string {
    if (!this.sale) return '';
    return this.sale.payments?.[0]?.method || this.sale.paymentMethod || '';
  }

  formatPaymentMethod(method: string): string {
    if (!method) return '-';
    return method.toUpperCase();
  }

  getProductName(item: SaleItem): string {
    return item.variant?.product?.name || item.productName || item.name || 'Unknown Product';
  }

  /** Line subtotal. For a clearance line this is what was actually charged
   *  (the fixed clearance price captured on the sale item), NOT the variant's
   *  display Sale Price. Otherwise quantity × Sale Price (§13.3 list price). */
  getItemSubtotal(item: SaleItem): number {
    if ((item as any)?.isClearance) {
      const total = (item as any)?.total;
      return total != null ? this.num(total) : this.num(item.unitPrice) * this.num(item.quantity);
    }
    return this.salePriceOf(item) * this.num(item.quantity);
  }

  /** Tag/MRP price for a line: the MRP snapshotted at sale time → variant
   *  override → product MRP → base price → billed unit price (last-resort
   *  fallback). The snapshot keeps historical bills correct even if the
   *  variant's MRP is later edited. Works for sale items and return items. */
  mrpOf(item: any): number {
    if (item?.mrp != null) return Number(item.mrp);
    const v = item?.variant;
    const raw = v?.mrpOverride ?? v?.product?.mrp ?? v?.product?.basePrice;
    return raw != null ? Number(raw) : this.num(item?.unitPrice);
  }

  /** Sale Price for a line. §2.4 — a clearance line was charged its fixed
   *  clearance price, so show the actual billed unitPrice (NOT the variant's
   *  display Sale Price). Otherwise (§13.3) the stored list price = MRP − 10%:
   *  variant.priceOverride → product.basePrice. */
  salePriceOf(item: any): number {
    if (item?.isClearance) return this.num(item?.unitPrice);
    const v = item?.variant;
    const raw = v?.priceOverride ?? v?.product?.basePrice;
    return raw != null ? Number(raw) : this.mrpOf(item);
  }

  /** Sum of line MRPs (tag price × qty) across the whole bill. */
  get totalMrp(): number {
    return (this.sale?.items || []).reduce(
      (sum: number, it: any) => sum + this.mrpOf(it) * this.num(it.quantity),
      0
    );
  }

  /** Sum of line Sale Prices (MRP − 10% × qty) across the whole bill. */
  get totalSalePrice(): number {
    return (this.sale?.items || []).reduce(
      (sum: number, it: any) => sum + this.salePriceOf(it) * this.num(it.quantity),
      0
    );
  }

  /** MRP total minus what was actually paid — the customer's saving. */
  get totalSaved(): number {
    const s = this.totalMrp - this.num(this.sale?.total);
    return s > 0 ? Math.round(s * 100) / 100 : 0;
  }

  getCustomerName(): string {
    if (this.sale?.customer) {
      return `${this.sale.customer.firstName} ${this.sale.customer.lastName || ''}`.trim();
    }
    return 'Walk-in Customer';
  }

  getCashierName(): string {
    if (this.sale?.user) {
      return `${this.sale.user.firstName} ${this.sale.user.lastName}`.trim();
    }
    return '-';
  }

  // ─── Exchange (return credited against this sale) ───────────────
  get isExchange(): boolean {
    return Number(this.sale?.exchangeCreditAmount) > 0 || !!this.sale?.exchangeReturn;
  }

  get exchangeCredit(): number {
    return Number(this.sale?.exchangeCreditAmount) || 0;
  }

  /** Cash refunded to the customer (credit beyond the new purchase value). */
  get exchangeRefund(): number {
    const r = this.exchangeCredit - Number(this.sale?.total || 0);
    return r > 0 ? Math.round(r * 100) / 100 : 0;
  }

  /** What the customer actually paid for the new items after the credit. */
  get exchangeNetPaid(): number {
    const n = Number(this.sale?.total || 0) - this.exchangeCredit;
    return n > 0 ? Math.round(n * 100) / 100 : 0;
  }

  num(v: unknown): number {
    return Number(v) || 0;
  }

  /** §12 — voucher tenders, for the itemized bill breakup. */
  get voucherPayments(): { id?: number; method: string; amount: string | number; referenceNumber?: string }[] {
    return (this.sale?.payments || []).filter((p) => p.method === 'voucher');
  }

  get canReturn(): boolean {
    return this.hasReturnableGoods && !this.returnWindowClosed;
  }

  private get hasReturnableGoods(): boolean {
    return (
      (this.sale?.status === 'completed' || this.sale?.status === 'partially_returned') &&
      this.returnableItems.length > 0
    );
  }

  private get returnWindowClosed(): boolean {
    return !!this.sale?.returnWindow && !this.sale.returnWindow.open;
  }

  /** Shown in place of the refund button once the bill is past the Settings
   *  return window, so nobody fills in a refund the server will refuse. */
  get returnWindowNote(): string | null {
    const s = this.sale;
    if (!s?.returnWindow || !this.hasReturnableGoods || !this.returnWindowClosed) return null;
    return returnWindowClosedMessage('refund', s.saleNumber, s.returnWindow);
  }

  get returnWindowLastDay(): string {
    return formatDdMmYyyy(this.sale?.returnWindow?.lastDay);
  }

  private lineUnreturned(item: SaleItem): boolean {
    return (item.returnedQuantity || 0) < item.quantity;
  }

  private linePolicy(item: SaleItem) {
    return {
      isClearance: Boolean(item.isClearance),
      lineNonReturnable: Boolean(item.nonReturnable),
      productNonReturnable: Boolean(item.variant?.product?.nonReturnable),
    };
  }

  /** Lines that may come back for MONEY. */
  get returnableItems(): SaleItem[] {
    if (!this.sale) return [];
    // Bug#4 — a line marked non-returnable at billing (or a product flagged
    // non-returnable) can't be refund-returned. An exchange-only product is
    // excluded here too: by definition it swaps but never refunds.
    //
    // §2.4 — clearance lines are the exception. They carry nonReturnable as
    // well, but a Manager or Owner may refund one with the Owner PIN
    // (`refundRule` → 'owner-pin'), so they belong on the list (flagged, with
    // the PIN asked for) rather than hidden behind a dead end the cashier
    // cannot explain to the customer.
    return this.sale.items.filter(
      (item) =>
        this.lineUnreturned(item) &&
        refundRule(this.linePolicy(item)) !== 'never' &&
        !item.variant?.product?.exchangeOnly
    );
  }

  openReturnDialog(): void {
    this.showReturnDialog = true;
  }

  closeReturnDialog(): void {
    this.showReturnDialog = false;
  }

  onReturnComplete(): void {
    this.showReturnDialog = false;
    this.notify.success('Return processed successfully');
    const id = this.route.snapshot.paramMap.get('id');
    if (id) this.loadSale(id);
  }
}
