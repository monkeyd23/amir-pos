import { Component, OnInit, computed, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  AGING_BUCKETS,
  AgingBucket,
  agingBreakdown,
  BreakdownView,
  bucketTotals,
  byAgeDescending,
  DEAD_STOCK_BUCKET,
  formatDdMmYyyy,
  sizeRow,
  StockRow,
  stockTotals,
} from '@clothing-erp/shared';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { DdMmYyyyPipe, InrPipe } from '../dashboard/dash-ui';

/** What the aging detail table is narrowed to: a bucket, maybe within one category or size. */
interface DetailFilter {
  bucket: AgingBucket;
  dim?: 'category' | 'size';
  key?: string;
}

/**
 * Real Time Inventory Report (KAN-11): current stock at landing cost, then
 * stock aging. The server sends every variant in stock; the buckets, the
 * breakdowns and the filters are the shared rules in
 * `@clothing-erp/shared` (inventory-report.ts), applied here.
 */
@Component({
  selector: 'app-inventory-report',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, PageHeaderComponent, InrPipe, DdMmYyyyPipe],
  templateUrl: './inventory-report.component.html',
})
export class InventoryReportComponent implements OnInit {
  readonly buckets = AGING_BUCKETS;
  readonly dead = DEAD_STOCK_BUCKET;

  loading = signal(true);
  forbidden = signal(false);
  failed = signal(false);
  exporting = signal(false);
  asOf = signal<string | null>(null);
  rows = signal<StockRow[]>([]);

  // ─── Section 1: current stock ───
  category = signal('');
  size = signal('');
  readonly categories = computed(() => [...new Set(this.rows().map((r) => r.category))].sort((a, b) => a.localeCompare(b)));
  readonly sizes = computed(() =>
    [...new Set(this.rows().map((r) => r.size))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  );
  readonly stockRows = computed(() =>
    this.rows()
      .filter((r) => (!this.category() || r.category === this.category()) && (!this.size() || r.size === this.size()))
      .sort((a, b) => a.articleCode.localeCompare(b.articleCode, undefined, { numeric: true }) || a.size.localeCompare(b.size, undefined, { numeric: true }) || a.color.localeCompare(b.color))
  );
  readonly stockSummary = computed(() => stockTotals(this.stockRows()));
  /** The missing-landing count at the top of the report covers the whole stock. */
  readonly allSummary = computed(() => stockTotals(this.rows()));

  // ─── Section 2: aging ───
  view = signal<BreakdownView>('category');
  detail = signal<DetailFilter | null>(null);
  readonly cards = computed(() => bucketTotals(this.rows()));
  readonly breakdown = computed(() => agingBreakdown(this.rows(), this.view()));
  readonly detailRows = computed(() => {
    const f = this.detail();
    return this.rows()
      .filter(
        (r) =>
          !f ||
          (r.bucket === f.bucket &&
            (!f.dim || (f.dim === 'category' ? r.category === f.key : sizeRow(r.size) === f.key)))
      )
      .sort(byAgeDescending);
  });
  readonly detailSummary = computed(() => stockTotals(this.detailRows()));
  readonly detailLabel = computed(() => {
    const f = this.detail();
    if (!f) return 'All stock';
    const age = `${f.bucket} days${f.bucket === this.dead ? ' (dead stock)' : ''}`;
    if (!f.dim) return age;
    return `${f.dim === 'category' ? 'Category' : 'Size'} ${f.key} · ${age}`;
  });

  constructor(
    private api: ApiService,
    private notify: NotificationService
  ) {}

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.failed.set(false);
    this.api.get<{ success: boolean; data: { asOf: string; rows: StockRow[] } }>('/reports/inventory-stock').subscribe({
      next: (res) => {
        this.rows.set(res.data.rows);
        this.asOf.set(res.data.asOf);
        this.loading.set(false);
      },
      error: (err) => {
        this.forbidden.set(err?.status === 403);
        this.failed.set(err?.status !== 403);
        this.loading.set(false);
      },
    });
  }

  /**
   * The whole stock as an Excel workbook built by the server: a summary, the
   * current stock, the dead stock, a stock-count sheet and any rows missing
   * landing cost, one tab each.
   */
  downloadExcel(): void {
    if (this.exporting()) return;
    this.exporting.set(true);
    this.api.getBlob('/reports/inventory-stock', { format: 'xlsx' }).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `inventory-${formatDdMmYyyy(this.asOf() ?? '')}.xlsx`;
        a.click();
        URL.revokeObjectURL(url);
        this.exporting.set(false);
      },
      error: () => {
        this.notify.error('Could not download the Excel file. Please try again.');
        this.exporting.set(false);
      },
    });
  }

  /** A bucket card: filter the detail to that bucket; the same card again clears it. */
  toggleBucket(bucket: AgingBucket): void {
    const f = this.detail();
    this.detail.set(f && !f.dim && f.bucket === bucket ? null : { bucket });
  }

  /** A breakdown cell: that category or size AND that bucket; the same cell again clears it. */
  pickCell(key: string, bucket: AgingBucket): void {
    const dim = this.view();
    if (dim === 'overall') return this.toggleBucket(bucket);
    const f = this.detail();
    this.detail.set(f && f.dim === dim && f.key === key && f.bucket === bucket ? null : { bucket, dim, key });
  }

  /** "1 pc", "445 pcs". */
  pcs(n: number): string {
    return `${n} ${n === 1 ? 'pc' : 'pcs'}`;
  }

  setView(v: BreakdownView): void {
    this.view.set(v);
  }

  isActiveCard(bucket: AgingBucket): boolean {
    const f = this.detail();
    return !!f && !f.dim && f.bucket === bucket;
  }

  isActiveCell(key: string, bucket: AgingBucket): boolean {
    const f = this.detail();
    const dim = this.view();
    if (dim === 'overall') return this.isActiveCard(bucket);
    return !!f && f.dim === dim && f.key === key && f.bucket === bucket;
  }

  cardClass(bucket: AgingBucket): string {
    const active = this.isActiveCard(bucket);
    if (bucket === this.dead) {
      return active ? 'bg-rose-500/25 ring-2 ring-rose-400 text-rose-100' : 'bg-rose-500/15 ring-1 ring-rose-400/40 text-rose-100 hover:bg-rose-500/20';
    }
    return active ? 'bg-primary/20 ring-2 ring-primary text-on-surface' : 'bg-surface-container-high ring-1 ring-outline-variant/20 text-on-surface hover:bg-surface-container-highest';
  }
}
