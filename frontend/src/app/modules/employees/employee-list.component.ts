import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';

interface Employee {
  id: number;
  firstName: string;
  lastName?: string | null;
  email?: string | null;
  phone?: string;
  role: string;
  status: string;
  branch?: { id: number; name: string };
  salaryType?: 'fixed_monthly' | 'daily_wage' | null;
  monthlySalary?: string | number | null;
  perDayRate?: string | number | null;
  joiningDate?: string | null;
  leavingDate?: string | null;
  createdAt: string;
}

interface ApiResponse<T> {
  success: boolean;
  data: T;
  meta?: { total: number; page: number; limit: number };
}

@Component({
  selector: 'app-employee-list',
  standalone: true,
  imports: [CommonModule, RouterModule, FormsModule],
  templateUrl: './employee-list.component.html',
})
export class EmployeeListComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();

  employees: Employee[] = [];
  loading = true;
  searchQuery = '';

  /** Active / Inactive tab. Disabled employees live under the Inactive tab. */
  statusFilter: 'active' | 'inactive' = 'active';

  page = 1;
  limit = 20;
  total = 0;

  constructor(
    private api: ApiService,
    private notify: NotificationService
  ) {}

  ngOnInit(): void {
    this.loadEmployees();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadEmployees(): void {
    this.loading = true;
    const params: Record<string, string | number | boolean> = {
      page: this.page,
      limit: this.limit,
      status: this.statusFilter,
    };
    if (this.searchQuery) params['search'] = this.searchQuery;

    this.api
      .get<ApiResponse<Employee[]>>('/employees', params)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.employees = res.data || [];
          this.total = res.meta?.total ?? this.employees.length;
          this.loading = false;
        },
        error: () => {
          this.loading = false;
          this.notify.error('Failed to load employees');
        },
      });
  }

  onSearch(): void {
    this.page = 1;
    this.loadEmployees();
  }

  setStatusFilter(status: 'active' | 'inactive'): void {
    if (this.statusFilter === status) return;
    this.statusFilter = status;
    this.page = 1;
    this.loadEmployees();
  }

  /** The employee whose "last working day" row is open, and the date in it. */
  disablingId: number | null = null;
  lastWorkingDay = '';
  saving = false;

  private today(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  }

  /** Disabling asks for the last working day first; enabling is one click. */
  toggleActive(emp: Employee, event: Event): void {
    event.stopPropagation();
    if (emp.status === 'active') {
      this.disablingId = this.disablingId === emp.id ? null : emp.id;
      this.lastWorkingDay = this.today();
      return;
    }
    this.save(emp, { isActive: true }, 'enabled');
  }

  confirmDisable(emp: Employee): void {
    if (!this.lastWorkingDay) return;
    this.save(emp, { isActive: false, leavingDate: this.lastWorkingDay }, 'disabled');
  }

  private save(emp: Employee, body: Record<string, unknown>, verb: string): void {
    if (this.saving) return;
    this.saving = true;
    this.api
      .put<ApiResponse<Employee>>(`/employees/${emp.id}`, body)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          this.saving = false;
          this.disablingId = null;
          const name = [emp.firstName, emp.lastName].filter(Boolean).join(' ');
          this.notify.success(`${name} ${verb}`);
          this.loadEmployees();
        },
        error: (err) => {
          this.saving = false;
          this.notify.error(err.error?.error || 'Failed to update employee');
        },
      });
  }

  formatRole(role: string): string {
    return role
      .split('_')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ');
  }

  getRoleClasses(role: string): string {
    switch (role.toLowerCase()) {
      case 'admin':
        return 'bg-primary-container/15 text-primary';
      case 'manager':
        return 'bg-tertiary/15 text-tertiary';
      case 'supervisor':
        return 'bg-sky-500/10 text-sky-300';
      case 'cashier':
        return 'bg-green-500/10 text-green-400';
      default:
        return 'bg-surface-variant/30 text-on-surface-variant';
    }
  }

  /** A leaving date in the past reads "Left", one still to come "Leaves". */
  hasLeft(emp: Employee): boolean {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    return !!emp.leavingDate && String(emp.leavingDate).slice(0, 10) < today;
  }

  formatCurrency(value: string | number | null | undefined): string {
    return '₹' + Number(value ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }

  getStatusClasses(status: string): string {
    switch (status?.toLowerCase()) {
      case 'active':
        return 'bg-green-500/10 text-green-400';
      case 'inactive':
        return 'bg-red-500/10 text-red-400';
      default:
        return 'bg-surface-variant/30 text-on-surface-variant';
    }
  }

  get totalPages(): number {
    return Math.ceil(this.total / this.limit);
  }

  prevPage(): void {
    if (this.page > 1) {
      this.page--;
      this.loadEmployees();
    }
  }

  nextPage(): void {
    if (this.page < this.totalPages) {
      this.page++;
      this.loadEmployees();
    }
  }
}
