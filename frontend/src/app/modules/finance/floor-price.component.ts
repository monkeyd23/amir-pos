import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { NotificationService } from '../../core/services/notification.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { inr } from '../../shared/money';

interface Recovery {
  month: string;
  monthlyFixedExpenses: number;
  expectedMonthlyArticles: number;
  articlesSource: 'configured' | 'last_30_days';
  articlesSoldLast30Days: number;
  recoveryPerArticle: number;
  variableCostPerArticle: number;
  addOnPerArticle: number;
}

interface Row {
  variantId: number;
  productId: number;
  articleCode: string;
  name: string;
  size: string | null;
  color: string | null;
  sku: string;
  barcode: string;
  qty: number;
  landingCost: number | null;
  salePrice: number | null;
  mrp: number | null;
  floorPrice: number | null;
  headroom: number | null;
}

/**
 * KAN-12: the dynamic floor price. Shows how the floor is built (fixed
 * expenses ÷ expected articles + variable cost on top of landing cost), lets
 * the owner set the expected volume, and grades every SKU's sale price
 * against its floor. Display only: nothing here changes a selling price, and
 * the floor is not shown at the till (KAN-20).
 */
@Component({
  selector: 'app-floor-price',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, PageHeaderComponent],
  template: `
    <app-page-header title="Floor Price" subtitle="The lowest sustainable selling price, recalculated whenever fixed expenses change" />

    @if (!recovery) {
      <div class="flex items-center justify-center py-16">
        <div class="w-8 h-8 border-2 border-primary/30 border-t-primary rounded-full animate-spin"></div>
      </div>
    } @else {
      <div class="space-y-6 max-w-6xl">
        <div class="grid grid-cols-1 lg:grid-cols-5 gap-6">
          <!-- How the floor is built -->
          <div class="lg:col-span-3 bg-surface-container rounded-xl border border-outline-variant/10 overflow-hidden">
            <p class="px-6 pt-5 pb-3 text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">How every floor is built this month</p>
            <table class="w-full text-left text-sm">
              <tbody class="divide-y divide-outline-variant/10">
                <tr>
                  <td class="px-6 py-3 text-on-surface-variant">
                    Monthly fixed expenses
                    <a routerLink="/expenses" class="text-[11px] text-primary hover:underline ml-1">breakdown</a>
                  </td>
                  <td class="px-6 py-3 text-right tabular-nums text-on-surface">{{ money(recovery.monthlyFixedExpenses) }}</td>
                </tr>
                <tr>
                  <td class="px-6 py-3 text-on-surface-variant">
                    ÷ Expected articles sold per month
                    <span class="block text-[11px] text-on-surface-variant/70">
                      {{ recovery.articlesSource === 'configured' ? 'Your figure.' : 'Not set, so the last 30 days are used.' }}
                      Last 30 days: {{ recovery.articlesSoldLast30Days | number }} sold.
                    </span>
                  </td>
                  <td class="px-6 py-3 text-right tabular-nums text-on-surface">{{ recovery.expectedMonthlyArticles | number }}</td>
                </tr>
                <tr>
                  <td class="px-6 py-3 text-on-surface-variant">= Fixed expense recovery per article</td>
                  <td class="px-6 py-3 text-right tabular-nums text-on-surface">{{ money(recovery.recoveryPerArticle) }}</td>
                </tr>
                <tr>
                  <td class="px-6 py-3 text-on-surface-variant">+ Variable cost per article</td>
                  <td class="px-6 py-3 text-right tabular-nums text-on-surface">{{ money(recovery.variableCostPerArticle) }}</td>
                </tr>
                <tr class="bg-surface-container-low/50">
                  <td class="px-6 py-3.5 font-semibold text-on-surface">Added to each article's landing cost</td>
                  <td class="px-6 py-3.5 text-right tabular-nums font-headline font-bold text-lg text-primary">{{ money(recovery.addOnPerArticle) }}</td>
                </tr>
              </tbody>
            </table>
            <p class="px-6 py-3 text-[11px] text-on-surface-variant/70 border-t border-outline-variant/10">
              Floor = landing cost + {{ money(recovery.addOnPerArticle) }}, rounded up to the next ₹5. Selling prices are never changed by it.
            </p>
          </div>

          <!-- Settings -->
          <div class="lg:col-span-2 bg-surface-container rounded-xl border border-outline-variant/10 p-6 space-y-4 self-start">
            <p class="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">Floor price settings</p>
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Expected articles sold per month</span>
              <input type="number" min="1" step="10" [(ngModel)]="config.expectedMonthlyArticles" [disabled]="!isOwner"
                [placeholder]="'Last 30 days: ' + recovery.articlesSoldLast30Days"
                class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none tabular-nums disabled:opacity-60" />
              <span class="text-[11px] text-on-surface-variant/70">Leave empty to follow the last 30 days. Revise it if sales move a lot.</span>
            </label>
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Variable cost per article (₹)</span>
              <input type="number" min="0" step="1" [(ngModel)]="config.variableCostPerArticle" [disabled]="!isOwner"
                class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none tabular-nums disabled:opacity-60" />
              <span class="text-[11px] text-on-surface-variant/70">Packaging, carry bags, card charges and the like, per piece sold.</span>
            </label>
            @if (isOwner) {
              <button (click)="saveConfig()" [disabled]="saving"
                class="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold bg-gradient-cta text-white rounded-lg hover:shadow-glow-sm transition-all disabled:opacity-50">
                <span class="material-symbols-outlined text-lg">save</span> Save and recalculate
              </button>
            } @else {
              <p class="text-[11px] text-on-surface-variant/70">Only the owner changes these.</p>
            }
          </div>
        </div>

        <!-- Every SKU against its floor -->
        <div class="space-y-3">
          <div class="flex flex-wrap items-end justify-between gap-3">
            <div class="flex flex-wrap items-center gap-3">
              <div class="relative">
                <span class="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant/60 text-lg">search</span>
                <input type="text" [(ngModel)]="search" (keyup.enter)="loadList(1)" placeholder="Article, SKU or barcode"
                  class="bg-surface-container border border-outline-variant/20 focus:border-primary-container text-on-surface pl-10 pr-4 py-2.5 rounded-xl outline-none text-sm w-64" />
              </div>
              <label class="flex items-center gap-2 text-sm text-on-surface-variant cursor-pointer">
                <input type="checkbox" [(ngModel)]="belowOnly" (ngModelChange)="loadList(1)" class="w-4 h-4 accent-primary" />
                Only sale prices below the floor
              </label>
            </div>
            @if (summary) {
              <p class="text-sm text-on-surface-variant">
                <span class="text-error font-semibold">{{ summary.belowFloor | number }}</span> of {{ summary.skus | number }} SKUs priced below their floor
                @if (summary.withoutLandingCost) { · {{ summary.withoutLandingCost }} without a landing cost }
              </p>
            }
          </div>

          <div class="bg-surface-container rounded-xl border border-outline-variant/10 overflow-x-auto">
            <table class="w-full text-left text-sm min-w-[760px]">
              <thead>
                <tr class="bg-surface-container-low/50">
                  <th class="th-label">Article</th>
                  <th class="th-label">SKU</th>
                  <th class="th-label text-right">Stock</th>
                  <th class="th-label text-right">Landing cost</th>
                  <th class="th-label text-right">Floor</th>
                  <th class="th-label text-right">Sale price</th>
                  <th class="th-label text-right">Headroom</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-outline-variant/10">
                @for (r of rows; track r.variantId) {
                  <tr class="hover:bg-surface-container-high/40">
                    <td class="px-6 py-3">
                      <a [routerLink]="['/inventory/products', r.productId]" class="text-on-surface hover:text-primary">{{ r.name }}</a>
                      <span class="block text-[11px] text-on-surface-variant/70">#{{ r.articleCode }} · {{ r.size || '---' }} · {{ r.color || '---' }}</span>
                    </td>
                    <td class="px-6 py-3 text-on-surface-variant font-mono text-xs">{{ r.sku }}</td>
                    <td class="px-6 py-3 text-right tabular-nums text-on-surface-variant">{{ r.qty }}</td>
                    <td class="px-6 py-3 text-right tabular-nums">{{ r.landingCost != null ? money(r.landingCost) : '---' }}</td>
                    <td class="px-6 py-3 text-right tabular-nums font-semibold text-on-surface">{{ r.floorPrice != null ? money(r.floorPrice) : '---' }}</td>
                    <td class="px-6 py-3 text-right tabular-nums">{{ r.salePrice != null ? money(r.salePrice) : '---' }}</td>
                    <td class="px-6 py-3 text-right tabular-nums font-semibold"
                      [class]="r.headroom == null ? 'text-on-surface-variant/50' : r.headroom < 0 ? 'text-error' : 'text-green-400'">
                      {{ r.headroom == null ? '---' : (r.headroom < 0 ? '−' : '+') + money(abs(r.headroom)) }}
                    </td>
                  </tr>
                }
                @if (!rows.length && !listLoading) {
                  <tr><td colspan="7" class="px-6 py-12 text-center text-on-surface-variant">Nothing matches.</td></tr>
                }
              </tbody>
            </table>
          </div>

          @if (totalPages > 1) {
            <div class="flex items-center justify-end gap-2">
              <button (click)="loadList(page - 1)" [disabled]="page <= 1" aria-label="Previous page"
                class="px-3 py-2 rounded-lg bg-surface-container border border-outline-variant/20 text-on-surface-variant hover:bg-surface-container-high disabled:opacity-30">
                <span class="material-symbols-outlined text-lg">chevron_left</span>
              </button>
              <span class="px-3 py-2 text-sm text-on-surface">{{ page }} / {{ totalPages }}</span>
              <button (click)="loadList(page + 1)" [disabled]="page >= totalPages" aria-label="Next page"
                class="px-3 py-2 rounded-lg bg-surface-container border border-outline-variant/20 text-on-surface-variant hover:bg-surface-container-high disabled:opacity-30">
                <span class="material-symbols-outlined text-lg">chevron_right</span>
              </button>
            </div>
          }
        </div>
      </div>
    }
  `,
})
export class FloorPriceComponent implements OnInit {
  recovery: Recovery | null = null;
  summary: { skus: number; withoutLandingCost: number; belowFloor: number } | null = null;
  rows: Row[] = [];
  page = 1;
  totalPages = 1;
  search = '';
  belowOnly = false;
  listLoading = false;
  saving = false;
  config = { expectedMonthlyArticles: null as number | null, variableCostPerArticle: 0 };
  readonly isOwner: boolean;

  constructor(private api: ApiService, private notify: NotificationService, auth: AuthService) {
    this.isOwner = auth.hasRole(['owner']);
  }

  ngOnInit(): void {
    this.api.get<any>('/finance/floor-price/config').subscribe({ next: (res) => (this.config = { ...res.data }) });
    this.loadList(1);
  }

  loadList(page: number): void {
    this.listLoading = true;
    const params: Record<string, string | number | boolean> = { page, limit: 50 };
    if (this.search.trim()) params['search'] = this.search.trim();
    if (this.belowOnly) params['belowOnly'] = true;
    this.api.get<any>('/finance/floor-price', params).subscribe({
      next: (res) => {
        const d = res.data;
        this.recovery = d.recovery;
        this.summary = d.summary;
        this.rows = d.data;
        this.page = d.meta.page;
        this.totalPages = d.meta.totalPages;
        this.listLoading = false;
      },
      error: (err) => {
        this.listLoading = false;
        this.notify.error(err.error?.error || 'Could not load floor prices');
      },
    });
  }

  saveConfig(): void {
    if (this.saving) return;
    const expected = this.config.expectedMonthlyArticles as unknown;
    this.saving = true;
    this.api
      .put<any>('/finance/floor-price/config', {
        expectedMonthlyArticles: expected === null || expected === '' ? null : Math.round(Number(expected)),
        variableCostPerArticle: Number(this.config.variableCostPerArticle) || 0,
      })
      .subscribe({
        next: (res) => {
          this.saving = false;
          this.config = { ...res.data };
          this.notify.success('Floor price recalculated');
          this.loadList(1);
        },
        error: (err) => {
          this.saving = false;
          this.notify.error(err.error?.error || 'Could not save the settings');
        },
      });
  }

  money(v: number): string {
    return inr(v);
  }

  abs(v: number): number {
    return Math.abs(v);
  }
}
