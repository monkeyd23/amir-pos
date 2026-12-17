import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { AuthService } from '../../core/services/auth.service';
import { BranchService } from '../../core/services/branch.service';
import { LabelPrintService } from '../../shared/label-print.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { VendorPickerComponent } from '../vendors/vendor-picker.component';
import { operatingBranch, stockForBranch } from './branch-stock';
import { colourThenSize, compareSizes } from '@clothing-erp/shared';

interface Variant {
  id: number;
  sku: string;
  size: string;
  color: string;
  barcode: string;
  priceOverride: number | null;
  isActive: boolean;
  inventory: { quantity: number; branchId: number }[];
}

interface Product {
  id: number;
  name: string;
  basePrice: number;
  mrp: number | string | null;
  costPrice: number;
  landingPrice: number | null;
  taxRate: number;
  description: string | null;
  brand: { id: number; name: string };
  category: { id: number; name: string };
  variants: Variant[];
}

interface RestockRow {
  variantId: number;
  sku: string;
  barcode: string;
  size: string;
  color: string;
  currentStock: number;
  addQty: number;
  unitCost: number | null;
}

@Component({
  selector: 'app-restock',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterModule,
    PageHeaderComponent,
    VendorPickerComponent,
  ],
  templateUrl: './restock.component.html',
})
export class RestockComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();

  productId!: number;
  product: Product | null = null;
  loading = true;
  saving = false;

  vendorId: number | null = null;
  lotCode = '';
  notes = '';
  paymentMode: 'cash' | 'credit' = 'cash';
  dueDate = '';

  // Post-restock print flow
  restockDone = false;
  restockedItems: RestockRow[] = [];
  printCopies: Map<number, number> = new Map();
  printing = false;

  rows: RestockRow[] = [];
  /** KAN-37: colour first by default, so labels print every size of one colour together. */
  sortBy: 'size' | 'color' = 'color';
  /** The variants in the order they were created, which is the order their colours were entered. */
  private createdOrder: RestockRow[] = [];
  /** Free-form "set all rows to" quantity — quick-fills the whole lot. */
  bulkQty: number | null = null;

  constructor(
    private api: ApiService,
    private notification: NotificationService,
    private route: ActivatedRoute,
    private router: Router,
    private branch: BranchService,
    private labelPrint: LabelPrintService,
    private auth: AuthService
  ) {}

  ngOnInit(): void {
    this.productId = Number(this.route.snapshot.paramMap.get('id'));
    this.loadProduct();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private loadProduct(): void {
    this.api
      .get<any>(`/products/${this.productId}`)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.product = res.data;
          this.buildRows();
          this.loading = false;
        },
        error: () => {
          this.loading = false;
          this.notification.error('Failed to load product');
        },
      });
  }

  private buildRows(): void {
    if (!this.product) return;
    const defaultUnitCost = this.product.costPrice
      ? Number(this.product.costPrice)
      : null;
    // The product endpoint returns inventory rows for ALL branches; the restock
    // targets the branch we're currently operating in (same one sent as
    // X-Branch-Id). Pick THAT branch's stock — taking inventory[0] blindly landed
    // on whichever branch Prisma returned first (often a qty-0 sibling branch), so
    // current stock read 0 even when this branch held units.
    const bid = this.currentBranchId();
    this.rows = this.product.variants
      .filter((v) => v.isActive)
      .map((v) => ({
        variantId: v.id,
        sku: v.sku,
        barcode: v.barcode ?? '',
        size: v.size,
        color: v.color,
        currentStock: stockForBranch(v.inventory, bid),
        addQty: 0,
        unitCost: defaultUnitCost,
      }));
    this.createdOrder = [...this.rows];
    this.applySorting();
  }

  /** The branch this restock lands on — the same one the server will use. */
  private currentBranchId(): number | null {
    return operatingBranch(this.branch, this.auth).id;
  }

  applySorting(): void {
    const byColour = colourThenSize(this.createdOrder);
    if (this.sortBy === 'color') {
      this.rows = byColour;
      return;
    }
    // By size: every colour of the smallest size first, colours in entered order.
    const colourRank = new Map(byColour.map((r, i) => [r, i]));
    this.rows = [...this.createdOrder].sort(
      (a, b) => compareSizes(a.size, b.size) || colourRank.get(a)! - colourRank.get(b)!
    );
  }

  onSortChange(by: 'size' | 'color'): void {
    this.sortBy = by;
    this.applySorting();
  }

  get totalUnits(): number {
    return this.rows.reduce((sum, r) => sum + (r.addQty || 0), 0);
  }

  get totalSpend(): number {
    return this.rows.reduce(
      (sum, r) => sum + (r.addQty || 0) * (Number(r.unitCost) || 0),
      0
    );
  }

  get variantsWithQty(): number {
    return this.rows.filter((r) => r.addQty > 0).length;
  }

  get isValid(): boolean {
    return (
      this.vendorId !== null &&
      this.lotCode.trim().length > 0 &&
      this.totalUnits > 0
    );
  }

  setAllQty(qty: number): void {
    const q = Math.max(0, Math.floor(Number(qty) || 0));
    this.bulkQty = q > 0 ? q : null;
    for (const row of this.rows) {
      row.addQty = q;
    }
  }

  onSubmit(): void {
    if (!this.isValid || this.saving) return;
    this.saving = true;

    const items = this.rows
      .filter((r) => r.addQty > 0)
      .map((r) => ({
        variantId: r.variantId,
        quantity: r.addQty,
        unitCost: r.unitCost ?? undefined,
      }));

    this.api
      .post<any>('/inventory/restock', {
        productId: this.productId,
        vendorId: this.vendorId,
        lotCode: this.lotCode.trim(),
        notes: this.notes.trim() || undefined,
        paymentMode: this.paymentMode,
        dueDate:
          this.paymentMode === 'credit' && this.dueDate ? this.dueDate : undefined,
        items,
      })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.saving = false;
          this.notification.success(
            res.message || `Restocked ${items.length} variant(s)`
          );
          this.restockedItems = this.rows.filter((r) => r.addQty > 0);
          for (const r of this.restockedItems) {
            this.printCopies.set(r.variantId, r.addQty);
          }
          this.restockDone = true;
        },
        error: (err) => {
          this.saving = false;
          this.notification.error(
            err.error?.error || err.error?.message || 'Restock failed'
          );
        },
      });
  }

  onPrintCopiesChange(variantId: number, value: number): void {
    this.printCopies.set(variantId, Math.max(0, Math.floor(value || 0)));
  }

  get totalPrintLabels(): number {
    let sum = 0;
    this.printCopies.forEach((c) => (sum += c));
    return sum;
  }

  printLabels(): void {
    if (!this.product || this.restockedItems.length === 0 || this.printing) return;

    const items = this.restockedItems
      .filter((r) => (this.printCopies.get(r.variantId) || 0) > 0)
      .map((r) => ({
        // The label's `sku` field is encoded as the SCANNABLE barcode — pass the
        // numeric barcode, not the alphanumeric SKU (which won't scan / match at
        // POS). Fall back to SKU only when a variant has no barcode.
        sku: r.barcode || r.sku,
        productName: this.product!.name,
        variantLabel: [r.size, r.color].filter(Boolean).join(' / '),
        price: Number(this.product!.basePrice),
        mrp: this.product!.mrp != null ? Number(this.product!.mrp) : undefined,
        lotCode: this.lotCode.trim() || undefined,
        copies: this.printCopies.get(r.variantId) || 1,
      }));

    if (items.length === 0) {
      this.notification.warning('No labels to print — all quantities are 0');
      return;
    }
    this.printing = true;

    this.labelPrint.print(items)
      .then((data) => {
        this.printing = false;
        this.notification.success(
          `Printed ${data.labelsPrinted ?? items.length} label(s)`
        );
      })
      .catch((err: any) => {
        this.printing = false;
        this.notification.error(err?.message || 'Failed to print labels');
      });
  }

  skipPrint(): void {
    this.router.navigate(['/inventory/products', this.productId]);
  }

  onCancel(): void {
    this.router.navigate(['/inventory/products', this.productId]);
  }

  formatCurrency(value: number | string): string {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(Number(value));
  }
}
