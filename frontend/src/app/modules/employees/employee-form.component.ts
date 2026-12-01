import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';

interface Branch {
  id: number;
  name: string;
}

interface ApiResponse<T> {
  success: boolean;
  data: T;
}

@Component({
  selector: 'app-employee-form',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, PageHeaderComponent],
  template: `
    <app-page-header [title]="isEdit ? 'Edit Employee' : 'Add Employee'" [subtitle]="isEdit ? 'Update employee information' : 'Add a new team member'">
      <div class="flex items-center gap-2">
        <a routerLink="/employees" class="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold font-body bg-surface-container-highest/60 text-on-surface-variant rounded-lg hover:bg-surface-container-highest transition-colors cursor-pointer">
          <span class="material-symbols-outlined text-lg">arrow_back</span> Back
        </a>
        <button (click)="save()" [disabled]="saving || !form.firstName || (!isEdit && !form.password)"
          class="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold font-body bg-gradient-cta text-white rounded-lg hover:shadow-glow-sm transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
          @if (saving) {
            <div class="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin"></div>
          } @else {
            <span class="material-symbols-outlined text-lg">save</span>
          }
          {{ isEdit ? 'Update' : 'Create' }}
        </button>
      </div>
    </app-page-header>

    @if (loading) {
      <div class="flex items-center justify-center py-16">
        <div class="w-6 h-6 border-2 border-primary/30 border-t-primary rounded-full animate-spin"></div>
      </div>
    } @else {
      <div class="max-w-2xl">
        <div class="bg-surface-container/60 border border-outline-variant/10 rounded-2xl p-6 space-y-5">

          <div class="grid grid-cols-2 gap-4">
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">First Name *</span>
              <input type="text" [(ngModel)]="form.firstName" placeholder="John"
                class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            </label>
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Last Name</span>
              <input type="text" [(ngModel)]="form.lastName" placeholder="Doe"
                class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            </label>
          </div>

          <label class="flex flex-col gap-1.5">
            <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Email</span>
            <input type="email" [(ngModel)]="form.email" placeholder="john&#64;clothingerp.com"
              class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
          </label>

          <label class="flex flex-col gap-1.5">
            <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Phone</span>
            <input type="tel" [(ngModel)]="form.phone" placeholder="+91 98765 43210"
              class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
          </label>

          <div class="grid grid-cols-2 gap-4">
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Role</span>
              <select [(ngModel)]="form.role"
                class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none cursor-pointer">
                @for (r of roles; track r.value) {
                  <option [value]="r.value">{{ r.label }}</option>
                }
              </select>
            </label>
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Branch</span>
              <select [(ngModel)]="form.branchId"
                class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none cursor-pointer">
                <option [ngValue]="null">Select branch...</option>
                @for (b of branches; track b.id) {
                  <option [ngValue]="b.id">{{ b.name }}</option>
                }
              </select>
            </label>
          </div>

          <div class="grid grid-cols-2 gap-4">
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Commission Rate (%)</span>
              <div class="relative w-full">
                <input type="number" [(ngModel)]="form.commissionRate" min="0" max="100" step="0.5" placeholder="0"
                  class="w-full px-3 py-2.5 pr-8 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
                <span class="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-on-surface-variant/60">%</span>
              </div>
              <p class="text-[10px] text-on-surface-variant/60">Percentage of sale amount earned as commission</p>
            </label>
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Daily Sales Target (₹)</span>
              <div class="relative w-full">
                <span class="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-on-surface-variant/60">₹</span>
                <input type="number" [(ngModel)]="form.commissionThreshold" min="0" step="100" placeholder="0"
                  class="w-full pl-7 pr-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
              </div>
              <p class="text-[10px] text-on-surface-variant/60">Commission is earned only on this employee's daily sales above this amount. 0 = no target.</p>
            </label>
          </div>

          <!-- Salary (KAN-12): configured once, kept until changed; feeds the monthly fixed expenses -->
          <div class="pt-4 border-t border-outline-variant/10 space-y-4">
            <div class="flex items-center justify-between gap-3">
              <p class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Salary</p>
              @if (isEdit) {
                <a [routerLink]="['/employees', employeeId, 'salary']"
                  class="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">
                  <span class="material-symbols-outlined text-base">tune</span> Salary &amp; adjustments
                </a>
              }
            </div>

            <div class="grid grid-cols-2 gap-4">
              <label class="flex flex-col gap-1.5">
                <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Joining Date</span>
                <input type="date" [(ngModel)]="form.joiningDate"
                  class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
                <p class="text-[10px] text-on-surface-variant/60">Salary counts from this day.</p>
              </label>
              <label class="flex flex-col gap-1.5">
                <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Leaving Date</span>
                <input type="date" [(ngModel)]="form.leavingDate" [min]="form.joiningDate || null"
                  class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
                <p class="text-[10px] text-on-surface-variant/60">Last working day. Salary stops after it; records stay.</p>
              </label>
            </div>

            <div class="grid grid-cols-2 gap-4">
              <label class="flex flex-col gap-1.5">
                <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Salary Type</span>
                <select [(ngModel)]="form.salaryType"
                  class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none cursor-pointer">
                  @if (!loadedSalary) {
                    <option [ngValue]="null">No salary</option>
                  }
                  <option value="fixed_monthly">Fixed monthly salary</option>
                  <option value="daily_wage">Per-day salary rate</option>
                </select>
              </label>
              @if (form.salaryType === 'fixed_monthly') {
                <label class="flex flex-col gap-1.5">
                  <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Monthly Salary (₹) *</span>
                  <input type="number" min="0" step="100" [(ngModel)]="form.monthlySalary" placeholder="0"
                    class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
                </label>
              }
              @if (form.salaryType) {
                <label class="flex flex-col gap-1.5">
                  <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">
                    Per Day Rate (₹){{ form.salaryType === 'daily_wage' ? ' *' : '' }}
                  </span>
                  <input type="number" min="0" step="10" [(ngModel)]="form.perDayRate" placeholder="0"
                    class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
                  <p class="text-[10px] text-on-surface-variant/60">
                    {{ form.salaryType === 'daily_wage'
                      ? 'Paid for every day on the books; record days off as deductions.'
                      : 'Optional. Suggested as the amount when you record an absence.' }}
                  </p>
                </label>
              }
            </div>

            @if (salaryChanged()) {
              <label class="flex flex-col gap-1.5 max-w-xs">
                <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">New salary applies from</span>
                <input type="month" [(ngModel)]="form.salaryEffectiveMonth" [min]="minEffectiveMonth()"
                  class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
                <p class="text-[10px] text-on-surface-variant/60">
                  {{ loadedSalary ? 'Earlier months keep the salary they had.' : 'The first salary can start in the joining month.' }}
                </p>
              </label>
            }

          </div>

          @if (isEdit) {
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Status</span>
              <div class="flex items-center gap-3 h-[42px]">
                <input type="checkbox" [ngModel]="form.isActive" (ngModelChange)="setActive($event)" class="w-5 h-5 rounded" />
                <span class="text-sm font-body text-on-surface">{{ form.isActive ? 'Active' : 'Inactive' }}</span>
              </div>
              @if (!form.isActive) {
                <p class="text-[11px] text-on-surface-variant/70">
                  Disabled from the leaving date above (their last working day). Salary counts up to it; their commission no longer counts anywhere.
                </p>
              }
            </label>
          }

          <label class="flex flex-col gap-1.5 pt-2 border-t border-outline-variant/10">
            <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">
              {{ isEdit ? 'Reset Password' : 'Password *' }}
            </span>
            <input type="password" [(ngModel)]="form.password" autocomplete="new-password"
              [placeholder]="isEdit ? 'Leave blank to keep current password' : 'At least 6 characters'"
              class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            <p class="text-[10px] text-on-surface-variant/60">
              {{ isEdit ? 'Only fill this in to change the login password.' : 'The employee logs in with their email and this password.' }}
            </p>
          </label>
        </div>
      </div>
    }
  `,
})
export class EmployeeFormComponent implements OnInit {
  isEdit = false;
  loading = false;
  saving = false;
  employeeId: number | null = null;
  branches: Branch[] = [];

  form = {
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    role: 'staff',
    branchId: null as number | null,
    commissionRate: 0,
    commissionThreshold: 0,
    joiningDate: '' as string,
    leavingDate: '' as string,
    salaryType: null as 'fixed_monthly' | 'daily_wage' | null,
    monthlySalary: null as number | null,
    perDayRate: null as number | null,
    salaryEffectiveMonth: '' as string,
    isActive: true,
    password: '',
  };

  /** The salary as loaded, to tell whether this save is a salary change. */
  loadedSalary: { salaryType: string; monthlySalary: number | null; perDayRate: number | null } | null = null;
  /** Inactive employees disabled before the date stamp existed may have none; anyone else must keep one. */
  hadLeavingDate = false;
  loadedActive = true;

  private readonly thisMonth = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).format(new Date());

  salaryChanged(): boolean {
    const f = this.form;
    if (!f.salaryType) return false;
    const l = this.loadedSalary;
    const n = (v: unknown) => (v === '' || v == null ? null : Number(v));
    return (
      !l ||
      l.salaryType !== f.salaryType ||
      n(l.monthlySalary) !== (f.salaryType === 'fixed_monthly' ? n(f.monthlySalary) : null) ||
      n(l.perDayRate) !== n(f.perDayRate)
    );
  }

  /** A first salary may start in the past (joining month); a change starts now or later. */
  minEffectiveMonth(): string | null {
    return this.loadedSalary ? this.thisMonth : null;
  }

  roles = [
    { value: 'owner', label: 'Owner' },
    { value: 'manager', label: 'Manager' },
    { value: 'supervisor', label: 'Supervisor' },
    { value: 'cashier', label: 'Cashier' },
    { value: 'staff', label: 'Staff' },
  ];

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private api: ApiService,
    private notify: NotificationService
  ) {}

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id');
    this.isEdit = !!id;
    this.employeeId = id ? parseInt(id, 10) : null;
    this.loadBranches();
    if (this.employeeId) this.loadEmployee(this.employeeId);
  }

  loadBranches(): void {
    this.api.get<ApiResponse<Branch[]>>('/branches').subscribe({
      next: (res) => (this.branches = res.data ?? []),
    });
  }

  loadEmployee(id: number): void {
    this.loading = true;
    this.api.get<ApiResponse<any>>(`/employees`).subscribe({
      next: (res) => {
        const emp = (res.data ?? []).find((e: any) => e.id === id);
        if (emp) {
          this.form = {
            firstName: emp.firstName ?? '',
            lastName: emp.lastName ?? '',
            email: emp.email ?? '',
            phone: emp.phone ?? '',
            role: emp.role ?? 'staff',
            branchId: emp.branch?.id ?? emp.branchId ?? null,
            commissionRate: Number(emp.commissionRate ?? 0),
            commissionThreshold: Number(emp.commissionThreshold ?? 0),
            // Prisma @db.Date serialises as an ISO datetime — the date half is
            // already the intended IST day, so slice rather than re-parse.
            joiningDate: emp.joiningDate ? String(emp.joiningDate).slice(0, 10) : '',
            leavingDate: emp.leavingDate ? String(emp.leavingDate).slice(0, 10) : '',
            salaryType: emp.salaryType ?? null,
            monthlySalary: emp.monthlySalary != null ? Number(emp.monthlySalary) : null,
            perDayRate: emp.perDayRate != null ? Number(emp.perDayRate) : null,
            salaryEffectiveMonth: this.thisMonth,
            isActive: emp.isActive ?? true,
            password: '',
          };
          this.hadLeavingDate = !!emp.leavingDate;
          this.loadedActive = emp.isActive ?? true;
          this.loadedSalary = emp.salaryType
            ? {
                salaryType: emp.salaryType,
                monthlySalary: emp.monthlySalary != null ? Number(emp.monthlySalary) : null,
                perDayRate: emp.perDayRate != null ? Number(emp.perDayRate) : null,
              }
            : null;
        }
        this.loading = false;
      },
      error: () => {
        this.loading = false;
        this.notify.error('Failed to load employee');
      },
    });
  }

  /** Switching off needs a last working day (today unless one is set); switching on clears it. */
  setActive(active: boolean): void {
    this.form.isActive = active;
    if (!active && !this.form.leavingDate) {
      this.form.leavingDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    }
    if (active) this.form.leavingDate = '';
  }

  save(): void {
    if (this.saving) return;
    if (this.isEdit && !this.form.isActive && !this.form.leavingDate && (this.hadLeavingDate || this.loadedActive)) {
      this.notify.error('Enter the last working day (Leaving Date) for an inactive employee');
      return;
    }
    this.saving = true;

    const body: any = { ...this.form };
    if (!body.phone) body.phone = null;
    if (!body.joiningDate) body.joiningDate = null;
    if (!body.leavingDate) body.leavingDate = null;
    if (body.monthlySalary === '' ) body.monthlySalary = null;
    if (body.perDayRate === '') body.perDayRate = null;
    // Only a changed salary is sent: an unchanged one would be a no-op revision.
    if (!this.salaryChanged()) {
      delete body.salaryType;
      delete body.monthlySalary;
      delete body.perDayRate;
      delete body.salaryEffectiveMonth;
    } else if (!this.loadedSalary && !body.salaryEffectiveMonth) {
      // A first salary starts in the joining month unless told otherwise.
      body.salaryEffectiveMonth = body.joiningDate ? body.joiningDate.slice(0, 7) : this.thisMonth;
    }

    const req$ = this.isEdit
      ? this.api.put<ApiResponse<any>>(`/employees/${this.employeeId}`, body)
      : this.api.post<ApiResponse<any>>('/employees', body);

    req$.subscribe({
      next: () => {
        this.saving = false;
        this.notify.success(this.isEdit ? 'Employee updated' : 'Employee created');
        this.router.navigate(['/employees']);
      },
      error: (err) => {
        this.saving = false;
        this.notify.error(err.error?.error || 'Failed to save employee');
      },
    });
  }
}
