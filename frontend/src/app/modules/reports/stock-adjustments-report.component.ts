import { Component, OnInit, computed, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { formatIstDateTime, parseDdMmYyyy } from '@clothing-erp/shared';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { InrPipe } from '../dashboard/dash-ui';

interface AdjustmentRow {
  id: number;
  at: string;
  articleCode: string | null;
  name: string;
  barcode: string | null;
  sku: string;
  size: string;
  color: string;
  stockBefore: number;
  removed: number;
  stockAfter: number;
  purchasePrice: number | null;
  landingPrice: number | null;
  salePrice: number | null;
  mrp: number | null;
  valueRemoved: number | null;
  reason: string;
  user: string;
}

/**
 * KAN-28: Stock Adjustments. Every manual stock-out at this branch (Adjust
 * stock, or a count corrected on the product form), kept for good so an
 * article stays here after its stock is gone. Sales, returns, transfers,
 * purchases and stock takes never appear. Owner and Manager only: it shows
 * landing cost. The server does the filtering; the Excel download is the same
 * rows with the same filters.
 */
@Component({
  selector: 'app-stock-adjustments-report',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, PageHeaderComponent, InrPipe],
  template: `
    <app-page-header title="Stock Adjustments" subtitle="Every stock removed by hand: damaged, lost, shrinkage. Sales and stock takes are not included">
      <a routerLink="/reports"
         class="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium font-body text-on-surface-variant rounded-lg hover:bg-surface-container-high/60 transition-colors cursor-pointer">
        <span class="material-symbols-outlined text-base">arrow_back</span>
        Reports
      </a>
    </app-page-header>

    @if (forbidden()) {
      <p class="text-sm text-on-surface-variant/70 py-8 text-center">The Stock Adjustments report is for the Owner and Managers only.</p>
    } @else {
      <div class="flex flex-wrap items-end gap-3 mb-4">
        <label class="flex flex-col gap-1">
          <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">From</span>
          <input type="text" [(ngModel)]="fromText" placeholder="DD-MM-YYYY" aria-label="From date" data-testid="adj-from"
            class="w-32 px-3 py-2 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">To</span>
          <input type="text" [(ngModel)]="toText" placeholder="DD-MM-YYYY" aria-label="To date" data-testid="adj-to"
            class="w-32 px-3 py-2 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
        </label>
        <label class="flex flex-col gap-1 grow max-w-xs">
          <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Article, code, SKU or barcode</span>
          <input type="search" [(ngModel)]="search" placeholder="Search" aria-label="Search article"
            class="px-3 py-2 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
        </label>
        <label class="flex items-center gap-2 pb-2 text-sm text-on-surface-variant cursor-pointer">
          <input type="checkbox" [(ngModel)]="zeroOnly" data-testid="adj-zero" class="accent-primary" />
          Only those that went to zero
        </label>
        <button (click)="load()" [disabled]="loading()" data-testid="adj-show"
          class="px-4 py-2 text-sm font-semibold bg-primary text-on-primary rounded-lg disabled:opacity-50">Show</button>
        <button (click)="downloadExcel()" [disabled]="exporting() || loading()" data-testid="adj-excel"
          class="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold bg-surface-container-highest/70 text-on-surface rounded-lg hover:bg-surface-container-highest disabled:opacity-50">
          <span class="material-symbols-outlined text-base">download</span>
          {{ exporting() ? 'Preparing…' : 'Download Excel' }}
        </button>
      </div>
      @if (dateError()) {
        <p class="-mt-2 mb-3 text-xs text-red-400">{{ dateError() }}</p>
      }

      @if (loading()) {
        <p class="text-sm text-on-surface-variant/70 py-8 text-center">Loading…</p>
      } @else if (failed()) {
        <div class="py-8 text-center">
          <p class="text-sm text-on-surface-variant/70">Could not load the report.</p>
          <button (click)="load()" class="mt-3 px-4 py-2 text-sm font-semibold bg-primary text-on-primary rounded-lg">Try again</button>
        </div>
      } @else {
        <div class="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4 max-w-2xl">
          <div class="rounded-xl bg-surface-container-high px-4 py-3">
            <p class="text-[10px] uppercase tracking-wider text-on-surface-variant">Adjustments</p>
            <p class="text-xl font-headline font-bold text-on-surface" data-testid="adj-count">{{ rows().length }}</p>
          </div>
          <div class="rounded-xl bg-surface-container-high px-4 py-3">
            <p class="text-[10px] uppercase tracking-wider text-on-surface-variant">Pieces removed</p>
            <p class="text-xl font-headline font-bold text-on-surface">{{ totals().pieces }}</p>
          </div>
          <div class="rounded-xl bg-surface-container-high px-4 py-3">
            <p class="text-[10px] uppercase tracking-wider text-on-surface-variant">Value at landing</p>
            <p class="text-xl font-headline font-bold text-on-surface">{{ totals().value | inr }}</p>
          </div>
        </div>

        @if (rows().length === 0) {
          <p class="text-sm text-on-surface-variant/70 py-8 text-center">No stock was removed by hand for these filters.</p>
        } @else {
          <div class="overflow-auto max-h-[62vh] border border-outline-variant/20 rounded-xl">
            <table class="w-full text-xs whitespace-nowrap">
              <thead class="text-[10px] uppercase tracking-wider text-on-surface-variant align-bottom [&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:bg-surface-container-high">
                <tr>
                  <th class="px-2 py-2 text-left">Date</th>
                  <th class="px-2 py-2 text-left whitespace-normal">Article Code</th>
                  <th class="px-2 py-2 text-left">Article</th>
                  <th class="px-2 py-2 text-left">Barcode</th>
                  <th class="px-2 py-2 text-left">Size</th>
                  <th class="px-2 py-2 text-left">Colour</th>
                  <th class="px-2 py-2 text-right whitespace-normal">Stock Before</th>
                  <th class="px-2 py-2 text-right whitespace-normal">Qty Removed</th>
                  <th class="px-2 py-2 text-right whitespace-normal">Stock After</th>
                  <th class="px-2 py-2 text-right whitespace-normal">Purchase Price</th>
                  <th class="px-2 py-2 text-right whitespace-normal">Landing Price</th>
                  <th class="px-2 py-2 text-right whitespace-normal">Sale Price</th>
                  <th class="px-2 py-2 text-right">MRP</th>
                  <th class="px-2 py-2 text-right whitespace-normal">Value Removed</th>
                  <th class="px-2 py-2 text-left">Reason</th>
                  <th class="px-2 py-2 text-left whitespace-normal">Adjusted By</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-outline-variant/10 text-on-surface">
                @for (r of rows(); track r.id) {
                  <tr class="hover:bg-surface-container-high/40">
                    <td class="px-2 py-2 tabular-nums">{{ when(r.at) }}</td>
                    <td class="px-2 py-2 font-mono">{{ r.articleCode || '' }}</td>
                    <td class="px-2 py-2">{{ r.name }}</td>
                    <td class="px-2 py-2 font-mono text-on-surface-variant">{{ r.barcode || '' }}</td>
                    <td class="px-2 py-2">{{ r.size }}</td>
                    <td class="px-2 py-2">{{ r.color }}</td>
                    <td class="px-2 py-2 text-right tabular-nums">{{ r.stockBefore }}</td>
                    <td class="px-2 py-2 text-right tabular-nums font-semibold text-amber-300">{{ r.removed }}</td>
                    <td class="px-2 py-2 text-right tabular-nums" [class.text-red-300]="r.stockAfter === 0">{{ r.stockAfter }}</td>
                    <td class="px-2 py-2 text-right tabular-nums">{{ r.purchasePrice != null ? (r.purchasePrice | inr) : '' }}</td>
                    <td class="px-2 py-2 text-right tabular-nums">{{ r.landingPrice != null ? (r.landingPrice | inr) : '' }}</td>
                    <td class="px-2 py-2 text-right tabular-nums">{{ r.salePrice != null ? (r.salePrice | inr) : '' }}</td>
                    <td class="px-2 py-2 text-right tabular-nums">{{ r.mrp != null ? (r.mrp | inr) : '' }}</td>
                    <td class="px-2 py-2 text-right tabular-nums">{{ r.valueRemoved != null ? (r.valueRemoved | inr) : '' }}</td>
                    <td class="px-2 py-2 whitespace-normal min-w-[10rem]">{{ r.reason }}</td>
                    <td class="px-2 py-2">{{ r.user }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <p class="mt-2 text-[11px] text-on-surface-variant/70">
            Prices are the article's current prices. Stock before and after are for this branch.
          </p>
        }
      }
    }
  `,
})
export class StockAdjustmentsReportComponent implements OnInit {
  loading = signal(true);
  failed = signal(false);
  forbidden = signal(false);
  exporting = signal(false);
  dateError = signal<string | null>(null);
  rows = signal<AdjustmentRow[]>([]);

  fromText = '';
  toText = '';
  search = '';
  zeroOnly = false;

  readonly totals = computed(() => ({
    pieces: this.rows().reduce((n, r) => n + r.removed, 0),
    value: Math.round(this.rows().reduce((n, r) => n + (r.valueRemoved ?? 0), 0) * 100) / 100,
  }));

  constructor(private api: ApiService, private notify: NotificationService) {}

  ngOnInit(): void {
    this.load();
  }

  when(iso: string): string {
    return formatIstDateTime(iso);
  }

  /** The filters as query params, or null (with a message) when a date is not DD-MM-YYYY. */
  private params(): Record<string, string> | null {
    const p: Record<string, string> = {};
    for (const [key, text] of [['from', this.fromText], ['to', this.toText]] as const) {
      if (!text.trim()) continue;
      const ymd = parseDdMmYyyy(text.trim());
      if (!ymd) {
        this.dateError.set('Enter dates as DD-MM-YYYY');
        return null;
      }
      p[key] = ymd;
    }
    if (p['from'] && p['to'] && p['from'] > p['to']) {
      this.dateError.set('The From date is after the To date');
      return null;
    }
    this.dateError.set(null);
    if (this.search.trim()) p['search'] = this.search.trim();
    if (this.zeroOnly) p['zeroOnly'] = 'true';
    return p;
  }

  load(): void {
    const params = this.params();
    if (!params) return;
    this.loading.set(true);
    this.failed.set(false);
    this.api.get<{ success: boolean; data: AdjustmentRow[] }>('/reports/stock-adjustments', params).subscribe({
      next: (res) => {
        this.rows.set(res.data || []);
        this.loading.set(false);
      },
      error: (err) => {
        this.forbidden.set(err?.status === 403);
        this.failed.set(err?.status !== 403);
        this.loading.set(false);
      },
    });
  }

  downloadExcel(): void {
    const params = this.params();
    if (!params || this.exporting()) return;
    this.exporting.set(true);
    this.api.getBlob('/reports/stock-adjustments', { ...params, format: 'xlsx' }).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'stock-adjustments.xlsx';
        a.click();
        URL.revokeObjectURL(url);
        this.exporting.set(false);
      },
      error: () => {
        this.exporting.set(false);
        this.notify.error('Could not download the Excel file. Please try again.');
      },
    });
  }
}
