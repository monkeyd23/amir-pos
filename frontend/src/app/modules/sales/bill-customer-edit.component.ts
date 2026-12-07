import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import {
  PHONE_DIGITS,
  phoneFieldError,
  sanitizePhoneInput,
} from '../../shared/validation/phone';

interface ApiResponse<T> {
  success: boolean;
  data: T;
  message?: string;
}

interface FoundCustomer {
  id: number;
  firstName: string;
  lastName?: string | null;
  phone: string;
  loyaltyPoints?: number | null;
}

interface BillCustomer {
  firstName: string;
  lastName?: string | null;
  phone: string;
  email?: string | null;
  address?: string | null;
}

/**
 * bug5 (limited bill editing).
 *
 * A closed bill's money is immutable: no lines, quantities, prices, totals or
 * payments are editable anywhere, because those feed GST, commission and the
 * day's reconciliation. The one thing that genuinely does get typed wrong at
 * the counter is who the bill belongs to, and fixing that used to mean voiding
 * and rebilling. This page corrects just that.
 *
 * A full page rather than a dialog: the layout's fixed sidebar and backdrop
 * filter make overlay modals unreachable here (see memory/feedback_no_modals).
 */
@Component({
  selector: 'app-bill-customer-edit',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, PageHeaderComponent],
  template: `
    <app-page-header
      title="Edit Bill Customer"
      [subtitle]="sale ? 'Bill ' + sale.saleNumber : 'Correct the customer name or contact'">
      <div class="flex items-center gap-2">
        <a [routerLink]="['/sales', saleId]"
          class="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold font-body bg-surface-container-highest/60 text-on-surface-variant rounded-lg hover:bg-surface-container-highest transition-colors cursor-pointer">
          <span class="material-symbols-outlined text-lg">arrow_back</span> Back to bill
        </a>
        <button (click)="save()" [disabled]="saving || !!firstError"
          class="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold font-body bg-gradient-cta text-white rounded-lg hover:shadow-glow-sm transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
          @if (saving) {
            <div class="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin"></div>
          } @else {
            <span class="material-symbols-outlined text-lg">save</span>
          }
          Save
        </button>
      </div>
    </app-page-header>

    @if (loading) {
      <div class="flex items-center justify-center py-16">
        <div class="w-6 h-6 border-2 border-primary/30 border-t-primary rounded-full animate-spin"></div>
      </div>
    } @else if (sale) {
      <div class="max-w-2xl space-y-4">
        <div class="flex items-start gap-3 rounded-xl border border-outline-variant/15 bg-surface-container-high/40 px-4 py-3">
          <span class="material-symbols-outlined text-base text-on-surface-variant/70 mt-0.5">info</span>
          <p class="text-xs text-on-surface-variant leading-relaxed">
            Only the customer's name and contact can be changed on a completed bill. Items, prices,
            discounts and payments are locked: they feed GST, commission and the day's cash
            reconciliation. Every edit here is recorded in the audit trail.
          </p>
        </div>

        @if (!sale.customer) {
          <!-- KAN-27: link a customer who is already on file, by name or phone. -->
          <div class="bg-surface-container/60 border border-outline-variant/10 rounded-2xl p-6 space-y-3" data-testid="link-existing">
            <div>
              <h3 class="text-sm font-semibold text-on-surface">Find an existing customer</h3>
              <p class="mt-0.5 text-xs text-on-surface-variant">
                This was billed as a walk-in. If the customer is already on file, link them here: their
                record and loyalty points stay exactly as they are.
              </p>
            </div>
            <input type="search" [(ngModel)]="searchTerm" (ngModelChange)="onSearch($event)"
              placeholder="Search by name or phone" aria-label="Search customers by name or phone"
              data-testid="customer-search"
              class="w-full px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            @if (searching) {
              <p class="text-xs text-on-surface-variant">Searching…</p>
            } @else if (searchTerm.trim().length >= 2 && results.length === 0) {
              <p class="text-xs text-on-surface-variant">No customer found. Add them as a new customer below.</p>
            }
            @if (results.length) {
              <ul class="divide-y divide-outline-variant/10 rounded-lg border border-outline-variant/10">
                @for (c of results; track c.id) {
                  <li class="flex items-center justify-between gap-3 px-3 py-2.5">
                    <div class="min-w-0">
                      <p class="truncate text-sm font-medium text-on-surface">{{ c.firstName }} {{ c.lastName || '' }}</p>
                      <p class="text-xs text-on-surface-variant">
                        <span class="font-mono">{{ c.phone }}</span>
                        @if (c.loyaltyPoints != null) { · {{ c.loyaltyPoints }} points }
                      </p>
                    </div>
                    <button type="button" (click)="link(c)" [disabled]="linkingId !== null" data-testid="link-customer"
                      class="shrink-0 inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary hover:bg-primary/90 disabled:opacity-50">
                      <span class="material-symbols-outlined text-sm">link</span>
                      {{ linkingId === c.id ? 'Linking…' : 'Link to this bill' }}
                    </button>
                  </li>
                }
              </ul>
            }
          </div>

          <div class="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/5 px-4 py-3">
            <span class="material-symbols-outlined text-base text-amber-400 mt-0.5">person_add</span>
            <p class="text-xs text-amber-200/90 leading-relaxed">
              Not on file yet? Fill in the details below and Save to create the customer and attach
              them to this bill, useful when someone asks to be added to loyalty after paying.
            </p>
          </div>
        }

        <div class="bg-surface-container/60 border border-outline-variant/10 rounded-2xl p-6 space-y-5">
          <div class="grid grid-cols-2 gap-4">
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">First Name *</span>
              <input type="text" [(ngModel)]="form.firstName" placeholder="Rahul"
                class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            </label>
            <label class="flex flex-col gap-1.5">
              <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Last Name</span>
              <input type="text" [(ngModel)]="form.lastName" placeholder="Sharma"
                class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            </label>
          </div>
          <label class="flex flex-col gap-1.5">
            <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Phone *</span>
            <input type="tel" inputmode="numeric" [maxlength]="phoneMaxLength"
              [(ngModel)]="form.phone" (input)="onPhoneInput($event)" placeholder="9876543210"
              class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            @if (phoneError) {
              <span class="text-[10px] font-body text-red-400">{{ phoneError }}</span>
            }
            <span class="text-[10px] font-body text-on-surface-variant/60">
              If this number already belongs to a different customer, the edit is refused: that
              would merge two people's purchase history rather than fix a typo.
              @if (!sale.customer) { To attach that customer, find them above and link them. }
            </span>
          </label>
          <label class="flex flex-col gap-1.5">
            <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Email</span>
            <input type="email" [(ngModel)]="form.email" placeholder="rahul&#64;example.com"
              class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none" />
            @if (emailError) {
              <span class="text-[10px] font-body text-red-400">{{ emailError }}</span>
            }
          </label>
          <label class="flex flex-col gap-1.5">
            <span class="text-[10px] font-body text-on-surface-variant uppercase tracking-wider">Address</span>
            <textarea [(ngModel)]="form.address" rows="2" placeholder="Full address"
              class="px-3 py-2.5 text-sm font-body bg-surface-container-lowest text-on-surface border border-outline-variant/15 rounded-lg focus:border-primary focus:outline-none resize-none"></textarea>
          </label>
        </div>
      </div>
    } @else {
      <div class="py-16 text-center text-sm text-on-surface-variant">Bill not found.</div>
    }
  `,
})
export class BillCustomerEditComponent implements OnInit {
  saleId!: number;
  sale: { saleNumber: string; customer?: BillCustomer | null } | null = null;
  loading = true;
  saving = false;
  form = { firstName: '', lastName: '', phone: '', email: '', address: '' };
  /** The number this bill's customer was loaded with, null on a walk-in. */
  originalPhone: string | null = null;
  readonly phoneMaxLength = PHONE_DIGITS;

  // KAN-27: find and link a customer already on file (walk-in bills only).
  searchTerm = '';
  searching = false;
  results: FoundCustomer[] = [];
  linkingId: number | null = null;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  onSearch(term: string): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    const q = (term || '').trim();
    if (q.length < 2) {
      this.results = [];
      this.searching = false;
      return;
    }
    this.searching = true;
    this.searchTimer = setTimeout(() => {
      this.api
        .get<ApiResponse<FoundCustomer[]>>('/customers', { search: q, limit: 8 })
        .subscribe({
          next: (res) => {
            // Ignore an answer to a search the cashier has already typed past.
            if (this.searchTerm.trim() !== q) return;
            this.results = res.data || [];
            this.searching = false;
          },
          error: () => (this.searching = false),
        });
    }, 250);
  }

  link(c: FoundCustomer): void {
    if (this.linkingId !== null) return;
    this.linkingId = c.id;
    this.api
      .put<ApiResponse<any>>(`/sales/${this.saleId}/customer/link`, { customerId: c.id })
      .subscribe({
        next: (res) => {
          this.notification.success(res.message || 'Customer linked to bill');
          this.linkingId = null;
          this.router.navigate(['/sales', this.saleId]);
        },
        error: () => (this.linkingId = null),
      });
  }

  /** Digits only, and it stops at 10 so an 11th cannot be typed. */
  onPhoneInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    // A legacy number is only rewritten once the cashier actually types in the
    // field; loading one into the form leaves it alone.
    const cleaned = sanitizePhoneInput(input.value);
    if (cleaned !== input.value) input.value = cleaned;
    this.form.phone = cleaned;
  }


  /**
   * The shared phone rule, the same one the customers form and the POS
   * quick-add dialog use. `originalPhone` exempts a legacy number that has not
   * been touched, exactly as the server does.
   */
  get phoneError(): string | null {
    return phoneFieldError(this.form.phone, this.originalPhone);
  }

  get emailError(): string | null {
    const email = this.form.email.trim();
    if (!email) return null;
    return /^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(email) ? null : 'Enter a valid email address';
  }

  /** Blocks Save, and is what the toast says if Save is somehow reached. */
  get firstError(): string | null {
    if (!this.form.firstName.trim()) return 'First name is required';
    if (!this.form.phone.trim()) return 'Phone is required';
    return this.phoneError ?? this.emailError;
  }

  constructor(
    private api: ApiService,
    private route: ActivatedRoute,
    private router: Router,
    private notification: NotificationService
  ) {}

  ngOnInit(): void {
    this.saleId = Number(this.route.snapshot.paramMap.get('id'));
    this.api.get<ApiResponse<any>>(`/sales/${this.saleId}`).subscribe({
      next: (res) => {
        this.sale = res.data;
        const c = res.data?.customer;
        if (c) {
          this.form = {
            firstName: c.firstName || '',
            lastName: c.lastName || '',
            phone: c.phone || '',
            email: c.email || '',
            address: c.address || '',
          };
          this.originalPhone = c.phone || null;
        }
        this.loading = false;
      },
      // The HTTP error interceptor already toasts the server's own message,
      // so notifying again here would stack a second, rawer toast on top.
      error: () => {
        this.loading = false;
      },
    });
  }

  save(): void {
    if (this.firstError) {
      this.notification.error(this.firstError);
      return;
    }
    this.saving = true;
    // Contact fields only. The bill's money is not on this form and not in
    // this payload, and the endpoint would ignore it if it were.
    this.api
      .put<ApiResponse<any>>(`/sales/${this.saleId}/customer`, {
        firstName: this.form.firstName.trim(),
        lastName: this.form.lastName.trim() || null,
        phone: this.form.phone.trim(),
        email: this.form.email.trim() || null,
        address: this.form.address.trim() || null,
      })
      .subscribe({
        next: (res) => {
          this.notification.success(res.message || 'Customer updated');
          this.saving = false;
          this.router.navigate(['/sales', this.saleId]);
        },
        error: () => {
          this.saving = false;
        },
      });
  }
}
