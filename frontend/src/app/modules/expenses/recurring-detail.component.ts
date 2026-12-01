import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { inr, shortMonth as monthLabel } from '../../shared/money';
import { RecurringExpense, dueLabel } from './recurring-list.component';

interface Category {
  id: number;
  name: string;
  isActive: boolean;
  isSystem: boolean;
}

interface MonthRow {
  id: number;
  periodMonth: string;
  amount: number;
  paidAmount: number;
  status: string;
}

/**
 * KAN-12: one recurring expense. The amount is changed by a revision from a
 * month on, so earlier months keep what they were; the details (name,
 * category, due day, last month) are edited in place.
 */
@Component({
  selector: 'app-recurring-detail',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  template: `
    <div class="space-y-8 max-w-4xl">
      <div>
        <div class="flex items-center gap-3 mb-1">
          <a routerLink="/expenses/recurring" class="text-on-surface-variant hover:text-on-surface transition-colors">
            <span class="material-symbols-outlined text-xl">arrow_back</span>
          </a>
          <h1 class="text-3xl font-headline font-bold text-on-surface">{{ item?.title || 'Recurring expense' }}</h1>
        </div>
        @if (item) {
          <p class="mt-1 text-sm text-on-surface-variant ml-9">
            {{ item.currentAmount != null ? inr(item.currentAmount) + ' this month' : 'Not running this month' }}
            · {{ item.endMonth ? monthLabel(item.startMonth) + ' to ' + monthLabel(item.endMonth) : 'since ' + monthLabel(item.startMonth) }}
            · due {{ dueLabel(item) }}
          </p>
        }
      </div>

      @if (item) {
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <!-- Change the amount -->
          <div class="bg-surface-container rounded-xl border border-outline-variant/10 p-6 space-y-4 self-start">
            <p class="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">Change the amount</p>
            <div class="grid grid-cols-2 gap-3">
              <label class="flex flex-col gap-1.5">
                <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">New amount (₹)</span>
                <input type="number" min="0" step="1" [(ngModel)]="revision.amount"
                  class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none tabular-nums" />
              </label>
              <label class="flex flex-col gap-1.5">
                <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">From month</span>
                <input type="month" [(ngModel)]="revision.effectiveMonth" [min]="item.startMonth" [max]="item.endMonth || null"
                  class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
              </label>
            </div>
            <p class="text-[11px] text-on-surface-variant/70">
              Applies to the chosen month and every month after it. Earlier months, and any month already paid, keep their amount.
            </p>
            <button (click)="revise()" [disabled]="saving || revision.amount == null || revision.amount < 0 || !revision.effectiveMonth"
              class="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold bg-gradient-cta text-white rounded-lg hover:shadow-glow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed">
              <span class="material-symbols-outlined text-lg">update</span> Save new amount
            </button>

            <div class="pt-4 border-t border-outline-variant/10">
              <p class="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant mb-2">Amount history</p>
              <table class="w-full text-left text-sm">
                <tbody class="divide-y divide-outline-variant/10">
                  @for (r of revisionsNewestFirst(); track r.id) {
                    <tr>
                      <td class="py-2 text-on-surface-variant">From {{ monthLabel(r.effectiveMonth) }}</td>
                      <td class="py-2 text-right tabular-nums text-on-surface">{{ inr(r.amount) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </div>

          <!-- Details -->
          <div class="bg-surface-container rounded-xl border border-outline-variant/10 p-6 space-y-4 self-start">
            <p class="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">Details</p>
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Name</span>
              <input type="text" maxlength="120" [(ngModel)]="details.title"
                class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            </label>
            <div class="grid grid-cols-2 gap-3">
              <label class="flex flex-col gap-1.5">
                <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Category</span>
                <select [(ngModel)]="details.categoryId"
                  class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none cursor-pointer">
                  <option [ngValue]="null">No category</option>
                  @for (c of categories; track c.id) {
                    <option [ngValue]="c.id">{{ c.name }}</option>
                  }
                </select>
              </label>
              <label class="flex flex-col gap-1.5">
                <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Due on day</span>
                <input type="number" min="1" max="31" [(ngModel)]="details.dueDay"
                  class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none tabular-nums" />
              </label>
            </div>
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Paid in</span>
              <select [(ngModel)]="details.dueNextMonth"
                class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none cursor-pointer">
                <option [ngValue]="false">The same month</option>
                <option [ngValue]="true">The following month (like rent)</option>
              </select>
              <span class="text-[11px] text-on-surface-variant/70">Changing it re-dates the months not yet paid.</span>
            </label>
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Last month</span>
              <input type="month" [(ngModel)]="details.endMonth" [min]="item.startMonth"
                class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
              <span class="text-[11px] text-on-surface-variant/70">Set it to stop the expense after that month. Empty means ongoing.</span>
            </label>
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Description</span>
              <input type="text" maxlength="500" [(ngModel)]="details.description" placeholder="Optional"
                class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            </label>
            <button (click)="saveDetails()" [disabled]="saving || !details.title.trim()"
              class="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold bg-surface-container-highest text-on-surface rounded-lg hover:bg-surface-container-high transition-colors disabled:opacity-50">
              <span class="material-symbols-outlined text-lg">save</span> Save details
            </button>
          </div>
        </div>

        <!-- Months so far -->
        <div class="bg-surface-container rounded-xl border border-outline-variant/10 overflow-hidden">
          <p class="px-6 pt-5 pb-3 text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">Months in Expenses</p>
          @if (months.length === 0) {
            <p class="px-6 pb-6 text-sm text-on-surface-variant">None yet. A month appears when Expenses is opened for it.</p>
          } @else {
            <table class="w-full text-left text-sm">
              <thead>
                <tr class="bg-surface-container-low/50">
                  <th class="th-label">Month</th>
                  <th class="th-label text-right">Amount</th>
                  <th class="th-label text-right">Paid</th>
                  <th class="th-label">Status</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-outline-variant/10">
                @for (m of months; track m.id) {
                  <tr [routerLink]="['/expenses']" [queryParams]="{ month: m.periodMonth }" class="cursor-pointer hover:bg-surface-container-high/40">
                    <td class="px-6 py-3 text-on-surface">{{ monthLabel(m.periodMonth) }}</td>
                    <td class="px-6 py-3 text-right tabular-nums">{{ inr(m.amount) }}</td>
                    <td class="px-6 py-3 text-right tabular-nums text-on-surface-variant">{{ inr(m.paidAmount) }}</td>
                    <td class="px-6 py-3 text-on-surface-variant">{{ statusLabel(m.status) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          }
        </div>
      }
    </div>
  `,
})
export class RecurringDetailComponent implements OnInit {
  id = 0;
  item: (RecurringExpense & { months: MonthRow[] }) | null = null;
  months: MonthRow[] = [];
  categories: Category[] = [];
  saving = false;
  readonly monthLabel = monthLabel;
  readonly inr = inr;

  revision = { amount: null as number | null, effectiveMonth: '' };
  details = {
    title: '',
    categoryId: null as number | null,
    dueDay: null as number | null,
    dueNextMonth: false,
    endMonth: '',
    description: '',
  };
  readonly dueLabel = dueLabel;

  constructor(private route: ActivatedRoute, private api: ApiService, private notify: NotificationService) {}

  ngOnInit(): void {
    this.id = Number(this.route.snapshot.paramMap.get('id'));
    this.api.get<any>('/payables/categories').subscribe({
      next: (res) => (this.categories = (res.data || []).filter((c: Category) => c.isActive && !c.isSystem)),
    });
    this.load();
  }

  private thisMonth(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).format(new Date());
  }

  load(): void {
    this.api.get<any>(`/finance/recurring/${this.id}`).subscribe({
      next: (res) => {
        const r = res.data;
        this.item = r;
        this.months = r.months || [];
        const start = r.startMonth > this.thisMonth() ? r.startMonth : this.thisMonth();
        this.revision = { amount: r.currentAmount, effectiveMonth: start };
        this.details = {
          title: r.title,
          categoryId: r.categoryId,
          dueDay: r.dueDay,
          dueNextMonth: !!r.dueNextMonth,
          endMonth: r.endMonth || '',
          description: r.description || '',
        };
      },
      error: (err) => this.notify.error(err.error?.error || 'Could not load the recurring expense'),
    });
  }

  revisionsNewestFirst() {
    return [...(this.item?.revisions || [])].sort((a, b) => b.effectiveMonth.localeCompare(a.effectiveMonth));
  }

  revise(): void {
    if (this.saving) return;
    this.saving = true;
    this.api
      .post<any>(`/finance/recurring/${this.id}/revisions`, {
        amount: Math.round(Number(this.revision.amount) * 100) / 100,
        effectiveMonth: this.revision.effectiveMonth,
      })
      .subscribe({
        next: () => {
          this.saving = false;
          this.notify.success(`New amount applies from ${monthLabel(this.revision.effectiveMonth)}`);
          this.load();
        },
        error: (err) => {
          this.saving = false;
          this.notify.error(err.error?.error || 'Could not save the new amount');
        },
      });
  }

  saveDetails(): void {
    if (this.saving) return;
    this.saving = true;
    this.api
      .put<any>(`/finance/recurring/${this.id}`, {
        title: this.details.title.trim(),
        categoryId: this.details.categoryId,
        dueDay: this.details.dueDay ? Number(this.details.dueDay) : null,
        dueNextMonth: this.details.dueNextMonth,
        endMonth: this.details.endMonth || null,
        description: this.details.description || null,
      })
      .subscribe({
        next: () => {
          this.saving = false;
          this.notify.success('Saved');
          this.load();
        },
        error: (err) => {
          this.saving = false;
          this.notify.error(err.error?.error || 'Could not save');
        },
      });
  }

  statusLabel(status: string): string {
    return { pending: 'Due', part_paid: 'Part paid', paid: 'Paid', void: 'Cancelled' }[status] || status;
  }
}
