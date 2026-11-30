import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService } from '../../core/services/api.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { ResizableColumnsDirective } from './resizable-columns.directive';
import { DdMmYyyyPipe } from '../dashboard/dash-ui';
import { NotificationService } from '../../core/services/notification.service';
import { formatDdMmYyyy } from '@clothing-erp/shared';

interface TenderPart {
  mode: string;
  label: string;
  amount: number;
}

interface PnlRow {
  sno: number;
  billNo: string;
  /** "Walk-in" when the bill has no customer. */
  customerName: string;
  /** Empty when the bill has no customer. */
  customerPhone: string;
  /** "UPI", or every part of a split bill: "Cash 500 + UPI 700". Refund rows read "Refund: …". */
  paymentMode: string;
  payments: TenderPart[];
  itemName: string;
  sku: string;
  barcode: string;
  quantity: number;
  purchaseRate: number;
  saleRate: number;
  grossAmount: number;
  netAmount: number;
  /** null when the line was sold with no cost recorded. */
  totalPurchaseValue: number | null;
  totalSaleValue: number;
  gst: number;
  /** null when the line was sold with no cost recorded. */
  profitLoss: number | null;
  /** Actual Markup % (post-discount). null when there's no cost. */
  profitLossPct: number | null;
  landingCost: number | null;
  /** Markup % as priced = (MRP − Landing) / Landing × 100. */
  markupPct: number | null;
  /** Gross Profit Margin % = (Billed − Landing) / Billed × 100. */
  grossProfitMarginPct: number | null;
  /** Discount % = (MRP − Billed) / MRP × 100. */
  discountPct: number | null;
  isReturn: boolean;
  costKnown: boolean;
  /** Show the bill number only on the first row of each bill group. */
  showBill?: boolean;
}

interface PnlTotals {
  quantity: number;
  grossAmount: number;
  netAmount: number;
  totalPurchaseValue: number;
  totalSaleValue: number;
  gst: number;
  profitLoss: number;
  // Weighted (period-aggregate) percentages, shown in the averages footer.
  profitLossPct: number | null;
  markupPct: number | null;
  grossProfitMarginPct: number | null;
  discountPct: number | null;
  /** Lines sold with no cost recorded, left out of cost, profit and the margins. */
  uncostedLines: number;
}

interface PnlData {
  period: { startDate: string; endDate: string };
  rows: PnlRow[];
  totals: PnlTotals;
  /** GST column is shown only when the account's "Show GST" switch is on. */
  showGst: boolean;
}

type Preset = 'today' | 'week' | 'month' | 'quarter' | 'year' | 'custom';

/**
 * Profit & Loss report. Defaults to today; quick presets set the range to the
 * current week / month / quarter / year (to-date), and a custom start/end range
 * is always available. Figures come from `/reports/pnl`, a line-item profit
 * register built from the sales tables for the selected period.
 */
@Component({
  selector: 'app-pnl-report',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, PageHeaderComponent, ResizableColumnsDirective, DdMmYyyyPipe],
  templateUrl: './pnl-report.component.html',
})
export class PnlReportComponent implements OnInit {
  startDate = '';
  endDate = '';
  preset: Preset = 'today';
  loading = false;
  data: PnlData | null = null;
  /** Pop-out / fullscreen view of the report table. */
  fullscreen = false;
  exporting = false;
  /** Set when the server refuses the report to this role. */
  forbidden = false;

  readonly presets: { id: Preset; label: string }[] = [
    { id: 'today', label: 'Today' },
    { id: 'week', label: 'This Week' },
    { id: 'month', label: 'This Month' },
    { id: 'quarter', label: 'This Quarter' },
    { id: 'year', label: 'This Year' },
  ];

  constructor(
    private api: ApiService,
    private notify: NotificationService
  ) {}

  ngOnInit(): void {
    this.applyPreset('today');
  }

  /** Local YYYY-MM-DD (avoids the UTC off-by-one that toISOString causes). */
  private iso(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  applyPreset(p: Preset): void {
    this.preset = p;
    const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let start = new Date(end);

    switch (p) {
      case 'today':
        start = new Date(end);
        break;
      case 'week': {
        // Week = Monday to today (matches the dashboard's week definition).
        const dow = (end.getDay() + 6) % 7; // 0 = Monday
        start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - dow);
        break;
      }
      case 'month':
        start = new Date(end.getFullYear(), end.getMonth(), 1);
        break;
      case 'quarter': {
        const qStartMonth = Math.floor(end.getMonth() / 3) * 3;
        start = new Date(end.getFullYear(), qStartMonth, 1);
        break;
      }
      case 'year':
        start = new Date(end.getFullYear(), 0, 1);
        break;
      case 'custom':
        return; // keep the user's dates; just reload
    }

    this.startDate = this.iso(start);
    this.endDate = this.iso(end);
    this.load();
  }

  /** Called when the user edits the date inputs directly. */
  onCustomRange(): void {
    this.preset = 'custom';
    this.load();
  }

  load(): void {
    if (!this.startDate || !this.endDate) return;
    this.loading = true;
    this.data = null;
    this.forbidden = false;
    this.api
      .get<{ success: boolean; data: PnlData }>('/reports/pnl', {
        startDate: this.startDate,
        endDate: this.endDate,
      })
      .subscribe({
        next: (res) => {
          const data = res.data;
          // Show the bill number only on the first row of each bill group.
          let prev = '';
          for (const r of data.rows) {
            r.showBill = r.billNo !== prev;
            prev = r.billNo;
          }
          this.data = data;
          this.loading = false;
        },
        error: (err) => {
          this.forbidden = err?.status === 403;
          this.loading = false;
        },
      });
  }

  /** The report on screen, same dates, as an .xlsx file built by the server. */
  exportExcel(): void {
    if (!this.data || this.exporting) return;
    this.exporting = true;
    const { startDate, endDate } = this.data.period;
    this.api.getBlob('/reports/pnl', { startDate, endDate, format: 'xlsx' }).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `pnl-${formatDdMmYyyy(startDate)}-to-${formatDdMmYyyy(endDate)}.xlsx`;
        a.click();
        URL.revokeObjectURL(url);
        this.exporting = false;
      },
      error: () => {
        this.notify.error('Could not export the report. Please try again.');
        this.exporting = false;
      },
    });
  }

  num(v: number | null | undefined): number {
    return Number(v || 0);
  }

  /** Plain number with fixed decimals + thousands separators (no currency symbol). */
  n(v: number | null | undefined, decimals = 2): string {
    return this.num(v).toLocaleString('en-IN', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  /** Percentage cell — em-dash when undefined (e.g. a zero-cost ghost has no
   *  defined markup), otherwise the formatted number. */
  pct(v: number | null | undefined): string {
    return this.orDash(v);
  }

  /** A number, or a dash where there is none (a line sold with no cost has no profit). */
  orDash(v: number | null | undefined, decimals = 2): string {
    return v === null || v === undefined ? '—' : this.n(v, decimals);
  }

  toggleFullscreen(): void {
    this.fullscreen = !this.fullscreen;
  }
}
