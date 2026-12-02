import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { inr, shortMonth } from '../../shared/money';

interface Bill {
  id: number;
  userId: number;
  amount: number;
  rate: number;
  status: string;
  saleId: number;
  saleNumber: string;
  saleTotal: number;
}

interface Day {
  date: string;
  total: number;
  pending: number;
  paid: number;
  byUser: Record<string, number>;
  bills: Bill[];
}

interface Earner {
  id: number;
  name: string;
  total: number;
  pending: number;
  paid: number;
}

interface MonthData {
  month: string;
  employees: Earner[];
  days: Day[];
  totals: { total: number; pending: number; paid: number };
}

const istYmd = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function lastDay(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

/**
 * KAN-12 review: commission day by day for one month, active employees only.
 * One row per trading day with what each person earned; a click opens that
 * day's bills. Calculating and paying use the existing commission endpoints.
 */
@Component({
  selector: 'app-commissions',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './commissions.component.html',
})
export class CommissionsComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();

  readonly thisMonth = istYmd().slice(0, 7);
  month = this.thisMonth;
  data: MonthData | null = null;
  loading = true;
  calculating = false;
  busy = false;
  open = new Set<string>();
  /** One employee picked from the cards: the table and totals show only them. */
  selected: number | null = null;
  commissionMode: 'item_level' | 'bill_level' = 'item_level';

  readonly inr = inr;
  readonly monthLabel = shortMonth;

  constructor(
    private api: ApiService,
    private notify: NotificationService,
    private route: ActivatedRoute
  ) {}

  ngOnInit(): void {
    const asked = this.route.snapshot.queryParamMap.get('month');
    if (asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) && asked <= this.thisMonth) this.month = asked;
    this.api
      .get<any>('/settings/commission-mode')
      .pipe(takeUntil(this.destroy$))
      .subscribe({ next: (res: any) => (this.commissionMode = res.data?.commissionMode ?? 'item_level') });
    this.load();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  load(): void {
    this.loading = !this.data;
    this.api
      .get<any>('/employees/commissions/days', { month: this.month })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.data = res.data;
          this.loading = false;
        },
        error: (err) => {
          this.loading = false;
          this.notify.error(err.error?.error || 'Could not load commissions');
        },
      });
  }

  step(n: number): void {
    const next = addMonths(this.month, n);
    if (next > this.thisMonth) return;
    this.month = next;
    this.open.clear();
    this.selected = null;
    this.load();
  }

  toggle(date: string): void {
    if (this.open.has(date)) this.open.delete(date);
    else this.open.add(date);
  }

  select(id: number | null): void {
    this.selected = this.selected === id ? null : id;
    this.open.clear();
  }

  /** Employee columns on screen: everyone, or the one picked. */
  get columns(): Earner[] {
    const all = this.data?.employees ?? [];
    return this.selected == null ? all : all.filter((e) => e.id === this.selected);
  }

  /** Days on screen, narrowed to the picked employee's bills and amounts. */
  get days(): Day[] {
    const days = this.data?.days ?? [];
    if (this.selected == null) return days;
    const id = this.selected;
    return days
      .map((d) => {
        const bills = d.bills.filter((b) => b.userId === id);
        const sum = (status?: string) =>
          Math.round(bills.filter((b) => !status || b.status === status).reduce((t, b) => t + b.amount, 0) * 100) / 100;
        return { ...d, bills, total: sum(), pending: sum('pending'), paid: sum('paid') };
      })
      .filter((d) => d.bills.length > 0);
  }

  /** Month totals for what is on screen. */
  get totals(): { total: number; pending: number; paid: number } {
    if (!this.data) return { total: 0, pending: 0, paid: 0 };
    if (this.selected == null) return this.data.totals;
    const e = this.data.employees.find((x) => x.id === this.selected);
    return e ? { total: e.total, pending: e.pending, paid: e.paid } : { total: 0, pending: 0, paid: 0 };
  }

  nameOf(userId: number): string {
    return this.data?.employees.find((e) => e.id === userId)?.name ?? '';
  }

  /** "Mon 02" for a date in the month on screen. */
  dayLabel(date: string): string {
    const d = new Date(`${date}T00:00:00Z`);
    const weekday = d.toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' });
    return `${date.slice(8, 10)}-${date.slice(5, 7)}-${date.slice(0, 4)} · ${weekday}`;
  }

  statusOf(x: { pending: number; paid: number }): 'paid' | 'pending' | 'part' {
    if (x.pending <= 0.005) return 'paid';
    return x.paid > 0.005 ? 'part' : 'pending';
  }

  /** Re-run the commission calculation over this month (to today for the current one). */
  calculate(): void {
    if (this.calculating) return;
    const today = istYmd();
    const end = lastDay(this.month) < today ? lastDay(this.month) : today;
    this.calculating = true;
    this.api
      .get<any>('/employees/commissions/calculate', { startDate: `${this.month}-01`, endDate: end })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: any) => {
          this.calculating = false;
          const d = res.data;
          const parts = [`${d.created} commission${d.created === 1 ? '' : 's'} worked out`];
          if (d.skipped) parts.push(`${d.skipped} already paid left as they were`);
          this.notify.success(parts.join(', '));
          this.load();
        },
        error: (err) => {
          this.calculating = false;
          this.notify.error(err.error?.error || 'Could not calculate commissions');
        },
      });
  }

  /** Mark one person's pending commission for the whole month as paid. */
  payEmployee(e: Earner): void {
    if (this.busy || e.pending <= 0) return;
    if (!confirm(`Mark ${inr(e.pending)} of ${this.monthLabel(this.month)} commission for ${e.name} as paid?`)) return;
    this.payRange(`${this.month}-01`, lastDay(this.month), e.id);
  }

  /** Mark one day's pending commission as paid: everyone's, or the picked employee's. */
  payDay(day: Day): void {
    if (this.busy || day.pending <= 0) return;
    const who = this.selected != null ? ` for ${this.nameOf(this.selected)}` : '';
    if (!confirm(`Mark ${inr(day.pending)} commission${who} on ${this.dayLabel(day.date)} as paid?`)) return;
    this.payRange(day.date, day.date, this.selected ?? undefined);
  }

  private payRange(startDate: string, endDate: string, userId?: number): void {
    this.busy = true;
    this.api
      .post<any>('/employees/commissions/pay-bulk', { startDate, endDate, activeOnly: true, ...(userId ? { userId } : {}) })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: any) => {
          this.busy = false;
          this.notify.success(res.message || 'Commission marked as paid');
          this.load();
        },
        error: (err) => {
          this.busy = false;
          this.notify.error(err.error?.error || 'Could not mark commission as paid');
        },
      });
  }

  payBill(bill: Bill): void {
    if (this.busy) return;
    this.busy = true;
    this.api
      .put<any>(`/employees/commissions/${bill.id}/pay`, {})
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          this.busy = false;
          this.notify.success(`Commission on ${bill.saleNumber} marked as paid`);
          this.load();
        },
        error: (err) => {
          this.busy = false;
          this.notify.error(err.error?.error || 'Could not mark commission as paid');
        },
      });
  }
}
