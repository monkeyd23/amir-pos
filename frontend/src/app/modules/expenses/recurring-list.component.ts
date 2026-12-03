import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { inr, shortMonth } from '../../shared/money';

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

/** "5th, next month" / "10th" / "---": when a month's bill falls due. */
export function dueLabel(r: { dueDay: number | null; dueNextMonth: boolean }): string {
  if (!r.dueDay) return '---';
  return r.dueNextMonth ? `${ordinal(r.dueDay)} of next month` : `${ordinal(r.dueDay)} of the month`;
}

export interface RecurringExpense {
  id: number;
  title: string;
  description: string | null;
  categoryId: number | null;
  category: { id: number; name: string } | null;
  dueDay: number | null;
  dueNextMonth: boolean;
  startMonth: string;
  endMonth: string | null;
  currentAmount: number | null;
  active: boolean;
  revisions: { id: number; effectiveMonth: string; amount: number; createdAt: string }[];
}


/** KAN-12: every recurring commitment, what it costs this month, and since when. */
@Component({
  selector: 'app-recurring-list',
  standalone: true,
  imports: [CommonModule, RouterModule],
  template: `
    <div class="space-y-8">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div class="flex items-center gap-3 mb-1">
            <a routerLink="/expenses" class="text-on-surface-variant hover:text-on-surface transition-colors">
              <span class="material-symbols-outlined text-xl">arrow_back</span>
            </a>
            <h1 class="text-3xl font-headline font-bold text-on-surface">Recurring Expenses</h1>
          </div>
          <p class="mt-1 text-sm text-on-surface-variant ml-9">
            Monthly commitments set up once and carried forward. Salaries are kept in Employees.
          </p>
        </div>
        <a routerLink="/expenses/new" [queryParams]="{ type: 'recurring' }"
          class="gradient-cta text-on-primary-container font-bold px-6 py-3 rounded-xl shadow-glow-sm hover:shadow-glow active:scale-[0.98] transition-all flex items-center gap-2">
          <span class="material-symbols-outlined text-xl">add</span>
          Add Recurring Expense
        </a>
      </div>

      @if (loading) {
        <div class="flex items-center justify-center py-16">
          <div class="w-8 h-8 border-2 border-primary/30 border-t-primary rounded-full animate-spin"></div>
        </div>
      } @else {
        <div class="bg-surface-container rounded-xl border border-outline-variant/10 overflow-x-auto">
          <table class="w-full text-left text-sm min-w-[640px]">
            <thead>
              <tr class="bg-surface-container-low/50">
                <th class="th-label">Expense</th>
                <th class="th-label">Category</th>
                <th class="th-label text-right">This month</th>
                <th class="th-label">Due</th>
                <th class="th-label">Running</th>
                <th class="th-label">Status</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-outline-variant/10">
              @for (r of rows; track r.id) {
                <tr [routerLink]="['/expenses/recurring', r.id]" class="cursor-pointer hover:bg-surface-container-high/40 transition-colors">
                  <td class="px-6 py-4">
                    <p class="font-medium text-on-surface">{{ r.title }}</p>
                    @if (r.revisions.length > 1) {
                      <p class="text-[11px] text-on-surface-variant/70">{{ r.revisions.length - 1 }} revision{{ r.revisions.length === 2 ? '' : 's' }}</p>
                    }
                  </td>
                  <td class="px-6 py-4 text-on-surface-variant">{{ r.category?.name || '---' }}</td>
                  <td class="px-6 py-4 text-right tabular-nums text-on-surface">{{ r.currentAmount != null ? inr(r.currentAmount) : '---' }}</td>
                  <td class="px-6 py-4 text-on-surface-variant whitespace-nowrap">{{ dueLabel(r) }}</td>
                  <td class="px-6 py-4 text-on-surface-variant whitespace-nowrap">
                    {{ r.endMonth ? monthLabel(r.startMonth) + ' to ' + monthLabel(r.endMonth) : 'Since ' + monthLabel(r.startMonth) }}
                  </td>
                  <td class="px-6 py-4">
                    <span class="status-pill" [class]="r.active ? 'bg-green-500/10 text-green-400' : 'bg-surface-container-highest text-on-surface-variant'">
                      {{ r.active ? 'Active' : 'Ended' }}
                    </span>
                  </td>
                </tr>
              }
              @if (rows.length === 0) {
                <tr>
                  <td colspan="6" class="px-8 py-16 text-center">
                    <span class="material-symbols-outlined text-4xl text-on-surface-variant/30 mb-2 block">event_repeat</span>
                    <p class="text-sm text-on-surface-variant">No recurring expenses yet.</p>
                  </td>
                </tr>
              }
            </tbody>
            @if (rows.length) {
              <tfoot>
                <tr class="border-t border-outline-variant/20">
                  <td class="px-6 py-4 font-semibold text-on-surface" colspan="2">Recurring this month</td>
                  <td class="px-6 py-4 text-right tabular-nums font-semibold text-primary">{{ inr(total) }}</td>
                  <td colspan="3"></td>
                </tr>
              </tfoot>
            }
          </table>
        </div>
      }
    </div>
  `,
})
export class RecurringListComponent implements OnInit {
  rows: RecurringExpense[] = [];
  loading = true;
  readonly monthLabel = shortMonth;
  readonly inr = inr;

  constructor(private api: ApiService, private notify: NotificationService) {}

  ngOnInit(): void {
    this.api.get<any>('/finance/recurring').subscribe({
      next: (res) => {
        // Active first, then by name.
        this.rows = (res.data || []).sort((a: RecurringExpense, b: RecurringExpense) => Number(b.active) - Number(a.active));
        this.loading = false;
      },
      error: (err) => {
        this.loading = false;
        this.notify.error(err.error?.error || 'Could not load recurring expenses');
      },
    });
  }

  dueLabel(r: RecurringExpense): string {
    return dueLabel(r);
  }

  get total(): number {
    return this.rows.reduce((s, r) => s + (r.active ? Number(r.currentAmount) || 0 : 0), 0);
  }
}
