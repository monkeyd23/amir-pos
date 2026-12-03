import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { MAX_RESERVE_MONTHS_AHEAD } from '@clothing-erp/shared';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { NotificationService } from '../../core/services/notification.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { inr, shortMonth } from '../../shared/money';

interface CashFlow {
  month: string;
  config: { additionalReserve: number; reserveMonthsAhead: number };
  cash: { cashInHand: number; cashInBank: number; totalCash: number; recordedAt: string | null; note: string | null; declared: boolean };
  inventory: { units: number; skus: number; valueAtCost: number; unitsWithoutCost: number };
  fixed: { monthlyFixedExpenses: number; monthlyFixedAdjusted: number; salaries: number; recurring: number };
  reserve: {
    months: { month: string; salaries: number; recurring: number; total: number; firstDue: string | null; lastDue: string | null }[];
    until: string;
    total: number;
  };
  outstanding: { lines: { key: string; label: string; amount: number; count?: number }[]; total: number };
  additionalReserve: number;
  capacity: number;
}

interface Position {
  id: number;
  cashInHand: number;
  cashInBank: number;
  total: number;
  note: string | null;
  createdAt: string;
  recordedBy: string | null;
}

/**
 * KAN-12: where the money stands and how much can safely go on fresh stock.
 * Cash, inventory, commitments and liabilities each keep their own line; only
 * cash is ever spent, so inventory is shown beside it and never added in.
 */
@Component({
  selector: 'app-cash-flow',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, PageHeaderComponent],
  template: `
    <app-page-header title="Cash Flow" subtitle="Your cash position and how much is safely available for buying stock" />

    @if (!data) {
      <div class="flex items-center justify-center py-16">
        <div class="w-8 h-8 border-2 border-primary/30 border-t-primary rounded-full animate-spin"></div>
      </div>
    } @else {
      <div class="space-y-6 max-w-6xl">
        <!-- The answer -->
        <div class="rounded-2xl border p-6 sm:p-8 flex flex-wrap items-end justify-between gap-6"
          [class]="data.capacity >= 0 ? 'bg-green-500/5 border-green-500/20' : 'bg-error/5 border-error/30'">
          <div>
            <p class="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">Available for fresh stock</p>
            <p class="mt-2 text-4xl font-headline font-bold tabular-nums" [class]="data.capacity >= 0 ? 'text-green-400' : 'text-error'">
              {{ money(data.capacity) }}
            </p>
            <p class="mt-2 text-sm text-on-surface-variant">
              @if (data.capacity >= 0) {
                Cash left after setting aside upcoming expenses, what is owed, and your reserve.
              } @else {
                Short by {{ money(-data.capacity) }}: the cash does not yet cover what is coming up and owed.
              }
            </p>
            @if (!data.cash.declared) {
              <p class="mt-2 text-sm text-amber-400">Enter your cash in hand and in bank below to get a real figure.</p>
            }
          </div>
          <!-- The sum, written out -->
          <table class="text-sm tabular-nums">
            <tbody>
              <tr><td class="pr-6 py-0.5 text-on-surface-variant">Total available cash</td><td class="text-right text-on-surface">{{ money(data.cash.totalCash) }}</td></tr>
              <tr><td class="pr-6 py-0.5 text-on-surface-variant">− Upcoming expense reserve</td><td class="text-right text-on-surface">{{ money(data.reserve.total) }}</td></tr>
              <tr><td class="pr-6 py-0.5 text-on-surface-variant">− Outstanding payables</td><td class="text-right text-on-surface">{{ money(data.outstanding.total) }}</td></tr>
              <tr><td class="pr-6 py-0.5 text-on-surface-variant">− Additional cash reserve</td><td class="text-right text-on-surface">{{ money(data.additionalReserve) }}</td></tr>
              <tr class="border-t border-outline-variant/20"><td class="pr-6 pt-1.5 font-semibold text-on-surface">= Purchasing capacity</td><td class="text-right pt-1.5 font-semibold" [class]="data.capacity >= 0 ? 'text-green-400' : 'text-error'">{{ money(data.capacity) }}</td></tr>
            </tbody>
          </table>
        </div>

        <!-- Consolidated view -->
        <div class="bg-surface-container rounded-xl border border-outline-variant/10 overflow-x-auto">
          <table class="w-full text-left text-sm min-w-[560px]">
            <thead>
              <tr class="bg-surface-container-low/50">
                <th class="th-label">Particulars</th>
                <th class="th-label text-right">Amount</th>
                <th class="th-label">Where it comes from</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-outline-variant/10">
              <tr><td class="px-6 py-3 text-on-surface">Cash in hand</td><td class="px-6 py-3 text-right tabular-nums whitespace-nowrap">{{ money(data.cash.cashInHand) }}</td><td class="px-6 py-3 text-on-surface-variant">Entered manually{{ data.cash.recordedAt ? ', ' + (data.cash.recordedAt | date: 'dd-MM-yyyy HH:mm') : '' }}</td></tr>
              <tr><td class="px-6 py-3 text-on-surface">Cash in bank</td><td class="px-6 py-3 text-right tabular-nums whitespace-nowrap">{{ money(data.cash.cashInBank) }}</td><td class="px-6 py-3 text-on-surface-variant">Entered manually</td></tr>
              <tr class="bg-surface-container-low/30"><td class="px-6 py-3 font-semibold text-on-surface">Total available cash</td><td class="px-6 py-3 text-right tabular-nums whitespace-nowrap font-semibold">{{ money(data.cash.totalCash) }}</td><td class="px-6 py-3 text-on-surface-variant">Hand + bank</td></tr>
              <tr>
                <td class="px-6 py-3 text-on-surface">Existing inventory value</td>
                <td class="px-6 py-3 text-right tabular-nums whitespace-nowrap">{{ money(data.inventory.valueAtCost) }}</td>
                <td class="px-6 py-3 text-on-surface-variant">
                  {{ data.inventory.units | number }} pieces at landing cost. Not cash, so not counted as available.
                  @if (data.inventory.unitsWithoutCost) { <span class="text-amber-400">{{ data.inventory.unitsWithoutCost }} piece{{ data.inventory.unitsWithoutCost === 1 ? '' : 's' }} without a landing cost left out.</span> }
                </td>
              </tr>
              <tr>
                <td class="px-6 py-3 text-on-surface">Monthly fixed expenses</td>
                <td class="px-6 py-3 text-right tabular-nums whitespace-nowrap">{{ money(data.fixed.monthlyFixedExpenses) }}</td>
                <td class="px-6 py-3 text-on-surface-variant">
                  Salaries {{ money(data.fixed.salaries) }} + recurring {{ money(data.fixed.recurring) }} ·
                  <a routerLink="/expenses" class="text-primary hover:underline">Expenses</a>
                </td>
              </tr>
              <tr>
                <td class="px-6 py-3 text-on-surface">Upcoming expense commitments</td>
                <td class="px-6 py-3 text-right tabular-nums whitespace-nowrap">{{ money(data.reserve.total) }}</td>
                <td class="px-6 py-3 text-on-surface-variant">
                  @for (m of data.reserve.months; track m.month; let last = $last) {
                    <span class="whitespace-nowrap">{{ monthLabel(m.month) }} {{ money(m.total) }}@if (m.lastDue) {<span class="text-on-surface-variant/70"> (due by {{ m.lastDue | date }})</span>}</span>@if (!last) {<span> + </span>}
                  } @empty {
                    Nothing unpaid falls due before {{ data.reserve.until | date }}
                  }
                  <span class="block text-[11px] text-on-surface-variant/70 mt-0.5">Unpaid fixed costs falling due from today to {{ data.reserve.until | date }}. Salaries and rent are paid by the 5th of the next month.</span>
                </td>
              </tr>
              <tr>
                <td class="px-6 py-3 text-on-surface">Outstanding payables</td>
                <td class="px-6 py-3 text-right tabular-nums whitespace-nowrap">{{ money(data.outstanding.total) }}</td>
                <td class="px-6 py-3 text-on-surface-variant">Recorded liabilities, listed below</td>
              </tr>
              <tr class="bg-surface-container-low/30">
                <td class="px-6 py-3 font-semibold text-on-surface">Available purchasing capacity</td>
                <td class="px-6 py-3 text-right tabular-nums whitespace-nowrap font-semibold" [class]="data.capacity >= 0 ? 'text-green-400' : 'text-error'">{{ money(data.capacity) }}</td>
                <td class="px-6 py-3 text-on-surface-variant">After your additional reserve of {{ money(data.additionalReserve) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <!-- Enter balances -->
          <div class="bg-surface-container rounded-xl border border-outline-variant/10 p-6 space-y-4 self-start">
            <p class="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">Update cash balances</p>
            <div class="grid grid-cols-2 gap-3">
              <label class="flex flex-col gap-1.5">
                <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Cash in hand (₹)</span>
                <input type="number" min="0" step="1" [(ngModel)]="balances.cashInHand"
                  class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none tabular-nums" />
              </label>
              <label class="flex flex-col gap-1.5">
                <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Cash in bank (₹)</span>
                <input type="number" min="0" step="1" [(ngModel)]="balances.cashInBank"
                  class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none tabular-nums" />
              </label>
            </div>
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Note</span>
              <input type="text" maxlength="300" [(ngModel)]="balances.note" placeholder="Optional, e.g. after the bank statement"
                class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            </label>
            <p class="text-[11px] text-on-surface-variant/70">These are balances, not sales or expenses. Each update is kept in the history.</p>
            <button (click)="saveBalances()" [disabled]="saving || !validBalances()"
              class="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold bg-gradient-cta text-white rounded-lg hover:shadow-glow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed">
              <span class="material-symbols-outlined text-lg">save</span> Save balances
            </button>

            @if (history.length) {
              <div class="pt-4 border-t border-outline-variant/10">
                <p class="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant mb-2">Recent updates</p>
                <table class="w-full text-xs">
                  <tbody class="divide-y divide-outline-variant/10">
                    @for (h of history; track h.id) {
                      <tr>
                        <td class="py-2 text-on-surface-variant whitespace-nowrap">{{ h.createdAt | date: 'dd-MM-yyyy HH:mm' }}</td>
                        <td class="py-2 text-right tabular-nums">{{ money(h.cashInHand) }}</td>
                        <td class="py-2 text-right tabular-nums">{{ money(h.cashInBank) }}</td>
                        <td class="py-2 pl-3 text-on-surface-variant truncate max-w-[10rem]">{{ h.recordedBy }}{{ h.note ? ' · ' + h.note : '' }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </div>

          <div class="space-y-6">
            <!-- Outstanding -->
            <div class="bg-surface-container rounded-xl border border-outline-variant/10 overflow-hidden">
              <p class="px-6 pt-5 pb-3 text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">Outstanding payables</p>
              <table class="w-full text-sm">
                <tbody class="divide-y divide-outline-variant/10">
                  @for (l of data.outstanding.lines; track l.key) {
                    <tr>
                      <td class="px-6 py-2.5 text-on-surface-variant">{{ l.label }}</td>
                      <td class="px-6 py-2.5 text-right tabular-nums" [class]="l.amount ? 'text-on-surface' : 'text-on-surface-variant/50'">{{ money(l.amount) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
              <p class="px-6 py-3 text-[11px] text-on-surface-variant/70 border-t border-outline-variant/10">
                Salaries and recurring bills not yet due are in the reserve, not here, so nothing counts twice. Only those past their due date are listed.
              </p>
            </div>

            <!-- Reserve settings -->
            <div class="bg-surface-container rounded-xl border border-outline-variant/10 p-6 space-y-4">
              <p class="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">Reserve settings</p>
              <div class="grid grid-cols-2 gap-3">
                <label class="flex flex-col gap-1.5">
                  <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Additional reserve (₹)</span>
                  <input type="number" min="0" step="500" [(ngModel)]="config.additionalReserve" [disabled]="!isOwner"
                    class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none tabular-nums disabled:opacity-60" />
                </label>
                <label class="flex flex-col gap-1.5">
                  <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Also reserve</span>
                  <select [(ngModel)]="config.reserveMonthsAhead" [disabled]="!isOwner"
                    class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none cursor-pointer disabled:opacity-60">
                    @for (n of monthsAheadOptions; track n) {
                      <option [ngValue]="n">{{ n === 0 ? 'Nothing beyond this month' : 'The next ' + (n === 1 ? 'month' : n + ' months') }}</option>
                    }
                  </select>
                </label>
              </div>
              <p class="text-[11px] text-on-surface-variant/70">
                Everything unpaid that falls due before the end of this month is always held back, including last month's salaries and rent due by the 5th. Owner only.
              </p>
              @if (isOwner) {
                <button (click)="saveConfig()" [disabled]="saving"
                  class="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold bg-surface-container-highest text-on-surface rounded-lg hover:bg-surface-container-high transition-colors disabled:opacity-50">
                  <span class="material-symbols-outlined text-lg">save</span> Save settings
                </button>
              }
            </div>
          </div>
        </div>
      </div>
    }
  `,
})
export class CashFlowComponent implements OnInit {
  data: CashFlow | null = null;
  history: Position[] = [];
  saving = false;
  balances = { cashInHand: null as number | null, cashInBank: null as number | null, note: '' };
  config = { additionalReserve: 0, reserveMonthsAhead: 1 };
  readonly monthsAheadOptions = Array.from({ length: MAX_RESERVE_MONTHS_AHEAD + 1 }, (_, i) => i);
  readonly isOwner: boolean;

  constructor(private api: ApiService, private notify: NotificationService, auth: AuthService) {
    this.isOwner = auth.hasRole(['owner']);
  }

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.api.get<any>('/finance/cash-flow').subscribe({
      next: (res) => {
        this.data = res.data;
        this.config = { ...res.data.config };
        if (res.data.cash.declared && this.balances.cashInHand == null) {
          this.balances.cashInHand = res.data.cash.cashInHand;
          this.balances.cashInBank = res.data.cash.cashInBank;
        }
      },
      error: (err) => this.notify.error(err.error?.error || 'Could not load the cash flow'),
    });
    this.api.get<any>('/finance/cash-position').subscribe({ next: (res) => (this.history = res.data || []) });
  }

  validBalances(): boolean {
    const ok = (v: unknown) => v !== null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
    return ok(this.balances.cashInHand) && ok(this.balances.cashInBank);
  }

  saveBalances(): void {
    if (this.saving || !this.validBalances()) return;
    this.saving = true;
    this.api
      .post<any>('/finance/cash-position', {
        cashInHand: Number(this.balances.cashInHand),
        cashInBank: Number(this.balances.cashInBank),
        note: this.balances.note || null,
      })
      .subscribe({
        next: () => {
          this.saving = false;
          this.balances.note = '';
          this.notify.success('Cash balances saved');
          this.load();
        },
        error: (err) => {
          this.saving = false;
          this.notify.error(err.error?.error || 'Could not save the balances');
        },
      });
  }

  saveConfig(): void {
    if (this.saving) return;
    this.saving = true;
    this.api
      .put<any>('/finance/cash-flow/config', {
        additionalReserve: Number(this.config.additionalReserve) || 0,
        reserveMonthsAhead: Number(this.config.reserveMonthsAhead),
      })
      .subscribe({
        next: () => {
          this.saving = false;
          this.notify.success('Reserve settings saved');
          this.load();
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

  monthLabel(month: string): string {
    return shortMonth(month);
  }
}
