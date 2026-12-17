import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import {
  Subject,
  forkJoin,
  takeUntil,
  debounceTime,
  distinctUntilChanged,
  switchMap,
  map,
  of,
} from 'rxjs';
import { STANDARD_DISCOUNT_PCT, colourThenSize, floorPrice, sizeOrderFrom, suggestedMrp } from '@clothing-erp/shared';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { BranchService } from '../../core/services/branch.service';
import { NotificationService } from '../../core/services/notification.service';
import { LabelPrintService } from '../../shared/label-print.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { BulkVariantGeneratorComponent } from './bulk-variant-generator.component';
import { VendorPickerComponent } from '../vendors/vendor-picker.component';
import { AutoCapsDirective } from '../../shared/directives/auto-caps.directive';
import { operatingBranch, stockForBranch } from './branch-stock';

interface Brand {
  id: number;
  name: string;
}

interface Category {
  id: number;
  name: string;
}

interface Color {
  id: number;
  name: string;
  hex?: string | null;
}

interface Size {
  id: number;
  name: string;
  sortOrder?: number;
  isActive?: boolean;
}

interface ApiResponse<T> {
  success: boolean;
  data: T;
}

/**
 * Full-page product create/edit form.
 *
 * This used to be a modal dialog but was converted to a page because the
 * form got too tall for a popup (name, brand, category, pricing, a bulk
 * variant generator, manual variant rows, description…). The popup felt
 * cluttered and the variant generator never had breathing room.
 *
 * The component handles both "Add" (no `:id`) and "Edit" (`:id` present)
 * from a single route. On create mode it also wires up inline brand/
 * category creation so the cashier doesn't have to leave the form to set
 * up a new taxonomy entry.
 */
@Component({
  selector: 'app-product-form',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterModule,
    PageHeaderComponent,
    BulkVariantGeneratorComponent,
    VendorPickerComponent,
    AutoCapsDirective,
  ],
  templateUrl: './product-form.component.html',
})
export class ProductFormComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();

  productId: number | null = null;
  isEdit = false;
  loading = true;
  saving = false;

  brands: Brand[] = [];
  categories: Category[] = [];
  colors: Color[] = [];
  sizes: Size[] = [];

  // Core form fields
  name = '';
  brandId: number | null = null;
  categoryId: number | null = null;
  mrp: number | null = null;
  basePrice: number | null = null;
  costPrice: number | null = null;
  landingPrice: number | null = null;
  /** KAN-22: this month's add-on from Finance > Floor Price (Owner / Manager only). */
  floorAddOn: number | null = null;
  readonly standardDiscountPct = STANDARD_DISCOUNT_PCT;
  /** §15.6 — reorder below this many pieces per variant; null = not tracked. */
  reorderLevel: number | null = null;
  /** §13.1 — profit margin % over cost; two-way with Sale Price. */
  marginPercent: number | null = null;

  /** §13.3 — Sale Price = MRP − 10%, rounded to whole rupees (odd values OK). */
  onMrpChange(): void {
    if (this.mrp != null && this.mrp > 0) {
      this.basePrice = Math.round(this.mrp * 0.9);
      this.recomputeMargin();
    }
    // GST % is price-driven (dynamic apparel slab) — keep it in sync as MRP changes.
    this.applyGstRateFromPrice();
  }

  // ─── GST auto-fill (mirrors backend utils/tax.ts) ────────────────
  // HSN is category-driven; the CGST/SGST split is price-driven (the Sept-2025
  // apparel slab). Both auto-populate so the cashier never types them by hand —
  // checkout still recomputes the rate per line, so these are indicative.

  /** Category-wise HSN — Dress → 6211, everything else → 6204. */
  private hsnForCategoryName(name: string | null | undefined): string {
    return (name || '').trim().toUpperCase() === 'DRESS' ? '6211' : '6204';
  }

  /** Dynamic apparel GST: ≤ ₹2,500 → 5%, above → 18%. */
  private gstRateForPrice(mrp: number | null): number {
    return (Number(mrp) || 0) > 2500 ? 18 : 5;
  }

  private selectedCategoryName(): string {
    return this.categories.find((c) => c.id === this.categoryId)?.name || '';
  }

  /** Split the price-driven GST rate evenly into CGST + SGST. */
  private applyGstRateFromPrice(): void {
    const half = this.gstRateForPrice(this.mrp) / 2;
    this.cgstRate = half;
    this.sgstRate = half;
  }

  /** Picking a category auto-fills its HSN code and refreshes the GST split. */
  onCategoryChange(): void {
    this.hsnCode = this.hsnForCategoryName(this.selectedCategoryName());
    this.applyGstRateFromPrice();
  }

  /** §13.1 — entering a margin % sets the Sale Price from cost. */
  onMarginChange(): void {
    if (this.costPrice != null && this.costPrice > 0 && this.marginPercent != null) {
      this.basePrice = Math.round(this.costPrice * (1 + this.marginPercent / 100));
    }
    this.syncTemplateIntoRows();
  }

  /**
   * §13.1 — keep the displayed margin % in sync when price/cost change directly.
   * Every product-level price input funnels through here (MRP via onMrpChange,
   * Sale and Cost directly), so it is also where the template gets pushed into
   * the variant rows.
   */
  recomputeMargin(): void {
    if (this.costPrice != null && this.costPrice > 0 && this.basePrice != null) {
      this.marginPercent = Math.round(((this.basePrice - this.costPrice) / this.costPrice) * 100);
    }
    this.syncTemplateIntoRows();
  }
  description = '';
  vendorId: number | null = null;
  lotCode = '';
  // GST per Indian retail rules: HSN + CGST + SGST. Auto-filled from category +
  // price (apparel dynamic slab); default 2.5+2.5 = 5% until a category is picked.
  hsnCode = '';
  cgstRate: number | null = 2.5;
  sgstRate: number | null = 2.5;
  priceIncludesTax = true;
  // Return policy flags (e.g. clearance/sale/defective goods).
  nonReturnable = false;
  exchangeOnly = false;

  // Vendor payment terms — used when the user adds stock from the edit
  // page (or from initial creation with a vendor + lot).
  paymentMode: 'cash' | 'credit' = 'cash';
  dueDate = '';

  // Post-creation print flow
  createdProduct: any = null;
  printCopies: Map<number, number> = new Map();
  printing = false;

  // Manual variant rows (create mode only)
  variants: {
    size: string;
    color: string;
    mrp: number | null;
    priceOverride: number | null;
    costOverride: number | null;
  }[] = [];

  /**
   * §13.3 — the product's EXISTING variants, loaded in edit mode so their
   * prices can be revised in bulk.
   *
   * Since a variant now owns its price outright, editing the product-level
   * price no longer re-prices anything — which is the point, but it also means
   * this grid is the only way to reprice a whole article. `orig` keeps the
   * loaded values so save only PUTs the rows that actually changed.
   */
  existingVariants: Array<{
    id: number;
    sku: string;
    barcode: string;
    size: string;
    color: string;
    /** On-hand pieces at `stockBranchId` — editable, see `dirtyStockVariants`. */
    stock: number | null;
    clearanceFlag: boolean;
    clearancePrice: number | null;
    mrpOverride: number | null;
    priceOverride: number | null;
    costOverride: number | null;
    orig: {
      mrpOverride: number | null;
      priceOverride: number | null;
      costOverride: number | null;
      stock: number;
    };
  }> = [];

  // ─── Stock editing (edit mode) ──────────────────────────────────
  /**
   * Stock is NOT a column on the variant: it lives in `Inventory`, one row per
   * variant PER BRANCH, and every move is supposed to leave an
   * `InventoryMovement` behind. So the grid never writes a quantity — it works
   * out the delta against the loaded figure and posts it to
   * `POST /inventory/adjust`, the same audited endpoint the stock-levels page
   * uses, which stamps the movement with the user and the reason.
   *
   * Only owners and managers see the inputs, mirroring that endpoint's
   * `authorize('owner', 'manager')` (same pattern as `canEditPrices` on the
   * product detail page). A cashier still sees the read-only figure.
   */
  canAdjustStock = false;
  /**
   * The branch whose stock this grid shows and edits — the one the user is
   * operating in, i.e. exactly what the auth interceptor sends as X-Branch-Id.
   * The product endpoint returns inventory rows for EVERY branch, so summing
   * them (as this grid used to) both overstated the figure and made a delta
   * meaningless. Null only when no branch is known at all.
   */
  stockBranchId: number | null = null;
  stockBranchName = '';
  /** Required by the endpoint, and what the movement row records as its note. */
  stockReason = 'Stock count correction';
  readonly stockReasonPresets = [
    'Stock count correction',
    'Found stock (physical recount)',
    'Damaged / write-off',
    'Shrinkage (missing at count)',
  ];

  // "Apply to all" bar above the existing-variant grid.
  bulkMrp: number | null = null;
  bulkSale: number | null = null;
  bulkCost: number | null = null;

  // Variants emitted by the bulk generator (preview, not yet persisted)
  bulkGeneratedVariants: Array<{
    size: string;
    color: string;
    mrpOverride?: number;
    priceOverride?: number;
    sku?: string;
    initialStock?: number;
  }> = [];

  // Existing-product suggestions (create mode only) — surface dupes early
  // so the cashier doesn't accidentally make a second "Black Kurti" record.
  private nameSearch$ = new Subject<string>();
  nameSuggestions: { id: number; name: string; brand?: { name: string } }[] = [];
  showNameSuggestions = false;

  // Inline add-brand
  addingBrand = false;
  newBrandName = '';
  savingBrand = false;

  // Inline add-category
  addingCategory = false;
  newCategoryName = '';
  savingCategory = false;

  // Inline add-color (for manual variant row pickers *and* the bulk generator)
  addingColor = false;
  newColorName = '';
  newColorHex = '';
  savingColor = false;
  /** Tracks which manual-variant row triggered the "add color" panel so
   *  we can auto-assign the newly created color to that row. `null` means
   *  it was triggered from the bulk generator. */
  colorTargetRowIndex: number | null = null;

  // Inline add-size (for manual variant row pickers). Mirrors the color
  // inline-add flow: a shared panel whose originating row is tracked so the
  // newly created size auto-selects on that row.
  addingSize = false;
  newSizeName = '';
  savingSize = false;
  sizeTargetRowIndex: number | null = null;

  constructor(
    private api: ApiService,
    private notification: NotificationService,
    private route: ActivatedRoute,
    private router: Router,
    private labelPrint: LabelPrintService,
    private auth: AuthService,
    private branch: BranchService
  ) {}

  ngOnInit(): void {
    this.canAdjustStock = this.auth.hasRole(['owner', 'manager']);
    this.loadFloorAddOn();
    this.resolveStockBranch();
    const idParam = this.route.snapshot.paramMap.get('id');
    this.productId = idParam ? Number(idParam) : null;
    this.isEdit = this.productId !== null;

    // Always load taxonomy (brands + categories + colors). On edit we
    // also need the existing product to pre-fill the form.
    const requests: Record<string, any> = {
      brands: this.api.get<ApiResponse<Brand[]>>('/brands'),
      categories: this.api.get<ApiResponse<Category[]>>('/categories'),
      colors: this.api.get<ApiResponse<Color[]>>('/colors'),
      sizes: this.api.get<ApiResponse<Size[]>>('/sizes'),
    };
    if (this.isEdit) {
      requests['product'] = this.api.get<ApiResponse<any>>(
        `/products/${this.productId}`
      );
    }

    forkJoin(requests)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: any) => {
          this.brands = res.brands.data ?? [];
          this.categories = res.categories.data ?? [];
          this.colors = res.colors.data ?? [];
          this.sizes = res.sizes.data ?? [];
          if (this.isEdit && res.product?.data) {
            this.prefillFromProduct(res.product.data);
          }
          this.loading = false;
        },
        error: () => {
          this.loading = false;
          this.notification.error('Failed to load form data');
        },
      });

    // Wire the name typeahead. Only meaningful in create mode — in edit
    // mode the user is confirming an existing product, not searching.
    if (!this.isEdit) {
      this.nameSearch$
        .pipe(
          debounceTime(250),
          distinctUntilChanged(),
          switchMap((q) => {
            const trimmed = q.trim();
            if (trimmed.length < 2) return of({ data: [] as any[] });
            return this.api.get<any>('/products', { search: trimmed, limit: '5' });
          }),
          takeUntil(this.destroy$)
        )
        .subscribe({
          next: (res: any) => {
            this.nameSuggestions = res?.data ?? [];
            this.showNameSuggestions = this.nameSuggestions.length > 0;
          },
        });
    }
  }

  onNameInput(): void {
    if (this.isEdit) return;
    this.nameSearch$.next(this.name);
  }

  pickExistingProduct(p: { id: number }): void {
    this.showNameSuggestions = false;
    // Take them to the existing product's edit page rather than creating
    // a duplicate. The cashier can still cancel out and force-create if
    // it really is a different product.
    this.router.navigate(['/inventory/products', p.id, 'edit']);
  }

  hideNameSuggestions(): void {
    // setTimeout so click handlers on suggestions still fire before the
    // dropdown blurs away.
    setTimeout(() => (this.showNameSuggestions = false), 150);
  }

  /** KAN-22: the add-on behind every floor price, live from the Floor Price
   *  page's figures. Owner and Manager only, like that page. */
  private loadFloorAddOn(): void {
    if (!this.auth.hasRole(['owner', 'manager'])) return;
    this.api
      .get<ApiResponse<{ addOnPerArticle: number }>>('/finance/floor-price/add-on')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => (this.floorAddOn = res.data?.addOnPerArticle ?? null),
        error: () => (this.floorAddOn = null),
      });
  }

  /** Landing + add-on, rounded up to ₹5: the same floor the Floor Price page shows. */
  get floorSalePrice(): number | null {
    if (this.floorAddOn == null) return null;
    return floorPrice(this.landingPrice, this.floorAddOn);
  }

  /** The MRP whose usual 10% discount still reaches the floor. */
  get suggestedMrp(): number | null {
    return suggestedMrp(this.floorSalePrice);
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private prefillFromProduct(p: any): void {
    this.name = p.name || '';
    this.brandId = p.brand?.id || p.brandId || null;
    this.categoryId = p.category?.id || p.categoryId || null;
    this.mrp = (p as any).mrp ?? null;
    this.basePrice = p.basePrice ?? null;
    this.costPrice = p.costPrice ?? null;
    this.landingPrice = p.landingPrice ?? null;
    this.reorderLevel = p.reorderLevel ?? null;
    this.description = p.description || '';
    this.hsnCode = p.hsnCode || '';
    this.cgstRate = p.cgstRate !== undefined && p.cgstRate !== null ? Number(p.cgstRate) : 9;
    this.sgstRate = p.sgstRate !== undefined && p.sgstRate !== null ? Number(p.sgstRate) : 9;
    this.priceIncludesTax = p.priceIncludesTax !== false;
    this.nonReturnable = p.nonReturnable === true;
    this.exchangeOnly = p.exchangeOnly === true;

    // §13.3 — load existing variants for bulk price revision.
    const num = (v: any) => (v == null || v === '' ? null : Number(v));
    this.existingVariants = (p.variants || [])
      .filter((v: any) => v.isActive !== false)
      .map((v: any) => {
        const mrpOverride = num(v.mrpOverride);
        const priceOverride = num(v.priceOverride);
        const costOverride = num(v.costOverride);
        const stock = stockForBranch(v.inventory, this.stockBranchId);
        return {
          id: v.id,
          sku: v.sku,
          barcode: v.barcode,
          size: v.size,
          color: v.color,
          stock,
          clearanceFlag: v.clearanceFlag === true,
          clearancePrice: num(v.clearancePrice),
          mrpOverride,
          priceOverride,
          costOverride,
          orig: { mrpOverride, priceOverride, costOverride, stock },
        };
      });
  }

  // ─── Stock (edit mode) ──────────────────────────────────────────
  private resolveStockBranch(): void {
    const b = operatingBranch(this.branch, this.auth);
    this.stockBranchId = b.id;
    this.stockBranchName = b.name;
  }

  /**
   * Inputs appear only for a role allowed to move stock, and only on a known
   * branch — with no branch the figure is an all-branch total (see
   * `stockForBranch`) and a delta would have nowhere to land.
   */
  get canEditStock(): boolean {
    return this.isEdit && this.canAdjustStock && this.stockBranchId !== null;
  }

  /** Whole pieces only, never below zero — the endpoint refuses both. */
  onExistingStockChange(
    row: { stock: number | null },
    value: number | null
  ): void {
    if (value == null || (value as unknown as string) === '') {
      row.stock = null;
      return;
    }
    row.stock = Math.max(0, Math.floor(Number(value)));
  }

  /** Rows whose on-hand count the user actually changed — one adjustment each. */
  private dirtyStockVariants() {
    if (!this.canEditStock) return [];
    return this.existingVariants.filter(
      (v) => v.stock != null && Number(v.stock) !== v.orig.stock
    );
  }

  get stockChangeCount(): number {
    return this.dirtyStockVariants().length;
  }

  /** Header badge: prices and counts are both "unsaved" until Update Product. */
  get unsavedVariantChangeCount(): number {
    return this.existingVariantChangeCount + this.stockChangeCount;
  }

  // ─── Existing-variant bulk price editing (edit mode) ────────────
  /** Rows whose price the user actually changed — only these get PUT. */
  private dirtyExistingVariants() {
    return this.existingVariants.filter(
      (v) =>
        v.mrpOverride !== v.orig.mrpOverride ||
        v.priceOverride !== v.orig.priceOverride ||
        v.costOverride !== v.orig.costOverride
    );
  }

  get existingVariantChangeCount(): number {
    return this.dirtyExistingVariants().length;
  }

  /** §13.3 — Sale follows MRP − 10% on a per-row edit, same as everywhere else. */
  onExistingMrpChange(
    row: { mrpOverride: number | null; priceOverride: number | null },
    value: number
  ): void {
    const mrp = value != null && Number(value) > 0 ? Number(value) : null;
    row.mrpOverride = mrp;
    if (mrp != null) row.priceOverride = Math.round(mrp * 0.9);
  }

  onBulkMrpChange(): void {
    if (this.bulkMrp != null && Number(this.bulkMrp) > 0) {
      this.bulkSale = Math.round(Number(this.bulkMrp) * 0.9);
    }
  }

  /**
   * Push the "apply to all" values across every existing row. Nothing is saved
   * here — the grid updates so the whole revision is visible before submitting.
   */
  applyToAllVariants(): void {
    const n = (v: number | null) => (v != null && Number(v) > 0 ? Number(v) : null);
    const mrp = n(this.bulkMrp);
    const sale = n(this.bulkSale);
    const cost = n(this.bulkCost);
    if (mrp == null && sale == null && cost == null) {
      this.notification.error('Enter an MRP, Sale or Cost to apply');
      return;
    }
    for (const row of this.existingVariants) {
      if (mrp != null) row.mrpOverride = mrp;
      if (sale != null) row.priceOverride = sale;
      if (cost != null) row.costOverride = cost;
    }
    this.notification.success(
      `Applied to ${this.existingVariants.length} variant(s) — review, then Update Product to save`
    );
  }

  resetExistingVariantEdits(): void {
    for (const row of this.existingVariants) {
      row.mrpOverride = row.orig.mrpOverride;
      row.priceOverride = row.orig.priceOverride;
      row.costOverride = row.orig.costOverride;
      row.stock = row.orig.stock;
    }
    this.bulkMrp = null;
    this.bulkSale = null;
    this.bulkCost = null;
  }

  get isValid(): boolean {
    return (
      !!this.name.trim() &&
      this.brandId !== null &&
      this.categoryId !== null &&
      this.basePrice !== null &&
      this.basePrice > 0 &&
      this.costPrice !== null &&
      this.costPrice > 0
    );
  }

  get selectedBrandName(): string {
    return this.brands.find((b) => b.id === this.brandId)?.name || '';
  }

  // ─── Inline brand creation ──────────────────────────────────────
  showAddBrand(): void {
    this.addingBrand = true;
    this.newBrandName = '';
  }

  cancelAddBrand(): void {
    this.addingBrand = false;
    this.newBrandName = '';
  }

  saveNewBrand(): void {
    if (!this.newBrandName.trim() || this.savingBrand) return;
    this.savingBrand = true;
    this.api
      .post<any>('/brands', { name: this.newBrandName.trim() })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          const brand = res.data;
          this.brands.push({ id: brand.id, name: brand.name });
          this.brandId = brand.id;
          this.addingBrand = false;
          this.newBrandName = '';
          this.savingBrand = false;
          this.notification.success(`Brand "${brand.name}" created`);
        },
        error: () => {
          this.savingBrand = false;
          this.notification.error('Failed to create brand');
        },
      });
  }

  // ─── Inline category creation ───────────────────────────────────
  showAddCategory(): void {
    this.addingCategory = true;
    this.newCategoryName = '';
  }

  cancelAddCategory(): void {
    this.addingCategory = false;
    this.newCategoryName = '';
  }

  saveNewCategory(): void {
    if (!this.newCategoryName.trim() || this.savingCategory) return;
    this.savingCategory = true;
    this.api
      .post<any>('/categories', { name: this.newCategoryName.trim() })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          const cat = res.data;
          this.categories.push({ id: cat.id, name: cat.name });
          this.categoryId = cat.id;
          this.onCategoryChange();
          this.addingCategory = false;
          this.newCategoryName = '';
          this.savingCategory = false;
          this.notification.success(`Category "${cat.name}" created`);
        },
        error: () => {
          this.savingCategory = false;
          this.notification.error('Failed to create category');
        },
      });
  }

  // ─── Inline color creation ──────────────────────────────────────
  //
  // Triggered from either a manual variant row (pass the row index) or
  // the bulk generator (pass `null`). On save we refresh `colors` so both
  // pickers get the new option, and optionally auto-select it for the
  // originating row.
  showAddColor(targetRowIndex: number | null = null): void {
    this.addingColor = true;
    this.newColorName = '';
    this.newColorHex = '';
    this.colorTargetRowIndex = targetRowIndex;
  }

  cancelAddColor(): void {
    this.addingColor = false;
    this.newColorName = '';
    this.newColorHex = '';
    this.colorTargetRowIndex = null;
  }

  saveNewColor(): void {
    const name = this.newColorName.trim();
    if (!name || this.savingColor) return;
    this.savingColor = true;

    const payload: Record<string, string> = { name };
    const hex = this.newColorHex.trim();
    if (hex) {
      // Normalize to #RRGGBB so the swatch renders predictably.
      payload['hex'] = hex.startsWith('#') ? hex : `#${hex}`;
    }

    this.api
      .post<ApiResponse<Color>>('/colors', payload)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          const color = res.data;
          // Splice in alphabetically so the picker stays sorted.
          const idx = this.colors.findIndex(
            (c) => c.name.toLowerCase() > color.name.toLowerCase()
          );
          if (idx === -1) this.colors.push(color);
          else this.colors.splice(idx, 0, color);
          // Immutable re-assignment so the child `bulk-variant-generator`
          // sees the reference change and re-renders its swatch list.
          this.colors = [...this.colors];

          // If the request came from a manual-variant row, pre-select
          // the new color on that row so the cashier doesn't have to
          // re-open the dropdown.
          if (
            this.colorTargetRowIndex !== null &&
            this.variants[this.colorTargetRowIndex]
          ) {
            this.variants[this.colorTargetRowIndex].color = color.name;
          }

          this.notification.success(`Color "${color.name}" created`);
          this.cancelAddColor();
          this.savingColor = false;
        },
        error: (err) => {
          this.savingColor = false;
          this.notification.error(
            err.error?.error || 'Failed to create color'
          );
        },
      });
  }

  // ─── Inline size creation ───────────────────────────────────────
  //
  // Sizes are a reusable master (like colors). Triggered from a manual
  // variant row (pass the row index) so the newly created size auto-selects
  // on that row. On save we splice it into `sizes` by sortOrder/name so the
  // picker stays ordered, and surface the API error (e.g. 409 duplicate).
  showAddSize(targetRowIndex: number | null = null): void {
    this.addingSize = true;
    this.newSizeName = '';
    this.sizeTargetRowIndex = targetRowIndex;
  }

  cancelAddSize(): void {
    this.addingSize = false;
    this.newSizeName = '';
    this.sizeTargetRowIndex = null;
  }

  saveNewSize(): void {
    const name = this.newSizeName.trim();
    if (!name || this.savingSize) return;
    this.savingSize = true;

    this.api
      .post<ApiResponse<Size>>('/sizes', { name })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          const size = res.data;
          // Insert keeping the master ordered: primarily by sortOrder when
          // present, otherwise alphabetically — so the picker stays sorted.
          const idx = this.sizes.findIndex((s) => {
            const so = s.sortOrder ?? Number.MAX_SAFE_INTEGER;
            const nso = size.sortOrder ?? Number.MAX_SAFE_INTEGER;
            if (so !== nso) return so > nso;
            return s.name.toLowerCase() > size.name.toLowerCase();
          });
          if (idx === -1) this.sizes.push(size);
          else this.sizes.splice(idx, 0, size);
          this.sizes = [...this.sizes];

          // If the request came from a manual-variant row, pre-select the
          // new size on that row so the cashier doesn't re-open the dropdown.
          if (
            this.sizeTargetRowIndex !== null &&
            this.variants[this.sizeTargetRowIndex]
          ) {
            this.variants[this.sizeTargetRowIndex].size = size.name;
          }

          this.notification.success(`Size "${size.name}" created`);
          this.cancelAddSize();
          this.savingSize = false;
        },
        error: (err) => {
          this.savingSize = false;
          this.notification.error(
            err.error?.error || 'Failed to create size'
          );
        },
      });
  }

  // ─── Variant rows ───────────────────────────────────────────────
  /**
   * The template values last pushed into the variant rows. A row still holding
   * the previous template value counts as "untouched", so it is safe to
   * re-populate when the product price changes; a row the user typed into by
   * hand keeps its own number.
   */
  private lastTemplate: { mrp: number | null; sale: number | null; cost: number | null } = {
    mrp: null,
    sale: null,
    cost: null,
  };

  private templateNow(): { mrp: number | null; sale: number | null; cost: number | null } {
    const num = (v: number | null) => (v != null && Number(v) > 0 ? Number(v) : null);
    return { mrp: num(this.mrp), sale: num(this.basePrice), cost: num(this.costPrice) };
  }

  /**
   * §13.3 — seed the new row from the product-level price boxes so the fields
   * are POPULATED with real, editable numbers. The product price is a template,
   * never a live pointer: what the row shows is what gets stored on the variant.
   */
  addVariantRow(): void {
    const t = this.templateNow();
    this.variants.push({
      size: '',
      color: '',
      mrp: t.mrp,
      priceOverride: t.sale,
      costOverride: t.cost,
    });
    this.lastTemplate = t;
  }

  /**
   * Push a changed product-level price into the rows that still carry the old
   * template value, so the visible per-variant numbers stay in step while the
   * user is still filling the form. Hand-edited rows are never overwritten.
   */
  private syncTemplateIntoRows(): void {
    const t = this.templateNow();
    for (const row of this.variants) {
      if (row.mrp == null || row.mrp === this.lastTemplate.mrp) row.mrp = t.mrp;
      if (row.priceOverride == null || row.priceOverride === this.lastTemplate.sale) {
        row.priceOverride = t.sale;
      }
      if (row.costOverride == null || row.costOverride === this.lastTemplate.cost) {
        row.costOverride = t.cost;
      }
    }
    this.lastTemplate = t;
  }

  removeVariantRow(index: number): void {
    this.variants.splice(index, 1);
  }

  /** Editing a manual row's MRP auto-fills its Sale Price to MRP − 10% (rounded). */
  onVariantMrpChange(row: { mrp: number | null; priceOverride: number | null }, value: number): void {
    const mrp = value != null && value > 0 ? Number(value) : null;
    row.mrp = mrp;
    if (mrp != null) row.priceOverride = Math.round(mrp * 0.9);
  }

  onColorCreated(color: Color): void {
    // Insert alphabetically so the picker stays sorted
    const idx = this.colors.findIndex(
      (c) => c.name.toLowerCase() > color.name.toLowerCase()
    );
    if (idx === -1) this.colors.push(color);
    else this.colors.splice(idx, 0, color);
    // Immutable re-assignment so child sees the change
    this.colors = [...this.colors];
  }

  onBulkPreviewChange(
    variants: Array<{
      size: string;
      color: string;
      mrpOverride?: number;
      priceOverride?: number;
      sku?: string;
      initialStock?: number;
    }>
  ): void {
    this.bulkGeneratedVariants = variants;
  }

  // ─── Submit / Cancel ────────────────────────────────────────────
  /**
   * Collect manual + bulk variant rows, dedup by (size, color) with
   * manual winning, and stamp the per-variant cost from the form's
   * costPrice unless the row supplied its own override.
   */
  /**
   * §13.3 — resolve a row's OWN price stack. The product-level MRP / Sale /
   * Cost boxes are only a template: anything the row left blank is filled in
   * here and sent as an EXPLICIT per-variant price. Nothing is left for the
   * server to infer, so a later product edit can never re-price this variant.
   */
  private variantPrices(row: {
    mrp?: number | null;
    priceOverride?: number | null;
    costOverride?: number | null;
    landingOverride?: number | null;
  }): Record<string, number> {
    const pick = (rowVal: number | null | undefined, formVal: number | null) => {
      if (rowVal != null && Number(rowVal) > 0) return Number(rowVal);
      if (formVal != null && Number(formVal) > 0) return Number(formVal);
      return null;
    };
    const out: Record<string, number> = {};
    const mrp = pick(row.mrp, this.mrp);
    const sale = pick(row.priceOverride, this.basePrice);
    const cost = pick(row.costOverride, this.costPrice);
    const landing = pick(row.landingOverride, this.landingPrice) ?? cost;
    if (mrp != null) out['mrpOverride'] = mrp;
    if (sale != null) out['priceOverride'] = sale;
    if (cost != null) out['costOverride'] = cost;
    if (landing != null) out['landingOverride'] = landing;
    return out;
  }

  private collectVariantsForSubmit(): any[] {
    const fallbackUnitCost = this.costPrice ? Number(this.costPrice) : null;
    const manual = this.variants
      .filter((v) => v.size.trim() && v.color.trim())
      .map((v) => {
        const prices = this.variantPrices(v);
        return {
          size: v.size.trim(),
          color: v.color.trim(),
          ...prices,
          ...(prices['costOverride'] != null
            ? { unitCost: prices['costOverride'] }
            : fallbackUnitCost !== null
            ? { unitCost: fallbackUnitCost }
            : {}),
        };
      });

    const seen = new Set(
      manual.map((v) => `${v.size.toLowerCase()}|${v.color.toLowerCase()}`)
    );
    const bulk = (this.bulkGeneratedVariants || [])
      .filter((v) => {
        const key = `${v.size.toLowerCase()}|${(v.color || '').toLowerCase()}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((v) => {
        // Bulk-generated rows get the same treatment — their prices are
        // materialised from the template rather than left for the server.
        const prices = this.variantPrices({
          mrp: v.mrpOverride ?? null,
          priceOverride: v.priceOverride ?? null,
        });
        return {
          ...v,
          ...prices,
          unitCost:
            prices['costOverride'] != null
              ? prices['costOverride']
              : fallbackUnitCost,
        };
      });

    return [...manual, ...bulk];
  }

  onSubmit(): void {
    if (!this.isValid || this.saving) return;
    // A stock correction is an audit-trail entry, so it never goes in unsigned:
    // the endpoint requires a reason and we ask for one rather than invent it.
    if (this.stockChangeCount > 0 && !this.stockReason.trim()) {
      this.notification.error('Enter a reason for the stock change');
      return;
    }
    this.saving = true;

    const productPayload: Record<string, any> = {
      name: this.name.trim(),
      brandId: this.brandId,
      categoryId: this.categoryId,
      mrp: this.mrp != null ? Number(this.mrp) : undefined,
      basePrice: Number(this.basePrice),
      costPrice: Number(this.costPrice),
      landingPrice: this.landingPrice ? Number(this.landingPrice) : undefined,
      // Sent as null when cleared, so an edit can switch tracking off.
      reorderLevel: this.reorderLevel ? Math.max(1, Math.round(Number(this.reorderLevel))) : null,
      description: this.description.trim() || undefined,
      hsnCode: this.hsnCode.trim() || null,
      cgstRate: this.cgstRate !== null ? Number(this.cgstRate) : 0,
      sgstRate: this.sgstRate !== null ? Number(this.sgstRate) : 0,
      priceIncludesTax: this.priceIncludesTax,
      nonReturnable: this.nonReturnable,
      exchangeOnly: this.exchangeOnly,
    };

    const variants = this.collectVariantsForSubmit();
    const supplierMeta = {
      vendorId: this.vendorId || undefined,
      lotCode: this.lotCode.trim() || undefined,
      paymentMode: this.paymentMode,
      dueDate:
        this.paymentMode === 'credit' && this.dueDate ? this.dueDate : undefined,
    };

    if (!this.isEdit) {
      // Create flow: variants are nested into the product create payload.
      if (variants.length > 0) productPayload['variants'] = variants;
      productPayload['vendorId'] = supplierMeta.vendorId;
      productPayload['lotCode'] = supplierMeta.lotCode;

      this.api
        .post('/products', productPayload)
        .pipe(takeUntil(this.destroy$))
        .subscribe({
          next: (res: any) => {
            this.saving = false;
            this.createdProduct = res.data;
            // KAN-37: list and print every size of one colour before the next.
            this.createdProduct.variants = colourThenSize(
              this.createdProduct.variants || [],
              sizeOrderFrom(this.sizes.map((z) => ({ name: z.name, sortOrder: z.sortOrder ?? 0 })))
            );
            for (const v of (this.createdProduct.variants || [])) {
              const bulkMatch = this.bulkGeneratedVariants.find(
                (bv) =>
                  bv.size?.toLowerCase() === v.size?.toLowerCase() &&
                  (bv.color || '').toLowerCase() === (v.color || '').toLowerCase()
              );
              this.printCopies.set(v.id, bulkMatch?.initialStock || 1);
            }
            this.notification.success('Product created');
          },
          error: (err: any) => {
            this.saving = false;
            this.notification.error(
              err.error?.error || err.error?.message || 'Failed to create product'
            );
          },
        });
      return;
    }

    // Edit flow, in order:
    //   1. PUT the product fields (the price template + taxonomy)
    //   2. PUT each existing variant whose price the user revised — §13.3, a
    //      variant owns its price, so a bulk reprice is N explicit writes
    //   3. POST any newly entered rows to the bulk endpoint, which both creates
    //      new size+color combos AND tops up stock on existing ones
    //   4. POST one audited adjustment per corrected on-hand count
    const repriced = this.dirtyExistingVariants();
    const stockEdits = this.dirtyStockVariants();
    const stockReason = this.stockReason.trim();
    const bulkBody: any = { variants, ...supplierMeta };

    this.api
      .put(`/products/${this.productId}`, productPayload)
      .pipe(
        switchMap(() =>
          repriced.length
            ? forkJoin(
                repriced.map((v) =>
                  this.api.put(
                    `/products/${this.productId}/variants/${v.id}`,
                    this.existingVariantPayload(v)
                  )
                )
              )
            : of(null)
        ),
        switchMap(() =>
          variants.length
            ? this.api.post<any>(
                `/products/${this.productId}/variants/bulk`,
                bulkBody
              )
            : of(null)
        ),
        // A corrected count is sent as a DELTA, never as "set it to 7": the
        // audited endpoint takes a signed quantity so the movement trail reads
        // as the correction that was actually made. It runs last so the delta
        // is applied on top of anything the bulk top-up just added.
        switchMap((bulkRes: any) =>
          stockEdits.length
            ? forkJoin(
                stockEdits.map((v) =>
                  this.api.post('/inventory/adjust', {
                    variantId: v.id,
                    branchId: this.stockBranchId,
                    quantity: Number(v.stock) - v.orig.stock,
                    reason: stockReason,
                  })
                )
              ).pipe(map(() => bulkRes))
            : of(bulkRes)
        ),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: (bulkRes: any) => {
          this.saving = false;
          const created = bulkRes?.data?.created?.length || 0;
          const incremented = bulkRes?.data?.incremented?.length || 0;
          const parts: string[] = ['Product updated'];
          if (repriced.length) parts.push(`${repriced.length} price(s) revised`);
          if (stockEdits.length)
            parts.push(`${stockEdits.length} stock correction(s)`);
          if (created) parts.push(`${created} new variant(s)`);
          if (incremented) parts.push(`${incremented} restocked`);
          this.notification.success(parts.join(' · '));
          this.router.navigate(['/inventory/products']);
        },
        error: (err: any) => {
          this.saving = false;
          this.notification.error(
            err.error?.error || err.error?.message || 'Failed to save product'
          );
        },
      });
  }

  /**
   * Only send prices the row actually carries — a blank box means "leave as is",
   * never "clear the price". Nulling a price out would recreate the inheritance
   * pointer this whole change exists to remove.
   */
  private existingVariantPayload(v: {
    mrpOverride: number | null;
    priceOverride: number | null;
    costOverride: number | null;
  }): Record<string, number> {
    const out: Record<string, number> = {};
    const put = (k: string, val: number | null) => {
      if (val != null && Number(val) > 0) out[k] = Number(val);
    };
    put('mrpOverride', v.mrpOverride);
    put('priceOverride', v.priceOverride);
    put('costOverride', v.costOverride);
    return out;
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
    if (!this.createdProduct?.variants?.length || this.printing) return;

    const items = this.createdProduct.variants
      .filter((v: any) => (this.printCopies.get(v.id) || 0) > 0)
      .map((v: any) => ({
        // The label's `sku` field is encoded as the SCANNABLE barcode. Use the
        // variant's numeric barcode; fall back to the SKU only if none exists.
        // Passing the alphanumeric SKU here prints an unscannable label (the POS
        // barcode lookup is exact-match on the numeric barcode).
        sku: v.barcode || v.sku,
        productName: this.createdProduct.name,
        variantLabel: [v.size, v.color].filter(Boolean).join(' / '),
        // §13.3 — the label prints MRP (struck) above the Sale Price. Send BOTH:
        // Sale = priceOverride ?? product.basePrice; MRP = mrpOverride ?? product.mrp.
        // Without an explicit `mrp` the renderer falls back to `price`, printing the
        // same number twice (the "MRP printed twice" bug on immediate post-create print).
        price: Number(v.priceOverride ?? this.createdProduct.basePrice ?? 0),
        mrp: Number(
          v.mrpOverride ?? this.createdProduct.mrp ?? v.priceOverride ?? this.createdProduct.basePrice ?? 0
        ),
        lotCode: this.lotCode.trim() || undefined,
        copies: this.printCopies.get(v.id) || 1,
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
    this.router.navigate(['/inventory/products']);
  }

  goToProduct(): void {
    if (this.createdProduct?.id) {
      this.router.navigate(['/inventory/products', this.createdProduct.id]);
    } else {
      this.router.navigate(['/inventory/products']);
    }
  }

  onCancel(): void {
    this.router.navigate(['/inventory/products']);
  }
}
