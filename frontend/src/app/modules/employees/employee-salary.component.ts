import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  SALARY_ADJUSTMENT_REASONS,
  SALARY_ADJUSTMENT_REASON_VALUES,
  SalaryAdjustmentKindValue,
  SalaryAdjustmentReasonValue,
  inForce,
  salaryAdjustmentReasonLabel,
} from '@clothing-erp/shared';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { inr } from '../../shared/money';

interface Adjustment {
  id: number;
  date: string;
  kind: SalaryAdjustmentKindValue;
  reason: SalaryAdjustmentReasonValue;
  amount: number;
  remarks: string | null;
}

interface Revision {
  id: number;
  effectiveMonth: string;
  salaryType: 'fixed_monthly' | 'daily_wage';
  monthlySalary: number | null;
  perDayRate: number | null;
  createdAt: string;
}

interface SalaryLine {
  salaryType: 'fixed_monthly' | 'daily_wage';
  rate: number;
  employedDays: number;
  daysInMonth: number;
  commitment: number;
  additions: number;
  deductions: number;
  netPayable: number;
  unrecovered: number;
  paid: number;
  legacyPayroll: boolean;
}

interface SalaryMonth {
  employee: { id: number; firstName: string; lastName: string | null; joiningDate: string | null; leavingDate: string | null };
  month: string;
  salary: SalaryLine | null;
  adjustments: Adjustment[];
  revisions: Revision[];
  locked: string | null;
}

/**
 * KAN-12: one employee's salary for a month, and the occasional dated
 * addition or deduction. No attendance and no payroll run: the owner records
 * what changed and the net payable follows (and so does the salary entry in
 * Expenses). A full page, never a modal (house rule).
 */
@Component({
  selector: 'app-employee-salary',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, PageHeaderComponent],
  template: `
    <app-page-header [title]="data ? fullName() + ' · Salary' : 'Salary'" subtitle="Configured salary, manual additions and deductions, and what is payable for the month">
      <div class="flex items-center gap-2">
        <a routerLink="/employees" class="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold font-body bg-surface-container-highest/60 text-on-surface-variant rounded-lg hover:bg-surface-container-highest transition-colors">
          <span class="material-symbols-outlined text-lg">arrow_back</span> Employees
        </a>
        <a [routerLink]="['/employees', userId, 'edit']" class="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold font-body bg-surface-container-highest/60 text-on-surface-variant rounded-lg hover:bg-surface-container-highest transition-colors">
          <span class="material-symbols-outlined text-lg">edit</span> Change salary
        </a>
      </div>
    </app-page-header>

    <div class="space-y-6 max-w-5xl">
      <!-- Month switcher -->
      <div class="flex items-end gap-2">
        <button (click)="shiftMonth(-1)" aria-label="Previous month"
          class="w-11 h-11 rounded-xl bg-surface-container border border-outline-variant/20 flex items-center justify-center text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface transition-colors">
          <span class="material-symbols-outlined text-lg">chevron_left</span>
        </button>
        <label class="flex flex-col gap-1.5">
          <span class="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">Month</span>
          <input type="month" [(ngModel)]="month" (change)="load()"
            class="bg-surface-container border border-outline-variant/20 focus:border-primary-container text-on-surface px-4 py-3 rounded-xl outline-none text-sm" />
        </label>
        <button (click)="shiftMonth(1)" aria-label="Next month"
          class="w-11 h-11 rounded-xl bg-surface-container border border-outline-variant/20 flex items-center justify-center text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface transition-colors">
          <span class="material-symbols-outlined text-lg">chevron_right</span>
        </button>
      </div>

      @if (loading && !data) {
        <div class="flex items-center justify-center py-16">
          <div class="w-6 h-6 border-2 border-primary/30 border-t-primary rounded-full animate-spin"></div>
        </div>
      }

      @if (data) {
        <!-- The working, line by line -->
        <div class="bg-surface-container rounded-xl border border-outline-variant/10 overflow-hidden">
          @if (data.salary; as s) {
            <table class="w-full text-left text-sm">
              <tbody class="divide-y divide-outline-variant/10">
                <tr>
                  <td class="px-6 py-3 text-on-surface-variant">
                    {{ s.salaryType === 'fixed_monthly' ? 'Monthly fixed salary' : 'Per-day rate ' + money(s.rate) + ' × ' + s.employedDays + ' days' }}
                    @if (s.salaryType === 'fixed_monthly' && s.employedDays < s.daysInMonth) {
                      <span class="text-on-surface-variant/60">({{ money(s.rate) }} for {{ s.employedDays }} of {{ s.daysInMonth }} days)</span>
                    }
                  </td>
                  <td class="px-6 py-3 text-right tabular-nums text-on-surface">{{ money(s.commitment) }}</td>
                </tr>
                @for (a of data.adjustments; track a.id) {
                  @if (a.amount > 0) {
                    <tr>
                      <td class="px-6 py-2.5 text-on-surface-variant">{{ reasonLabel(a.reason) }} <span class="text-on-surface-variant/60">· {{ a.date | date }}</span></td>
                      <td class="px-6 py-2.5 text-right tabular-nums" [class]="a.kind === 'addition' ? 'text-green-400' : 'text-error'">
                        {{ a.kind === 'addition' ? '+' : '−' }}{{ money(a.amount) }}
                      </td>
                    </tr>
                  }
                }
                <tr class="bg-surface-container-low/50">
                  <td class="px-6 py-3.5 font-semibold text-on-surface">Net fixed salary payable</td>
                  <td class="px-6 py-3.5 text-right tabular-nums font-headline font-bold text-lg text-primary">{{ money(s.netPayable) }}</td>
                </tr>
              </tbody>
            </table>
            <div class="px-6 py-3 border-t border-outline-variant/10 flex flex-wrap gap-x-6 gap-y-1 text-xs text-on-surface-variant">
              <span>Paid so far: <span class="tabular-nums text-on-surface">{{ money(s.paid) }}</span></span>
              @if (s.unrecovered > 0) {
                <span class="text-amber-400">Deductions exceed the salary by {{ money(s.unrecovered) }}; this is not carried forward.</span>
              }
              @if (s.legacyPayroll) {
                <span>This month was settled under the old payroll; its figure stands.</span>
              }
              <a routerLink="/expenses" [queryParams]="{ month: month }" class="text-primary hover:underline ml-auto">Pay it in Expenses →</a>
            </div>
          } @else {
            <p class="px-6 py-8 text-sm text-on-surface-variant text-center">
              No salary in {{ monthLabel(month) }}{{ data.revisions.length ? '' : ': none has been set up yet' }}.
            </p>
          }
        </div>

        @if (data.locked) {
          <p class="text-sm text-amber-400 flex items-start gap-2">
            <span class="material-symbols-outlined text-base">lock</span>{{ data.locked }}
          </p>
        }

        <div class="grid grid-cols-1 lg:grid-cols-5 gap-6">
          <!-- Record an adjustment -->
          <div class="lg:col-span-2 bg-surface-container rounded-xl border border-outline-variant/10 p-6 space-y-4 self-start">
            <p class="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">
              {{ editingId ? 'Edit adjustment' : 'Record an adjustment' }}
            </p>

            <div class="grid grid-cols-2 gap-2">
              <button type="button" (click)="setKind('deduction')" [disabled]="!!data.locked"
                class="px-3 py-2.5 rounded-lg text-sm font-semibold border transition-colors"
                [class]="form.kind === 'deduction' ? 'bg-error/10 border-error/40 text-error' : 'border-outline-variant/20 text-on-surface-variant hover:bg-surface-container-high'">
                − Deduction
              </button>
              <button type="button" (click)="setKind('addition')" [disabled]="!!data.locked"
                class="px-3 py-2.5 rounded-lg text-sm font-semibold border transition-colors"
                [class]="form.kind === 'addition' ? 'bg-green-500/10 border-green-500/40 text-green-400' : 'border-outline-variant/20 text-on-surface-variant hover:bg-surface-container-high'">
                + Addition
              </button>
            </div>

            <div class="grid grid-cols-2 gap-3">
              <label class="flex flex-col gap-1.5">
                <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Date</span>
                <input type="date" [(ngModel)]="form.date" [min]="monthStart()" [max]="monthEnd()" [disabled]="!!data.locked"
                  class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
              </label>
              <label class="flex flex-col gap-1.5">
                <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Reason</span>
                <select [(ngModel)]="form.reason" (ngModelChange)="onReason()" [disabled]="!!data.locked"
                  class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none cursor-pointer">
                  @for (r of reasonsFor(form.kind); track r) {
                    <option [value]="r">{{ reasonLabel(r) }}</option>
                  }
                </select>
              </label>
            </div>

            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Amount (₹)</span>
              <input type="number" min="0" step="10" [(ngModel)]="form.amount" [disabled]="!!data.locked"
                class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none tabular-nums" />
              @if (form.reason === 'paid_leave') {
                <span class="text-[10px] text-on-surface-variant/70">Paid leave is recorded for the record and costs nothing unless you enter an amount.</span>
              } @else if (suggestedDayRate() && (form.reason === 'absent' || form.reason === 'unpaid_leave')) {
                <span class="text-[10px] text-on-surface-variant/70">One day at the per-day rate is {{ money(suggestedDayRate()!) }}. You decide the amount.</span>
              }
            </label>

            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] uppercase tracking-wider text-on-surface-variant">Remarks</span>
              <input type="text" maxlength="500" [(ngModel)]="form.remarks" [disabled]="!!data.locked" placeholder="Optional"
                class="px-3 py-2.5 text-sm bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            </label>

            <div class="flex items-center gap-2">
              <button (click)="save()" [disabled]="saving || !!data.locked || !canSave()"
                class="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold bg-gradient-cta text-white rounded-lg hover:shadow-glow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed">
                <span class="material-symbols-outlined text-lg">{{ editingId ? 'save' : 'add' }}</span>
                {{ editingId ? 'Save changes' : 'Record' }}
              </button>
              @if (editingId) {
                <button (click)="resetForm()" class="px-4 py-2.5 text-sm text-on-surface-variant hover:text-on-surface">Cancel</button>
              }
            </div>
          </div>

          <!-- This month's adjustments -->
          <div class="lg:col-span-3 bg-surface-container rounded-xl border border-outline-variant/10 overflow-hidden self-start">
            <p class="px-6 pt-5 pb-3 text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">Adjustments in {{ monthLabel(month) }}</p>
            @if (data.adjustments.length === 0) {
              <p class="px-6 pb-6 text-sm text-on-surface-variant">None recorded.</p>
            } @else {
              <table class="w-full text-left text-sm">
                <tbody class="divide-y divide-outline-variant/10">
                  @for (a of data.adjustments; track a.id) {
                    <tr [class.bg-surface-container-high]="editingId === a.id">
                      <td class="px-6 py-3 whitespace-nowrap text-on-surface-variant">{{ a.date | date }}</td>
                      <td class="px-2 py-3">
                        <p class="text-on-surface">{{ reasonLabel(a.reason) }}</p>
                        @if (a.remarks) { <p class="text-xs text-on-surface-variant/70">{{ a.remarks }}</p> }
                      </td>
                      <td class="px-2 py-3 text-right tabular-nums whitespace-nowrap"
                        [class]="a.amount === 0 ? 'text-on-surface-variant/60' : a.kind === 'addition' ? 'text-green-400' : 'text-error'">
                        @if (a.amount === 0) { No change } @else { {{ a.kind === 'addition' ? '+' : '−' }}{{ money(a.amount) }} }
                      </td>
                      <td class="px-4 py-3 text-right whitespace-nowrap">
                        @if (!data.locked) {
                          <button (click)="edit(a)" title="Edit" class="w-8 h-8 rounded-lg inline-flex items-center justify-center text-on-surface-variant/60 hover:bg-surface-container-high hover:text-on-surface">
                            <span class="material-symbols-outlined text-lg">edit</span>
                          </button>
                          <button (click)="remove(a)" title="Delete" class="w-8 h-8 rounded-lg inline-flex items-center justify-center text-on-surface-variant/60 hover:bg-red-500/10 hover:text-red-400">
                            <span class="material-symbols-outlined text-lg">delete</span>
                          </button>
                        }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            }
          </div>
        </div>

        <!-- Salary history -->
        @if (data.revisions.length) {
          <div class="bg-surface-container rounded-xl border border-outline-variant/10 overflow-hidden">
            <p class="px-6 pt-5 pb-3 text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">Salary history</p>
            <table class="w-full text-left text-sm">
              <tbody class="divide-y divide-outline-variant/10">
                @for (r of data.revisions; track r.id) {
                  <tr>
                    <td class="px-6 py-3 text-on-surface-variant whitespace-nowrap">From {{ monthLabel(r.effectiveMonth) }}</td>
                    <td class="px-6 py-3 text-on-surface tabular-nums">
                      {{ r.salaryType === 'fixed_monthly' ? money(r.monthlySalary || 0) + ' / month' : money(r.perDayRate || 0) + ' / day' }}
                    </td>
                    <td class="px-6 py-3 text-right text-xs text-on-surface-variant/70">
                      @if (r.salaryType === 'fixed_monthly' && r.perDayRate) { Per-day rate {{ money(r.perDayRate) }} }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      }
    </div>
  `,
})
export class EmployeeSalaryComponent implements OnInit {
  userId = 0;
  month = '';
  data: SalaryMonth | null = null;
  loading = false;
  saving = false;
  editingId: number | null = null;

  form = this.blankForm();

  constructor(
    private route: ActivatedRoute,
    private api: ApiService,
    private notify: NotificationService
  ) {}

  ngOnInit(): void {
    this.userId = Number(this.route.snapshot.paramMap.get('id'));
    this.month = this.route.snapshot.queryParamMap.get('month') || this.istYmd().slice(0, 7);
    this.form = this.blankForm();
    this.load();
  }

  private istYmd(d = new Date()): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }

  private blankForm() {
    const today = this.istYmd();
    const inMonth = this.month && today.startsWith(this.month) ? today : this.month ? `${this.month}-01` : today;
    return {
      kind: 'deduction' as SalaryAdjustmentKindValue,
      reason: 'absent' as SalaryAdjustmentReasonValue,
      date: inMonth,
      amount: null as number | null,
      remarks: '',
    };
  }

  load(): void {
    if (!this.month) return;
    this.loading = true;
    this.api.get<any>(`/employees/${this.userId}/salary`, { month: this.month }).subscribe({
      next: (res) => {
        this.data = res.data;
        this.loading = false;
        if (!this.editingId) this.form = this.blankForm();
      },
      error: (err) => {
        this.loading = false;
        this.notify.error(err.error?.error || 'Could not load the salary');
      },
    });
  }

  shiftMonth(delta: number): void {
    const [y, m] = this.month.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    this.month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    this.editingId = null;
    this.load();
  }

  fullName(): string {
    const e = this.data?.employee;
    return e ? `${e.firstName} ${e.lastName ?? ''}`.trim() : '';
  }

  reasonsFor(kind: SalaryAdjustmentKindValue): SalaryAdjustmentReasonValue[] {
    return SALARY_ADJUSTMENT_REASON_VALUES.filter((r) => SALARY_ADJUSTMENT_REASONS[r].kinds.includes(kind));
  }

  reasonLabel(reason: string): string {
    return salaryAdjustmentReasonLabel(reason);
  }

  setKind(kind: SalaryAdjustmentKindValue): void {
    this.form.kind = kind;
    if (!SALARY_ADJUSTMENT_REASONS[this.form.reason].kinds.includes(kind)) {
      this.form.reason = this.reasonsFor(kind)[0];
      this.onReason();
    }
  }

  onReason(): void {
    if (this.form.reason === 'paid_leave' && this.form.amount == null) this.form.amount = 0;
  }

  /** The per-day rate in force this month, offered as a hint for an absence. */
  suggestedDayRate(): number | null {
    const r = this.data ? inForce(this.data.revisions, this.month) : null;
    return r?.perDayRate ? Number(r.perDayRate) : null;
  }

  canSave(): boolean {
    const amount = Number(this.form.amount);
    if (!this.form.date || this.form.amount == null || !Number.isFinite(amount) || amount < 0) return false;
    return this.form.reason === 'paid_leave' || amount > 0;
  }

  monthStart(): string {
    return `${this.month}-01`;
  }

  monthEnd(): string {
    const [y, m] = this.month.split('-').map(Number);
    return `${this.month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
  }

  edit(a: Adjustment): void {
    this.editingId = a.id;
    this.form = { kind: a.kind, reason: a.reason, date: a.date, amount: a.amount, remarks: a.remarks ?? '' };
  }

  resetForm(): void {
    this.editingId = null;
    this.form = this.blankForm();
  }

  save(): void {
    if (this.saving || !this.canSave()) return;
    this.saving = true;
    const body = { ...this.form, amount: Number(this.form.amount), remarks: this.form.remarks || null };
    const base = `/employees/${this.userId}/salary/adjustments`;
    const req$ = this.editingId ? this.api.put<any>(`${base}/${this.editingId}`, body) : this.api.post<any>(base, body);
    req$.subscribe({
      next: () => {
        this.saving = false;
        this.notify.success(this.editingId ? 'Adjustment updated' : 'Adjustment recorded');
        this.editingId = null;
        // An adjustment dated in another month moves that month: follow it.
        if (!body.date.startsWith(this.month)) this.month = body.date.slice(0, 7);
        this.load();
      },
      error: (err) => {
        this.saving = false;
        this.notify.error(err.error?.error || 'Could not save the adjustment');
      },
    });
  }

  remove(a: Adjustment): void {
    if (!confirm(`Delete the ${this.reasonLabel(a.reason)} ${a.kind} of ${this.money(a.amount)} on ${a.date}?`)) return;
    this.api.delete<any>(`/employees/${this.userId}/salary/adjustments/${a.id}`).subscribe({
      next: () => {
        this.notify.success('Adjustment deleted');
        if (this.editingId === a.id) this.resetForm();
        this.load();
      },
      error: (err) => this.notify.error(err.error?.error || 'Could not delete the adjustment'),
    });
  }

  money(v: number): string {
    return inr(v);
  }

  monthLabel(month: string): string {
    const [y, m] = month.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
}
